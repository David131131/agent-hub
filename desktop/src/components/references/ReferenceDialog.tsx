import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { BookmarkPlus, Check, FolderOpen, Library, Plus, RefreshCw, Search, Trash2, X } from 'lucide-react';
import { tr, language } from '../../i18n/index.js';
import type { ReferenceItem } from '../../shared/references.js';
import { Button } from '../ui/Button';
import { AgentSprite } from '../pixel/AgentSprite';
import { shouldShowMascot, useMascotMode } from '../pixel/registry';
import type { Request, ReferencePickerProps } from './ReferencePicker';
import { resourceOnly } from '../../../../src/core/references/capabilities';
import { fileAccept, formats, pinKey, selectionIssue, sizeLabel, uploads, visibleItem, asFile, libraryMessage, warningText } from './model';
import { useListing } from './useListing';
import { Preview, ReferenceIcon } from './Preview';

type Props = ReferencePickerProps & {
  request: Request; allowed: string[]; close: () => void;
  add: (files: File[], original: readonly File[]) => void;
};

function origin(item: ReferenceItem) {
  const source = item.scope === 'chat' ? item.conversation || tr("对话素材") : tr("项目素材");
  return [source, item.source].filter(Boolean).join(' · ');
}

export function ReferenceDialog(props: Props) {
  const { request, allowed, close, add, files, member, recipient, limit = 5 } = props;
  const dialog = useRef<HTMLDialogElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const lock = useRef(false);
  const live = useRef(false);
  const mascot = shouldShowMascot(useMascotMode(), false);
  const [scope, switchScope] = useState<ReferenceItem['scope']>('project');
  const [query, setQuery] = useState('');
  const list = useListing(request, scope, query.trim());
  const items = list.items.filter(item => visibleItem(item, scope, allowed));
  const [preview, inspect] = useState<ReferenceItem>();
  const [confirming, confirmRemoval] = useState(false);
  const [selected, choose] = useState<ReferenceItem[]>([]);
  const [busy, working] = useState(false);
  const [notice, notify] = useState('');
  const [error, fail] = useState('');
  const project = scope === 'project';
  const total = [...files, ...selected];
  const issue = selectionIssue(total, props);

  useLayoutEffect(() => {
    const d = dialog.current!;
    live.current = true;
    d.showModal();
    search.current?.focus();
    return () => { live.current = false; d.close(); };
  }, []);

  function clear() { fail(''); notify(''); confirmRemoval(false); }
  function focus(item?: ReferenceItem) { clear(); inspect(item); }
  const has = (item: ReferenceItem) => selected.some(f => pinKey(f) === pinKey(item));
  const without = (item: ReferenceItem) => selected.filter(f => pinKey(f) !== pinKey(item));
  function toggle(item: ReferenceItem) {
    clear();
    if (has(item)) return choose(without(item));
    const problem = selectionIssue([...total, item], props);
    if (problem) return fail(problem);
    choose([...selected, item]);
  }

  async function run(action: () => Promise<void>, fallback: string) {
    if (lock.current || !live.current) return;
    lock.current = true;
    working(true);
    clear();
    try { await action(); }
    catch (e) { if (live.current) fail(libraryMessage(e, fallback)); }
    finally { lock.current = false; if (live.current) working(false); }
  }

  function importFiles(local: File[]) {
    if (!local.length) return;
    const problem = selectionIssue(local, { member, kinds: props.kinds, mode: props.mode });
    if (problem) return fail(problem);
    void run(async () => {
      const data = await uploads(local);
      if (!live.current) return;
      const result = await request({ type: 'add', files: data });
      if (!live.current) return;
      focus();
      setQuery('');
      list.reload();
      if (result.warning) fail(warningText(result.warning));
      else notify(tr("已存入项目素材，勾选后可加入草稿。"));
    }, tr("添加素材失败，请检查文件后重试。"));
  }

  function manage(item: ReferenceItem) {
    if (project && !confirming) return confirmRemoval(true);
    void run(async () => {
      const result = await request({ type: project ? 'remove' : 'keep', pin: item });
      if (!live.current) return;
      if (project) {
        choose(without(item));
        focus();
        list.reload();
      }
      if (result.warning) fail(warningText(result.warning));
      else notify(project ? tr("已从项目素材移除。") : tr("已转存到项目素材。"));
    }, tr("未能更新素材，请刷新后重试。"));
  }

  function attach() {
    if (!selected.length || issue) return;
    void run(async () => {
      // Read the exact revision again for attachment. Never reuse a preview
      // or partially append when one of the requested files has changed.
      const loaded = await Promise.all(selected.map(async item => asFile(item, await request({ type: 'read', pin: item }))));
      if (!live.current) return;
      try { add(loaded, files); }
      catch { fail(tr("草稿附件已变化，请核对后重试。")); }
    }, tr("素材无法读取或已变化，未加入草稿。请刷新后重新选择。"));
  }

  return createPortal(<dialog ref={dialog} aria-label={tr("素材库")}
    className="app-no-drag fixed m-auto w-[min(840px,94vw)] h-[min(580px,91vh)] rounded-2xl shadow-2xl border border-line bg-surface text-ink text-[13px] backdrop:bg-black/30"
    onCancel={e => { e.preventDefault(); if (confirming) confirmRemoval(false); else close(); }}
    onKeyDown={e => e.stopPropagation()}
    onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); e.stopPropagation(); }}>
    <div className="flex flex-col h-full">
      <header className="flex items-center px-5 gap-4 py-3 border-b border-line shrink-0">
        <h2 className="flex gap-2 items-center text-[15px] font-semibold"><Library size={18}/>{tr("素材库")}</h2>
        <div className="rounded-lg bg-hover p-0.5 flex">
          {(['project','chat'] as const).map(key =>
            <button type="button" key={key} aria-pressed={scope === key} disabled={busy}
              className={'rounded-md px-3 py-1.5 text-xs font-medium cursor-pointer ' +
                (scope === key ? 'bg-surface text-ink shadow-sm' : 'text-ink-secondary hover:text-ink')}
              onClick={() => {
                if (scope !== key) { focus(); switchScope(key); setQuery(''); }
                search.current?.focus();
              }}>{key === 'project' ? tr("项目素材") : tr("对话素材")}</button>)}
        </div>
        <div className="ml-auto flex items-center gap-1">
          {project && <>
            <input ref={fileInput} type="file" hidden multiple accept={fileAccept(allowed)} disabled={busy}
              onChange={e => { importFiles(Array.from(e.target.files ?? [])); e.target.value = ''; }}/>
            <Button size="sm" disabled={busy} onClick={() => fileInput.current?.click()}><Plus size={14}/>{tr("添加文件")}</Button>
          </>}
          <Button aria-label={tr("关闭素材库")} size="sm" variant="ghost" onClick={close}><X size={16}/></Button>
        </div>
      </header>
      <div className="flex flex-1 min-h-0">
        <section className="w-[46%] min-w-0 border-r border-line flex flex-col" aria-label={tr("素材列表")}>
          <div className="flex gap-1 p-3 pb-2 items-center">
            <label className="flex-1 min-w-0 flex items-center gap-2 rounded-lg px-2.5 bg-hover text-ink-secondary h-8 focus-within:ring-1 focus-within:ring-line-strong">
              <Search size={14} className="shrink-0"/>
              <input ref={search} type="search" aria-label={tr("搜索素材")} value={query} maxLength={200}
                placeholder={tr("搜索素材")} disabled={busy} onChange={e => { focus(); setQuery(e.target.value); }}
                className="min-w-0 w-full outline-none text-ink placeholder:text-ink-muted"/>
            </label>
            <Button size="sm" variant="ghost" disabled={busy || !!list.pending} aria-label={tr("刷新素材库")}
              onClick={() => { focus(); choose([]); list.reload(); }}><RefreshCw size={14}/></Button>
          </div>
          <div className="flex-1 min-h-0 overflow-auto px-2 pb-2" key={scope+':'+query}>
            {items.map(item => {
              const id = pinKey(item);
              const checked = has(item);
              const active = preview && pinKey(preview) === id;
              return <div key={id} className={'flex gap-1 items-center rounded-xl pr-2 ' + (active ? 'bg-active' : 'hover:bg-hover')}>
                <label className="inline-flex p-2 pr-1 cursor-pointer">
                  <input type="checkbox" aria-label={tr("选择素材 {0}",item.name)} checked={checked} disabled={busy}
                    className="size-4 cursor-pointer accent-accent" onChange={() => toggle(item)}/>
                </label>
                <button type="button" aria-label={tr("预览素材 {0}",item.name)} aria-pressed={!!active}
                  disabled={busy} onClick={() => focus(item)} title={item.name+' · '+origin(item)}
                  className="min-w-0 flex-1 py-2 px-1 gap-2.5 flex items-center text-left cursor-pointer rounded-lg">
                  <ReferenceIcon kind={item.kind}/>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">
                      {props.workResources && member && resourceOnly(member, item.name) &&
                        <span className="mr-1.5 text-ink-secondary text-[11px]">{tr("仅作文件")}</span>}
                      {item.name}
                    </span>
                    <span className="block truncate text-xs text-ink-secondary mt-0.5">
                      {sizeLabel(item.size)} · {project ? item.source || item.name.split('.').at(-1)!.toUpperCase() : origin(item)}
                    </span>
                  </span>
                </button>
              </div>;
            })}
            {!list.pending && !list.error && !items.length && <div className="text-ink-secondary text-center px-5 py-9">
              <FolderOpen size={28} className="mx-auto mb-3 text-ink-muted"/>
              <p>{query ? tr("未找到匹配的素材") : list.items.length ? tr("本页没有符合当前格式的素材。") :
                project ? tr("添加文件，在本项目的不同对话中复用。") : tr("此项目的对话中还没有素材。")}</p>
            </div>}
            {list.warning && <p className="text-xs text-warn p-2 break-all">{warningText(list.warning)}</p>}
            {list.error ? <p role="alert" className="px-2 py-3 text-err">{list.error}
              <Button size="sm" variant="ghost" onClick={list.reload}>{tr("重试")}</Button></p> :
              list.pending ? <p role="status" className="text-ink-muted text-center py-3">{tr("正在读取素材…")}</p> :
              list.next !== undefined && <Button variant="ghost" size="sm" disabled={busy} className="w-full" onClick={list.more}>
                {tr("加载更多")}
              </Button>}
          </div>
        </section>
        <section aria-label={tr("素材预览")} className="flex flex-col bg-canvas flex-1 min-w-0 px-5 py-4">
          {!preview ? <div className="m-auto text-center text-ink-secondary space-y-2">
            <Library size={30} strokeWidth={1.4} className="mx-auto text-ink-muted mb-4"/>
            <p>{tr("点文件名预览，勾选要加入草稿的素材。")}</p>
            <p className="text-xs text-ink-muted">{tr("支持 {0}",formats(allowed))}</p>
          </div> : <>
            <div className="flex-1 flex flex-col min-h-0 justify-center items-center overflow-hidden">
              <Preview key={pinKey(preview)} request={request} item={preview}/>
            </div>
            <div className="shrink-0 pt-3 border-t border-line mt-3">
              <h3 className="font-medium truncate select-text" title={preview.name}>{preview.name}</h3>
              <p className="text-ink-secondary text-xs truncate my-1 select-text" title={origin(preview)}>{origin(preview)}</p>
              {confirming ? <div className="flex flex-wrap items-center gap-1.5">
                <span className="flex-1 text-xs text-warn">{tr("仅移除素材库副本，保留原文件。")}</span>
                <Button size="sm" variant="ghost" onClick={() => confirmRemoval(false)}>{tr("取消")}</Button>
                <Button size="sm" variant="danger" onClick={() => manage(preview)}>{tr("确认移除")}</Button>
              </div> : <div className="flex gap-1.5 items-center">
                <span className="mr-auto min-w-0 truncate text-ink-muted text-xs">
                  {sizeLabel(preview.size)} · {new Date(preview.created).toLocaleDateString(language())}
                </span>
                <Button size="sm" disabled={busy} variant="ghost" onClick={() => manage(preview)}>
                  {project ? <><Trash2 size={13}/>{tr("移除")}</> : <><BookmarkPlus size={13}/>{tr("转存到项目")}</>}
                </Button>
                <Button size="sm" disabled={busy} aria-pressed={has(preview)} onClick={() => toggle(preview)}>
                  {has(preview) ? <><Check size={13}/>{tr("已选")}</> : <><Plus size={13}/>{tr("选择")}</>}
                </Button>
              </div>}
            </div>
          </>}
        </section>
      </div>
      <footer className="border-t border-line shrink-0 py-3 px-5 space-y-2">
        {selected.length > 0 && <div className="flex gap-1.5" aria-label={tr("已选素材")}>
          {selected.map(item => <button type="button" key={pinKey(item)} title={item.name+' · '+origin(item)}
            className="flex items-center gap-1 min-w-0 px-2 py-1 rounded-lg bg-hover hover:bg-active cursor-pointer text-xs"
            aria-label={tr("取消选择 {0}",item.name)} onClick={() => toggle(item)} disabled={busy}>
            <span className="truncate">{item.name}</span><X size={12} className="shrink-0"/>
          </button>)}
        </div>}
        {(error || issue || notice) && <p className={error || issue ? 'text-err' : 'text-ok'}
          role={error || issue ? 'alert' : 'status'}>{error || issue || notice}</p>}
        <div className="flex items-center gap-3">
          {member && mascot && <AgentSprite agent={member} size={34}/>}
          <div className="flex-1 min-w-0 text-xs leading-5 text-ink-secondary">
            <p className="truncate" title={recipient}>
              {member && recipient ? tr("仅发给 {0}",recipient) : recipient || tr("当前草稿")}
              {' · '}{tr("加入后仍需手动发送。")}
            </p>
            <p className="text-ink-muted">{tr("含草稿 {0}/{1} 个 · 单个 20 MiB · 共 32 MiB · 文本共 48 KiB",total.length,limit)}</p>
          </div>
          <Button size="md" variant="primary" disabled={!!issue || busy || !selected.length} onClick={attach}>
            {busy ? tr("处理中…") : tr("加入草稿")}{!!selected.length && !busy && ' ('+selected.length+')'}
          </Button>
        </div>
      </footer>
    </div>
  </dialog>, document.body);
}
