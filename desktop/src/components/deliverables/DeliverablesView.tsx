import { tr } from '../../i18n/index.js';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { sameArtifact, scopedArtifacts } from './highlights';
import { checkEvidence } from '../briefs/result';
import { Archive, Box, ChevronDown, Info, Braces, ChevronLeft, ChevronRight, Columns2, Download, File, FileText, Film,
  FolderOpen, Globe, Image, LayoutGrid, List, Maximize2, Minimize2, Monitor, Music, PencilLine,
  Play, RefreshCw, Search, Table2, Wrench } from 'lucide-react';
import type { Artifact, ArtifactCollection, ArtifactQuery, ArtifactType, DeliverablesProps } from '../../shared/artifacts';
import { agentShortName, formatDuration } from '../../shared/routing';
import { Button } from '../ui/Button';
import { RuntimeConsole } from '../runtime/RuntimeConsole';
import { RepairRecords } from '../desktopChecks/RepairRecords';
import { Reader } from './Reader';
import { changes, failureMessage, filterFiles, groupFiles, orders, sources, toRef, types } from './model';
import { dateLabel, sizeLabel } from './format';
import { ExportPanel } from './ExportPanel';
import { FeedbackPanel } from './FeedbackPanel';
import { Thumbnail } from './MediaReader';
import { selectStyle } from './Panel';

// Keep selections only for this renderer session, scoped by project, conversation and run.
const lastFile = new Map<string, string>();
const icons = { image: Image, video: Film, audio: Music, model: Box, document: FileText, web: Globe, app: Monitor,
  table: Table2, code: Braces, archive: Archive, other: File };
const outcomes = { get completed() { return tr("已完成"); }, get partial() { return tr("部分完成"); }, get failed() { return tr("执行失败"); }, get cancelled() { return tr("已取消"); },
  get interrupted() { return tr("运行中断"); }, get pending() { return tr("待审阅"); }, get discarded() { return tr("已丢弃"); }, get reverted() { return tr("已撤销"); } };
const checks = { get passed() { return tr("验收通过"); }, get failed() { return tr("验收失败"); }, get unverified() { return tr("未完整验证"); }, get cancelled() { return tr("验收取消"); } };

function Center({ props, query, selectRun, only, toggle }: { props: DeliverablesProps; query: ArtifactQuery; selectRun: (id?: string) => void; only: boolean; toggle: (value: boolean) => void }) {
  const { client, runs, onReview, onPreview } = props;
  const { dir, runId } = query;
  const run = runs.find(r => r.runId === runId);
  const [collection, load] = useState<ArtifactCollection>();
  const [error, fail] = useState('');
  const [nonce, refresh] = useState(0);
  const [search, find] = useState('');
  const [type, category] = useState<ArtifactType | ''>('');
  const [sort, order] = useState<keyof typeof orders>('default');
  const [grid, layout] = useState(false);
  const [full, expand] = useState(false);
  const scopeKey = JSON.stringify(query);
  const [key, choose] = useState<string>();
  const [detailsOpen, showDetails] = useState(false);
  const [includeSource, showSource] = useState(false);
  const [version, view] = useState('');
  const [compare, versus] = useState('');
  const [currentFile, setCurrentFile] = useState<Artifact>();
  const compareSequence = useRef(0);
  const [panel, show] = useState<'edit' | 'export' | 'runtime' | 'repairs'>();
  const [repairId, pickRepair] = useState<string>();
  const [busy, wait] = useState(false);
  const [notice, notify] = useState('');
  const [actionError, warn] = useState('');
  const delivery = collection?.delivery;
  const outcome = delivery?.outcome ?? run?.outcome;
  const evidence=delivery && checkEvidence(delivery.verification.checks ?? [],delivery.verification.status);
  const verification = evidence ? evidence.failed ? 'failed' : evidence.passed ? 'passed' :
    delivery?.verification.status==='cancelled' ? 'cancelled' : 'unverified' : run?.verification;
  const pending = outcome === 'pending';
  const warning = (outcome && outcome !== 'completed') || (verification && verification !== 'passed') ||
    delivery?.reviewTaskIds?.length || delivery?.comparison?.incomplete;
  useEffect(() => {
    let live = true;
    fail('');
    load(undefined);
    if (!client.listArtifacts) fail(tr("当前环境无法访问本地成果。"));
    else void client.listArtifacts(query).then(result => { if (!live) return;
      const items=scopedArtifacts(result,query);
      load(items.length===result.items.length ? result : {...result,items,warnings:[...result.warnings,
        tr("部分文件无法核实版本，已隐藏。请刷新后重新选择。")]}); },
      e => { if (live) fail(failureMessage(e)); });
    return () => { live = false; };
  }, [client, query, nonce]);
  const groups = useMemo(() => groupFiles(collection?.items ?? [], pending), [collection, pending]);
  const visible = useMemo(() => filterFiles(groups, search, type, sort), [groups, search, type, sort]);
  const requested = key === undefined ? props.initialArtifact : undefined;
  const exact = requested && visible.find(g => g.versions.some(v => sameArtifact(v, requested)));
  // An inline link is pinned to an exact version. A missing target must not
  // silently open a remembered selection or the first file in the project.
  const missingTarget = !!requested && !exact;
  const selectedKey = key ?? exact?.key ?? lastFile.get(scopeKey);
  const categorize = !search.trim() && !type && sort === 'default';
  const firstSource = categorize ? visible.findIndex(g => ['code','other'].includes(g.file.type)) : -1;
  const split = firstSource > 0 && visible.slice(firstSource).every(g => ['code','other','archive'].includes(g.file.type));
  const index = Math.max(0, visible.findIndex(g => g.key === selectedKey));
  const group = missingTarget ? undefined : visible[index];
  const selectedButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!full) selectedButton.current?.scrollIntoView({ block: 'nearest' });
  }, [group?.key, grid, full, sort]);
  const item = group?.versions.find(f => f.id === version) ??
    (exact && requested && exact.versions.find(f => sameArtifact(f, requested))) ?? group?.file;
  const alternatives = group?.versions.filter(f => f.id !== item?.id && f.availability === 'available') ?? [];
  const canCompareCurrent = runId && item && item.source !== 'current' &&
    !group?.versions.some(f => f.source === 'current') && !!client.listArtifacts;
  if (canCompareCurrent && currentFile?.name === item.name) alternatives.push(currentFile);
  const other = alternatives.find(f => f.id === compare);
  const contrast = async (id: string) => {
    const seq = ++compareSequence.current;
    if (id !== 'current' || !canCompareCurrent) {
      versus(id);
      return;
    }
    warn('');
    try {
      const result = await client.listArtifacts!({dir});
      if (seq !== compareSequence.current) return;
      const file = scopedArtifacts(result,{dir}).find(f => f.name === item.name && f.source === 'current');
      if (file?.availability !== 'available') throw Error(file?.reason || tr("当前项目找不到可对照的同名文件。"));
      // A comparison never changes the item used for export or feedback.
      setCurrentFile(file);
      versus(file.id);
    } catch (err) {
      if (seq === compareSequence.current) warn(failureMessage(err));
    }
  };
  const select = (value: string) => {
    if (split && visible.slice(firstSource).some(g => g.key === value)) showSource(true);
    if (value) {
      lastFile.set(scopeKey, value);
      if (lastFile.size > 40) lastFile.delete(lastFile.keys().next().value!);
    }
    ++compareSequence.current;
    setCurrentFile(undefined);
    choose(value); view(''); versus(''); notify(''); warn(''); };
  const open = (which: typeof panel) => { show(which); warn(''); notify(''); };
  const available = item?.availability === 'available';
  const runnable = !runId || pending || delivery?.published;
  const runtime = !!(client.detectRuntime && client.startRuntime && client.stopRuntime && client.getRuntimeStatus);
  const prev = () => select(visible[(index + visible.length - 1) % visible.length].key);
  const next = () => select(visible[(index + 1) % visible.length].key);
  const locked = useRef(false);
  const actions = async (job: () => Promise<void>) => {
    if (locked.current) return;
    locked.current = true;
    wait(true);
    warn('');
    try { await job(); }
    catch (e) { warn(failureMessage(e)); }
    finally { locked.current = false; wait(false); }
  };
  const exportAs = (format: 'file' | 'zip' | 'reveal' | 'report', items: Artifact[]) => void actions(async () => {
    const saved = await client.exportArtifacts!({ ...query, format, items: items.map(toRef) });
    if (saved) { show(undefined); notify(format === 'reveal' ? tr("已定位文件") : tr("已保存")); }
  });
  const counts = delivery?.verification;
  const details = collection ? [
    delivery?.comparison?.head?.slice(0,10) ?? runId,
    collection.agents?.map(agentShortName).join(' / ') || tr("成员未记录"),
    collection.durationMs != null ? formatDuration(collection.durationMs) : tr("耗时未记录"),
    counts ? counts.files.length===1 ? tr("1 个文件") : counts.files.length + tr(" 个文件") : tr("文件数未记录"),
    collection.tokens != null ? collection.tokens.toLocaleString() + ' Token' : tr("Token 未记录"),
  ].filter(Boolean).join(' · ') : '';
  const warnings = [...collection?.warnings ?? []];
  if (collection?.limited) warnings.push(tr("仅展示部分成果。"));
  if (delivery?.reviewTaskIds?.length) warnings.unshift(tr("需人工核对任务 ") + delivery.reviewTaskIds.join('、'));
  else if (delivery?.comparison?.incomplete) warnings.unshift(tr("部分任务未完成，请先核对交付范围。"));
  return <section aria-label={tr("成果中心")} tabIndex={-1}
    className={'app-no-drag flex flex-col text-ink min-h-0 gap-2 bg-canvas outline-none ' +
      (full ? 'fixed z-50 inset-0 p-4' : 'h-full px-4 py-3')}
    onKeyDown={e => {
      if (e.key === 'Escape' && full && !panel) { e.stopPropagation(); expand(false); return; }
      if (panel || e.altKey || e.ctrlKey || e.metaKey || (e.target as HTMLElement).closest('input,select,textarea,video,audio,[contenteditable]')) return;
      if (visible.length > 1 && ['ArrowLeft','ArrowRight'].includes(e.key)) {
        e.preventDefault();
        if (e.key === 'ArrowLeft') prev(); else next();
      }
    }}>
    {!full && <header className="flex items-center gap-1.5 min-w-0 flex-wrap">
      <select aria-label={tr("历史版本")} title={run?.goal || tr("选择交付记录或当前项目")} className="min-w-0 flex-1 bg-transparent font-semibold text-[14px] truncate cursor-pointer py-1" value={runId ?? ''} disabled={busy}
        onChange={e => selectRun(e.target.value || undefined)}>
        <option value="">{tr("当前项目与对话")}</option>
        {runId && !run && <option value={runId}>{runId}</option>}
        {only && !runs.length && <option disabled>{tr("无关联运行")}</option>}
        {runs.map(r => <option key={r.runId} value={r.runId}>{r.goal || r.runId} · {dateLabel(Date.parse(r.startedAt))}</option>)}
      </select>
      {runId && <span className={'text-xs ' + (warning ? 'text-warn' : verification==='passed' ? 'text-ok' : 'text-ink-secondary')}>
        {[outcome && outcomes[outcome],verification ? checks[verification] : tr("验收未记录")].filter(Boolean).join(' · ')}
      </span>}
      {query.conversationId && <label className="flex items-center gap-1 text-xs text-ink-secondary cursor-pointer" title={tr("只列出能确认属于本对话的历史运行")}>
        <input type="checkbox" checked={only} onChange={e => toggle(e.target.checked)}/>{tr("仅本对话")}
      </label>}
      <Button size="sm" variant="ghost" aria-label={tr("刷新成果")} title={tr("刷新成果")} onClick={() => { ++compareSequence.current; setCurrentFile(undefined); versus(''); refresh(nonce + 1); warn(''); }}><RefreshCw size={13}/></Button>
      {client.desktopRepairs && <Button size="sm" variant="ghost" onClick={() => { pickRepair(undefined); open('repairs'); }}>
        <Wrench size={13}/>{tr("修复记录")}
      </Button>}
      {runId && <Button size="sm" variant={pending ? 'primary' : 'secondary'} onClick={()=>onReview(runId)}>{pending ? tr("审阅改动") : tr("验收报告")}</Button>}
      {runnable && runtime && <Button size="sm" variant={pending ? 'secondary' : 'primary'} onClick={() => open('runtime')}>
        <Play size={13}/>{pending ? tr("试运行候选版本") : runId ? tr("运行当前项目") : tr("运行项目")}
      </Button>}
    </header>}
    {!full && runId && <div className="flex gap-2 items-center min-w-0 text-xs text-ink-muted">
      <div className="flex-1 min-w-0">
        <div className="truncate" title={details}>{details}</div>
      </div>
      {client.exportArtifacts && !available && collection && <Button size="sm" onClick={() => open('export')}>{tr("导出报告")}</Button>}

    </div>}
    {!full && !!warnings.length && <div className="bg-warn-soft text-warn rounded-lg text-xs px-3 py-2 max-h-20 overflow-auto break-all">{warnings.join(' ')}</div>}
    {error || !collection ? <p role="status" className="m-auto p-5 text-[13px] text-ink-secondary break-all">{error || tr("正在读取成果…")}</p>
      : <div className="flex-1 min-h-0 flex gap-3 text-xs">
        {!full && <aside className="w-[29%] min-w-[214px] max-w-72 flex flex-col">
          <div className="flex flex-col gap-2 py-2">
            <label className="flex items-center gap-2 bg-surface border border-line rounded-lg px-2 h-8 text-ink-muted focus-within:border-line-strong">
              <Search size={14}/><input type="search" className="min-w-0 flex-1 outline-none text-ink" aria-label={tr("搜索成果")} placeholder={tr("搜索文件、成员或任务")}
                value={search} onChange={e => { find(e.target.value); select(''); }}/>
            </label>
            <div className="flex items-center gap-1">
              <select aria-label={tr("成果分类")} className={selectStyle + ' flex-1 px-1! text-[11px]!'} value={type} onChange={e => { category(e.target.value as typeof type); select(''); }}>
                <option value="">{tr("全部 ")}{groups.length}</option>
                {Object.entries(types).map(([t,label]) => {
                  const count = groups.filter(g => g.file.type === t).length;
                  return count || type === t ? <option key={t} value={t}>{label} {count}</option> : null;
                })}
              </select>
              <select aria-label={tr("成果排序")} className={selectStyle + ' flex-1 px-1! text-[11px]!'} value={sort} onChange={e => order(e.target.value as typeof sort)}>
                {Object.entries(orders).map(([k,v]) => <option key={k} value={k}>{v}</option>)}
              </select>
              <Button aria-label={grid ? tr("列表视图") : tr("网格视图")} size="sm" className="px-1.5!" onClick={() => layout(!grid)}>
                {grid ? <List size={14}/> : <LayoutGrid size={14}/>}
              </Button>
            </div>
          </div>
          <div className={'flex-1 overflow-auto p-1.5 gap-1 ' + (grid ? 'grid grid-cols-2 auto-rows-min' : 'flex flex-col')}>
            {visible.map(({file, key: k}, i) => {
              const Icon = icons[file.type] ?? File;
              const selected = k === group?.key;
              const hidden = split && i >= firstSource && !includeSource && index < firstSource;
              return <Fragment key={k}>
              {split && i===0 && <div className="col-span-full py-1 px-2 font-medium text-ink-muted">{tr("主要成果 · ")}{firstSource}</div>}
              {split && i===firstSource && <button className="col-span-full flex items-center gap-2 py-2 px-2 text-ink-muted hover:text-ink cursor-pointer" aria-expanded={!hidden}
                onClick={()=>{if(index>=firstSource)select(visible[0].key);showSource(hidden);}}>
                <ChevronDown size={13} className={hidden ? '-rotate-90' : ''}/>{tr("代码与其他 · ")}{visible.length-firstSource}
              </button>}
              {!hidden && <button type="button" data-file={file.name} ref={selected ? selectedButton : undefined} title={file.name} aria-pressed={selected} onClick={() => select(k)}
                className={'flex shrink-0 rounded-lg gap-2 p-2 min-w-0 items-center cursor-pointer ' +
                  (grid ? 'flex-col text-center' : 'text-left') + (selected ? ' bg-active text-ink' : ' hover:bg-hover text-ink-secondary')}>
                {grid && file.type === 'image' ? <Thumbnail item={file} client={client}/> : <Icon className={file.type === 'image' ? 'text-gemini' : file.type === 'web' ? 'text-codex' : 'text-ink-muted'} size={grid ? 28 : 17}/>}
                <span className="min-w-0 max-w-full flex-1">
                  <span className="block truncate font-medium">{file.name.split('/').at(-1)}</span>
                  <span className="block mt-0.5 truncate text-[11px] text-ink-muted">{file.change ? changes[file.change] + ' · ' : ''}{!grid && file.name.includes('/') ? file.name.slice(0, file.name.lastIndexOf('/')) : types[file.type]}{file.source === 'generated' && tr(" · 对话")}</span>
                </span>
              </button>}</Fragment>;
            })}
          </div>
        </aside>}
        <div className="surface-card rounded-xl overflow-hidden flex flex-col min-w-0 flex-1">
          {item && group ? <>
            <div className="flex items-center gap-1 p-2 border-b border-line">
              <Button size="sm" aria-label={tr("上一个成果")} variant="ghost" disabled={visible.length < 2} onClick={prev}><ChevronLeft size={14}/></Button>
              <span className="tabular-nums text-ink-muted">{index+1}/{visible.length}</span>
              <Button size="sm" aria-label={tr("下一个成果")} variant="ghost" disabled={visible.length < 2} onClick={next}><ChevronRight size={14}/></Button>
              <span className="truncate font-medium mr-auto" title={item.name}>{item.name}</span>
              {(!!item.agents?.length || !!item.taskIds?.length) &&
                <Button size="sm" variant="ghost" aria-label={tr("文件详情")} title={tr("文件详情")} aria-pressed={detailsOpen} onClick={()=>showDetails(!detailsOpen)}><Info size={14}/></Button>}
              {group.versions.length===1 ? <span className="text-ink-muted px-1 shrink-0">{sources[item.source]}</span> :
              <select aria-label={tr("文件版本")} className={selectStyle} value={item.id} onChange={e => { view(e.target.value); void contrast(''); warn(''); }}>
                {group.versions.map(v => <option key={v.id} value={v.id}>{sources[v.source]}</option>)}
              </select>}
              {(!!alternatives.length || canCompareCurrent) && available && <Button size="sm" aria-pressed={!!other}
                onClick={() => void contrast(other ? '' : alternatives.find(f=>f.source!=='current')?.id ?? 'current')}>
                <Columns2 size={14}/>{other ? tr("退出对比") : alternatives.some(f=>f.source!=='current') ? tr("对比") : tr("对比当前")}
              </Button>}
              <Button size="sm" variant="ghost" aria-label={full ? tr("退出全屏") : tr("全屏预览")} onClick={() => expand(!full)}>
                {full ? <Minimize2 size={14}/> : <Maximize2 size={14}/>}
              </Button>
            </div>
            {runId && item.source === 'current' && <p className="text-warn bg-warn-soft px-3 py-2">{tr("正在查看当前文件，内容可能与本次交付时不同。")}</p>}
            {other && <div className="flex gap-2 items-center px-3 py-1.5 border-b border-line">
              <select aria-label={tr("对照版本")} value={canCompareCurrent && other.source==='current'?'current':other.id}
                className={selectStyle} onChange={e => void contrast(e.target.value)}>
                {alternatives.filter(v=>!canCompareCurrent || v.source!=='current').map(v => <option key={v.id} value={v.id}>{sources[v.source]}</option>)}
                {canCompareCurrent && <option value="current">{tr("当前项目")}</option>}
              </select> → {sources[item.source]}
            </div>}
            {detailsOpen && (!!item.agents?.length || !!item.taskIds?.length) && <div className="flex gap-2 py-1.5 px-3 text-[11px] border-b border-line bg-sidebar/40 text-ink-muted">
              <span className="truncate">{item.agents?.map(agentShortName).join('、')}</span>
              <span className="truncate font-mono" title={item.taskIds?.join('、')}>{item.taskIds?.join(' · ')}</span>
              <span className="ml-auto shrink-0">{item.change && changes[item.change]}</span>
            </div>}
            <Reader key={JSON.stringify([group.key,item.id,item.revision,other?.id,other?.revision])} client={client} item={item} other={other}/>
            <footer className="flex flex-wrap gap-1.5 items-center border-t border-line p-2">
              <span className="flex-1 truncate text-ink-muted" title={item.name}>{sizeLabel(item.size)}</span>
              {available && item.type === 'web' && ['candidate','current'].includes(item.source) &&
                <Button size="sm" onClick={() => onPreview(toRef(item))}>{tr("打开网页")}</Button>}
              {available && client.exportArtifacts && <>
                {['current','generated','candidate'].includes(item.source) && <Button size="sm" aria-label={tr("定位文件")} title={tr("定位文件")} disabled={busy}
                  onClick={() => exportAs('reveal',[item])}><FolderOpen size={14}/></Button>}
                <Button size="sm" disabled={busy} onClick={() => open('export')}><Download size={13}/>{tr("导出")}</Button>
              </>}
              {available && <Button size="sm" variant={pending || (runnable && runtime) ? 'secondary' : 'primary'} onClick={() => open('edit')}><PencilLine size={13}/>{tr("继续修改")}</Button>}
            </footer>
            {!panel && (actionError || notice) && <p role="status" className={'px-3 pb-2 break-all ' + (actionError ? 'text-err' : 'text-ok')}>{actionError || notice}</p>}
          </> : <div className="m-auto p-6 text-center space-y-3 text-ink-secondary">
            <Box size={28} className="mx-auto text-ink-muted"/>
            <p role="status">{missingTarget ? tr("对话中的原版本已不可用。请从列表重新选择成果。") : search || type ? tr("没有匹配的成果") : runId ? tr("本次没有可查看的成果，请查看验收报告。") : tr("暂无成果。任务完成后将在此显示。")}</p>
            {full && <Button size="sm" onClick={() => expand(false)}>{tr("退出全屏")}</Button>}
            {(search || type) && <Button size="sm" onClick={() => { find(''); category(''); }}>{tr("清除筛选")}</Button>}
          </div>}
        </div>
      </div>}
    {panel === 'repairs' && <RepairRecords client={client} dir={dir} conversationId={query.conversationId}
      initialId={repairId} close={() => show(undefined)} onReview={id => { show(undefined); onReview(id); }}/>}
    {panel === 'runtime' && <RuntimeConsole client={client} onFeedback={props.onFeedback}
      conversationId={query.conversationId} onRepair={id => { pickRepair(id); open('repairs'); }}
      source={{ dir, ...(pending && runId ? {runId} : {}) }} close={() => show(undefined)}/>}
    {panel === 'edit' && item && <FeedbackPanel key={item.id} item={item} client={client} delivery={delivery} conversationId={query.conversationId} agents={props.agents} busy={busy} error={actionError}
      close={() => show(undefined)} submit={draft => actions(async () => { await props.onFeedback(draft); show(undefined); })}/>}
    {panel === 'export' && <ExportPanel item={available ? item : undefined}
      files={visible.map(g => g === group && item ? item : g.file)} runId={runId} busy={busy} error={actionError}
      save={exportAs} close={() => show(undefined)}/>}
  </section>;
}

export function DeliverablesView(props: DeliverablesProps) {
  const { dir, conversationId, initialRunId } = props;
  const scope = JSON.stringify([dir,conversationId,initialRunId]);
  const [selection, set] = useState<{scope: string; id?: string}>();
  const runId = scope === selection?.scope ? selection.id : initialRunId;
  const query = useMemo(() => ({ dir, ...(conversationId ? {conversationId} : {}), ...(runId ? {runId} : {}) }), [dir, runId, conversationId]);
  const [filter, limit] = useState('');
  const only = !!conversationId && filter === JSON.stringify([dir,conversationId]);
  const runs = props.runs.filter(r => r.cwd === dir && (!only ||
    (r as typeof r & { conversationId?: string }).conversationId === conversationId));
  function selectRun(id?: string) {
    set({scope,id});
    props.onSelectRun?.(id);
  }
  return <Center key={JSON.stringify([query,props.initialArtifact])} props={{...props, runs}} query={query} selectRun={selectRun}
    only={only} toggle={value => {
      limit(value ? JSON.stringify([dir,conversationId]) : '');
      if (value && runId) {
        const related = runs.filter(r => (r as typeof r & { conversationId?: string }).conversationId === conversationId);
        if (!related.some(r => r.runId === runId)) selectRun(related[0]?.runId);
      }
    }}/>;

}
