import { tr } from '../../i18n/index.js';
import { bufferId, FileBook, FileIssue, modified, type BufferTab, type Candidate } from './book.js';

export type Comparison = {
  tab: BufferTab;
  candidate?: Candidate;
  left: { text:string; label:string };
  right: { text:string; label:string };
};

export const version = (pin:Candidate) => tr("候选版本") + ' · ' + pin.head.slice(0,8);
export function originLabel(tab:BufferTab) {
  return tab.origin.candidate ? version(tab.origin.candidate)
    : tab.origin.live ? tr("工作副本 · {0}",tab.origin.live.runId.slice(-4))
    : modified(tab) ? tr("当前项目 · 未保存") : tr("当前项目");
}

// Missing additions and deletions have one deliberately empty side. An access
// error, stale review or unsupported document can never stand for an empty file.
async function side(read: () => Promise<string>, label:string) {
  try { return {text:await read(),label,absent:false}; }
  catch(e) {
    if (!(e instanceof FileIssue) || e.code !== 'missing') throw e;
    return {text:'',label:tr("{0} · 无此文件",label),absent:true};
  }
}
export async function comparison(book: FileBook, tab: BufferTab, pin?:Candidate):Promise<Comparison> {
  const path = tab.path;
  const before = tab.text;
  if (tab.conflict && !tab.origin.candidate && !tab.origin.live) {
    const disk = await side(async () => (await book.read(path,{})).text,tr("磁盘上的版本"));
    if (tab.text !== before) throw new FileIssue('conflict');
    return {tab,left:{text:tab.text,label:tr("编辑器中的版本")},right:disk};
  }
  const candidate = tab.origin.candidate ?? pin;
  if (!candidate) throw new FileIssue('stale');
  const local = book.tabs.find(t=>t.id===bufferId(path,{}));
  const buf = local && modified(local) ? local.text : undefined;
  const [left,right] = await Promise.all([
    side(async () => buf ?? (await book.read(path,{})).text, buf == null ? tr("当前项目") : tr("当前项目 · 未保存")),
    side(async () => (await book.read(path,{candidate})).text, version(candidate)),
  ]);
  if (tab.text !== before || (local && modified(local) ? local.text : undefined) !== buf) throw new FileIssue('conflict');
  if (left.absent && right.absent) throw new FileIssue('missing');
  return {tab,left,right,candidate};
}
