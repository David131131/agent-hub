import type { RecoveryDraft } from '../../shared/scale.js';
import type { BufferRecovery } from './bufferRecovery.js';
import type { EditorState } from '@codemirror/state';
import type {
  EditorClient, EditorCommand, EditorFailure, EditorFile, EditorQuery, EditorSource, LiveFileTarget,
} from '../../shared/editor.js';
import { tr } from '../../i18n/index.js';

export type Candidate = NonNullable<EditorSource['candidate']>;
export type Origin = { candidate?: Candidate; live?: LiveFileTarget };
export type BufferTab = {
  id: string;
  path: string;
  origin: Origin;
  disk?: EditorFile;
  text: string;
  saving: boolean;
  conflict?: EditorFailure;
  /** Original base for a conflicting restored buffer. Only a manual reload removes it. */
  recoveryBase?: string|null;
  /** Changes only when replacing an entire buffer, never per keystroke. */
  generation: number;
  memory?: {state: EditorState; top: number; left: number};
};
export const modified = (t: BufferTab) => !t.disk || t.text !== t.disk.text;
export const locked = (t: BufferTab) => !!(t.origin.candidate || t.origin.live || t.disk?.readOnly);
export function bufferId(path: string, origin: Origin) {
  return JSON.stringify([path,origin.candidate?.runId,origin.candidate?.head,origin.live?.sessionId,origin.live?.runId]);
}
export function reason(code: EditorFailure) {
  switch (code) {
    case 'conflict': return tr("磁盘文件已改变。你的编辑仍在此标签中，请先对比或重新读取。");
    case 'exists': return tr("同名文件已存在。请另选名称。");
    case 'missing': return tr("文件或上级文件夹不存在。");
    case 'restricted': return tr("仅支持项目内的普通文件。链接、隐藏目录、凭据和依赖等已排除。");
    case 'large': return tr("编辑器支持不超过 1 MiB 的 UTF-8 文件。");
    case 'binary': return tr("此文件为二进制或非 UTF-8 文本，无法编辑。");
    case 'mixed': return tr("换行格式不统一。为保留原始字节，此文件为只读。");
    case 'permissions': return tr("文件或所在文件夹不允许写入。");
    case 'stale': return tr("项目或版本已变化，请重新打开并核对来源。");
    case 'busy': return tr("项目正在执行任务或保存改动。请稍后再保存。");
    default: return tr("无法读写文件，请检查文件夹和权限。");
  }
}
export class FileIssue extends Error {
  constructor(readonly code: EditorFailure) { super(reason(code)); }
}
export function detail(e: unknown) {
  return e instanceof Error && e.message ? e.message : reason('io');
}
export type ReadFile = (path: string, origin: Origin) => Promise<EditorFile>;

// One book per directory identity. The optional backup stays in the private
// editor store. Only an explicit save can write a buffer to the project.
export class FileBook {
  recovery?:BufferRecovery;
  tabs: BufferTab[] = [];
  activeId?: string;
  error = '';
  notice = '';
  loading = false;
  refreshTree = 0;
  saveCount = 0;
  toolsRunning = false;
  lastSaved?:string;
  invalidate() {
    this.lastSaved=undefined;
    this.refreshTree++;
    this.saveCount++;
    this.publish();
    for (const t of this.tabs) if(!t.origin.candidate && !t.origin.live)void this.check(t);
    this.saved();
  }
  private operation = 0;
  private generation = 0;
  private version = 0;
  private checks = new WeakMap<BufferTab,symbol>();
  private listeners = new Set<() => void>();
  constructor(
    readonly source: EditorSource, private invoke: NonNullable<EditorClient['editor']>,
    private onDirty: () => void, private saved: () => void,
  ) {}
  get active() { return this.tabs.find(t => t.id === this.activeId); }
  get dirty() { return this.tabs.some(t => modified(t) || t.saving); }
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  };
  revision = () => this.version;
  private publish() {
    this.version++;
    this.onDirty();
    for (const fn of this.listeners) fn();
  }
  message(error = '', notice = '') {
    this.error = error;
    this.notice = notice;
    this.publish();
  }
  private async request(command: EditorCommand) {
    let result;
    try { result = await this.invoke(command); } catch { throw new FileIssue('io'); }
    if (!result.ok) throw new FileIssue(result.error);
    return result;
  }
  async list(query: EditorQuery, candidate?: Candidate) {
    const source = candidate ? {...this.source,candidate} : this.source;
    const data = await this.request({type:'list',source,query});
    if (!('listing' in data)) throw new FileIssue('io');
    return data.listing;
  }
  async activity(live: LiveFileTarget) {
    const data = await this.request({type:'activity',source:this.source,live});
    return 'activity' in data ? data.activity : [];
  }
  read: ReadFile = async (path, {candidate,live}) => {
    const source = candidate ? {...this.source,candidate} : this.source;
    const data = await this.request(live
      ? {type:'activity',source,live,path}
      : {type:'read',source,path});
    if (!('file' in data) || data.file.path !== path || !data.file.revision) throw new FileIssue('io');
    return data.file;
  };
  cancelRead() {
    this.operation++;
    if (this.loading) { this.loading = false; this.publish(); }
  }
  choose(id: string) {
    if (!this.tabs.some(t => t.id === id)) return;
    this.cancelRead();
    this.activeId = id;
    this.message();
  }
  private room() {
    if (this.tabs.length >= 20) throw Error(tr("已打开 20 个文件，请先关闭一个标签。"));
  }
  async open(path: string, origin: Origin = {},
    resume?:{ revision:string; enabled:()=>boolean; forget?:()=>void }): Promise<BufferTab | undefined> {
    // Restoring a location is lower priority than every manual action.
    if (resume && (this.loading || this.tabs.length || !resume.enabled())) return;
    const id = bufferId(path,origin);
    const known = this.tabs.find(t => t.id === id);
    if (known) { this.choose(id); void this.check(known); return known; }
    const op = ++this.operation;
    this.loading = true;
    this.message();
    try {
      this.room();
      const disk = await this.read(path,origin);
      if (op !== this.operation) return;
      if (resume) {
        if (!resume.enabled()) return;
        if (disk.revision!==resume.revision) {
          resume.forget?.();
          this.notice=tr("上次查看的文件已变化。请从文件树选择当前版本。");
          return;
        }
        this.notice=tr("已打开上次查看的文件 · {0}",path);
      }
      const tab = {id,path,origin,disk,text:disk.text,saving:false,generation:++this.generation};
      this.tabs.push(tab);
      this.activeId = id;
      return tab;
    } catch(e) {
      if (op === this.operation && (!resume || resume.enabled())) {
        if (e instanceof FileIssue && ['stale','missing','restricted'].includes(e.code)) resume?.forget?.();
        this.error = detail(e);
      }
    } finally {
      if (op === this.operation) { this.loading = false; this.publish(); }
    }
  }
  // Opening the tree for an explicit version must not leave a different,
  // possibly writable, file selected behind it. Buffers stay open in tabs.
  focusSource(candidate?: Candidate) {
    const matches = (t:BufferTab)=>!t.origin.live &&
      t.origin.candidate?.head===candidate?.head && t.origin.candidate?.runId===candidate?.runId;
    if (this.active && matches(this.active)) return;
    this.cancelRead();
    this.activeId = this.tabs.find(matches)?.id;
    this.message();
  }
  async create(path: string, copy?:BufferTab) {
    const content=copy?.text ?? '';
    const checkCopy=()=>{
      if (copy && (this.active!==copy || locked(copy) || copy.saving || copy.text!==content || !copy.conflict))
        throw new FileIssue('stale');
    };
    checkCopy();
    this.room();
    const id = bufferId(path,{});
    if (this.tabs.some(t => t.id === id)) throw new FileIssue('exists');
    const op = ++this.operation;
    this.loading = false;
    this.message();
    try {
      await this.read(path,{});
      throw new FileIssue('exists');
    } catch(e) {
      if (!(e instanceof FileIssue) || e.code !== 'missing') throw e;
    }
    // A missing parent and a missing leaf have the same read failure. Reject
    // an invalid folder while the user can still change the proposed path.
    const slash = path.lastIndexOf('/');
    if (slash > 0 && this.operation === op) await this.list({folder:path.slice(0,slash)});
    if (this.operation !== op) throw new FileIssue('stale');
    checkCopy();
    const tab={id,path,origin:{},text:content,saving:false,generation:++this.generation};
    this.tabs.push(tab);
    this.recovery?.changed(tab);
    this.activeId = id;
    this.message('',tr("新文件会在首次保存时创建。"));
  }
  edit(t: BufferTab, text: string) {
    if (!this.tabs.includes(t) || locked(t)) return;
    const was = modified(t);
    t.text = text;
    this.recovery?.changed(t);
    if (was !== modified(t) || this.notice) {
      this.notice = '';
      this.publish();
    }
  }
  close(id: string, discard: (path: string) => boolean) {
    const index = this.tabs.findIndex(t => t.id === id);
    const tab = this.tabs[index];
    if (!tab || tab.saving || (modified(tab) && !discard(tab.path))) return;
    this.cancelRead();
    this.tabs.splice(index,1);
    this.recovery?.release(tab);
    if (this.activeId === id) this.activeId = (this.tabs[index] ?? this.tabs.at(-1))?.id;
    this.message();
  }
  async save(t: BufferTab) {
    if (!this.tabs.includes(t) || t.saving || !modified(t) || locked(t) || t.conflict) return;
    const text = t.text;
    this.checks.delete(t);
    t.saving = true;
    this.message();
    try {
      if (text.length > 1024 * 1024) throw new FileIssue('large');
      const data = await this.request({type:'save',source:this.source,
        input:{path:t.path,revision:t.disk?.revision ?? null,text}});
      if (!('file' in data) || data.file.path !== t.path || data.file.text !== text || !data.file.revision)
        throw new FileIssue('conflict');
      // The user may keep typing while the write completes. Never copy the
      // saved snapshot over the editor's newer text or clear its dirty state.
      const created = !t.disk;
      t.disk = data.file;
      this.lastSaved=t.path;
      if (created) this.refreshTree++;
      this.saveCount++;
      if (this.active === t && !modified(t)) this.notice = tr("已保存 {0}",t.path);
      this.saved();
    } catch(e) {
      if (e instanceof FileIssue && ['conflict','stale','exists','missing','restricted'].includes(e.code))
        t.conflict = e.code;
      else this.error = tr("未能保存 {0}。{1}",t.path,detail(e));
    } finally {
      t.saving = false;
      this.recovery?.changed(t);
      this.publish();
    }
  }
  async check(t: BufferTab) {
    if (!t.disk || t.saving || !this.tabs.includes(t) || t.recoveryBase!==undefined) return;
    const ticket = Symbol();
    this.checks.set(t,ticket);
    const before = t.disk;
    let next: EditorFailure | undefined;
    try {
      const current = await this.read(t.path,t.origin);
      if (current.revision !== before.revision) next = 'conflict';
    } catch(e) { next = e instanceof FileIssue ? e.code : 'io'; }
    if (this.checks.get(t) !== ticket || t.disk !== before || t.saving || !this.tabs.includes(t) || next === t.conflict) return;
    t.conflict = next;
    this.publish();
  }
  async restore(draft:RecoveryDraft) {
    const id=bufferId(draft.path,{});
    const old=this.tabs.find(t=>t.id===id);
    const available=()=>!old || (this.tabs.includes(old) && !old.saving && !modified(old));
    if(!available())throw Error(tr('请先保存或关闭这个文件中已有的编辑。'));
    if(!old)this.room();
    const op=++this.operation;
    this.loading=true;
    this.message();
    try{
      let disk:EditorFile|undefined;
      try{disk=await this.read(draft.path,{});}
      catch(e){if(!(e instanceof FileIssue) || e.code!=='missing')throw e;}
      if(this.operation!==op || !available())throw new FileIssue('stale');
      if(disk?.readOnly)throw new FileIssue(disk.readOnly);
      const conflict=(disk?.revision??null)!==draft.revision && disk?.text!==draft.text;
      const tab:BufferTab={id,path:draft.path,origin:{},disk,text:draft.text,saving:false,generation:++this.generation,
        ...(conflict?{conflict:'conflict',recoveryBase:draft.revision} as const:{})};
      if(old)this.tabs[this.tabs.indexOf(old)]=tab;
      else this.tabs.push(tab);
      this.activeId=id;
      this.recovery?.changed(tab,draft);
      this.notice=conflict?tr('原文件已变化，恢复内容仅保留在编辑器中。'):tr('已恢复到编辑器，项目文件未更改。');
    }finally{if(this.operation===op){this.loading=false;this.publish();}}
  }
  async reload(t: BufferTab, discard: (path:string) => boolean) {
    if (!this.tabs.includes(t) || t.saving || this.loading) return;
    if (modified(t) && !discard(t.path)) return;
    const text = t.text;
    const disk = t.disk;
    const op = ++this.operation;
    this.loading = true;
    this.message();
    try {
      const file = await this.read(t.path,t.origin);
      if (op !== this.operation || !this.tabs.includes(t)) return;
      if (t.saving || disk !== t.disk || t.text !== text) throw new FileIssue('conflict');
      const updated = {...t,conflict:undefined,recoveryBase:undefined,memory:undefined,disk:file,text:file.text,generation:++this.generation};
      this.recovery?.release(t);
      this.tabs[this.tabs.indexOf(t)] = updated;
    } catch(e) {
      if (op === this.operation) this.error = detail(e);
    } finally {
      if (op === this.operation) { this.loading = false; this.publish(); }
    }
  }
}
