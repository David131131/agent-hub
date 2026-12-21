import { useEffect, useMemo, useRef, useState } from 'react';
import { Archive, Box, Braces, ChevronLeft, ChevronRight, Columns2, Download, File, FileText, Film,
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
const outcomes = { completed: '已完成', partial: '部分完成', failed: '执行失败', cancelled: '已取消',
  interrupted: '运行中断', pending: '待审阅', discarded: '已丢弃', reverted: '已撤销' };
const checks = { passed: '验收通过', failed: '验收失败', unverified: '未完整验证', cancelled: '验收取消' };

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
  const [key, choose] = useState(() => lastFile.get(scopeKey) ?? '');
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
  const verification = delivery?.verification.status ?? run?.verification;
  const pending = outcome === 'pending';
  const warning = (outcome && outcome !== 'completed') || (verification && verification !== 'passed') ||
    delivery?.reviewTaskIds?.length || delivery?.comparison?.incomplete;
  useEffect(() => {
    let live = true;
    fail('');
    load(undefined);
    if (!client.listArtifacts) fail('当前环境无法访问本地成果。');
    else void client.listArtifacts(query).then(result => { if (live) load(result); },
      e => { if (live) fail(failureMessage(e)); });
    return () => { live = false; };
  }, [client, query, nonce]);
  const groups = useMemo(() => groupFiles(collection?.items ?? [], pending), [collection, pending]);
  const visible = useMemo(() => filterFiles(groups, search, type, sort), [groups, search, type, sort]);
  const index = Math.max(0, visible.findIndex(g => g.key === key));
  const group = visible[index];
  const selectedButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!full) selectedButton.current?.scrollIntoView({ block: 'nearest' });
  }, [group?.key, grid, full, sort]);
  const item = group?.versions.find(f => f.id === version) ?? group?.file;
  const alternatives = group?.versions.filter(f => f.id !== item.id && f.availability === 'available') ?? [];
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
      const file = result.items.find(f => f.name === item.name && f.source === 'current');
      if (file?.availability !== 'available') throw Error(file?.reason || '当前项目找不到可对照的同名文件。');
      // A comparison never changes the item used for export or feedback.
      setCurrentFile(file);
      versus(file.id);
    } catch (err) {
      if (seq === compareSequence.current) warn(failureMessage(err));
    }
  };
  const select = (value: string) => {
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
    if (saved) { show(undefined); notify(format === 'reveal' ? '已定位文件' : '已保存'); }
  });
  const counts = delivery?.verification;
  const details = collection ? [
    collection.agents?.map(agentShortName).join(' / ') || '成员未记录',
    collection.durationMs != null ? formatDuration(collection.durationMs) : '耗时未记录',
    counts ? counts.files.length + ' 个文件' : '文件数未记录',
    collection.tokens != null ? collection.tokens.toLocaleString() + ' Token' : 'Token 未记录',
  ].join(' · ') : '';
  const warnings = [...collection?.warnings ?? []];
  if (collection?.limited) warnings.push('仅展示部分成果。');
  if (delivery?.reviewTaskIds?.length) warnings.unshift('需人工核对任务 ' + delivery.reviewTaskIds.join('、'));
  else if (delivery?.comparison?.incomplete) warnings.unshift('部分任务未完成，请先核对交付范围。');
  return <section aria-label="成果中心" tabIndex={-1}
    className={'app-no-drag flex flex-col text-ink min-h-0 gap-3 bg-canvas outline-none ' +
      (full ? 'fixed z-50 inset-0 p-4' : 'h-full px-4 py-3')}
    onKeyDown={e => {
      if (e.key === 'Escape' && full && !panel) { e.stopPropagation(); expand(false); return; }
      if (panel || e.altKey || e.ctrlKey || e.metaKey || (e.target as HTMLElement).closest('input,select,textarea,video,audio,[contenteditable]')) return;
      if (visible.length > 1 && ['ArrowLeft','ArrowRight'].includes(e.key)) {
        e.preventDefault();
        if (e.key === 'ArrowLeft') prev(); else next();
      }
    }}>
    <header className="flex flex-wrap gap-2 items-center">
      <h2 className="mr-auto font-semibold text-base">{runId ? '交付记录' : '项目文件'}</h2>
      {query.conversationId && <label className="flex items-center gap-1 text-xs text-ink-secondary cursor-pointer" title="只列出能确认属于本对话的历史运行">
        <input type="checkbox" checked={only} onChange={e => toggle(e.target.checked)}/>仅本对话
      </label>}
      <select aria-label="历史版本" className={selectStyle + ' w-48'} value={runId ?? ''} disabled={busy}
        onChange={e => selectRun(e.target.value || undefined)}>
        <option value="">当前项目与对话</option>
        {runId && !run && <option value={runId}>{runId}</option>}
        {only && !runs.length && <option disabled>无关联运行</option>}
        {runs.map(r => <option key={r.runId} value={r.runId}>{dateLabel(Date.parse(r.startedAt))} · {r.goal || r.runId}</option>)}
      </select>
      <Button size="sm" aria-label="刷新成果" title="刷新成果" onClick={() => { ++compareSequence.current; setCurrentFile(undefined); versus(''); refresh(nonce + 1); warn(''); }}><RefreshCw size={13}/></Button>
      {client.desktopRepairs && <Button size="sm" onClick={() => { pickRepair(undefined); open('repairs'); }}>
        <Wrench size={13}/>修复记录
      </Button>}
      {runnable && runtime && <Button size="sm" variant="primary" onClick={() => open('runtime')}>
        <Play size={13}/>{pending ? '试运行候选版本' : runId ? '运行当前项目' : '运行项目'}
      </Button>}
    </header>
    {!full && runId && <div className="flex gap-2 items-center min-w-0 text-xs text-ink-muted">
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2">
          <h2 className="text-[14px] font-semibold text-ink truncate" title={run?.goal}>{run?.goal || runId}</h2>
          <span className={'shrink-0 ' + (warning ? 'text-warn' : verification === 'passed' ? 'text-ok' : '')}>
            {[outcome && outcomes[outcome], verification ? checks[verification] : '验收未记录'].filter(Boolean).join(' · ')}
          </span>
        </div>
        <div className="mt-1 truncate" title={details}>{details}</div>
      </div>
      {client.exportArtifacts && !available && collection && <Button size="sm" onClick={() => open('export')}>导出报告</Button>}
      <Button size="sm" onClick={() => onReview(runId)}>{pending ? '审阅改动' : '验收报告'}</Button>
    </div>}
    {!!warnings.length && <div className="bg-warn-soft text-warn rounded-lg text-xs px-3 py-2 max-h-20 overflow-auto break-all">{warnings.join(' ')}</div>}
    {error || !collection ? <p role="status" className="m-auto p-5 text-[13px] text-ink-secondary break-all">{error || '正在读取成果…'}</p>
      : <div className="surface-card flex-1 min-h-0 flex rounded-xl overflow-hidden text-xs">
        {!full && <aside className="w-[29%] min-w-[214px] max-w-72 flex flex-col border-r border-line bg-sidebar/50">
          <div className="flex flex-col gap-2 p-2.5 border-b border-line">
            <label className="flex items-center gap-2 bg-surface border border-line rounded-lg px-2 h-8 text-ink-muted focus-within:border-line-strong">
              <Search size={14}/><input type="search" className="min-w-0 flex-1 outline-none text-ink" aria-label="搜索成果" placeholder="搜索文件、成员或任务"
                value={search} onChange={e => { find(e.target.value); select(''); }}/>
            </label>
            <div className="flex items-center gap-1">
              <select aria-label="成果分类" className={selectStyle + ' flex-1 px-1! text-[11px]!'} value={type} onChange={e => { category(e.target.value as typeof type); select(''); }}>
                <option value="">全部 {groups.length}</option>
                {Object.entries(types).map(([t,label]) => {
                  const count = groups.filter(g => g.file.type === t).length;
                  return count || type === t ? <option key={t} value={t}>{label} {count}</option> : null;
                })}
              </select>
              <select aria-label="成果排序" className={selectStyle + ' flex-1 px-1! text-[11px]!'} value={sort} onChange={e => order(e.target.value as typeof sort)}>
                {Object.entries(orders).map(([k,v]) => <option key={k} value={k}>{v}</option>)}
              </select>
              <Button aria-label={grid ? '列表视图' : '网格视图'} size="sm" className="px-1.5!" onClick={() => layout(!grid)}>
                {grid ? <List size={14}/> : <LayoutGrid size={14}/>}
              </Button>
            </div>
          </div>
          <div className={'flex-1 overflow-auto p-1.5 gap-1 ' + (grid ? 'grid grid-cols-2 auto-rows-min' : 'flex flex-col')}>
            {visible.map(({file, key: k}) => {
              const Icon = icons[file.type] ?? File;
              const selected = k === group?.key;
              return <button key={k} type="button" data-file={file.name} ref={selected ? selectedButton : undefined} title={file.name} aria-pressed={selected} onClick={() => select(k)}
                className={'flex shrink-0 rounded-lg gap-2 p-2 min-w-0 items-center cursor-pointer ' +
                  (grid ? 'flex-col text-center' : 'text-left') + (selected ? ' bg-active text-ink' : ' hover:bg-hover text-ink-secondary')}>
                {grid && file.type === 'image' ? <Thumbnail item={file} client={client}/> : <Icon className={file.type === 'image' ? 'text-gemini' : file.type === 'web' ? 'text-codex' : 'text-ink-muted'} size={grid ? 28 : 17}/>}
                <span className="min-w-0 max-w-full flex-1">
                  <span className="block truncate font-medium">{file.name.split('/').at(-1)}</span>
                  <span className="block mt-0.5 truncate text-[11px] text-ink-muted">{file.change ? changes[file.change] + ' · ' : ''}{!grid && file.name.includes('/') ? file.name.slice(0, file.name.lastIndexOf('/')) : types[file.type]}{file.source === 'generated' && ' · 对话'}</span>
                </span>
              </button>;
            })}
          </div>
        </aside>}
        <div className="flex flex-col min-w-0 flex-1">
          {item && group ? <>
            <div className="flex items-center gap-1 p-2 border-b border-line">
              <Button size="sm" aria-label="上一个成果" variant="ghost" disabled={visible.length < 2} onClick={prev}><ChevronLeft size={14}/></Button>
              <span className="tabular-nums text-ink-muted">{index+1}/{visible.length}</span>
              <Button size="sm" aria-label="下一个成果" variant="ghost" disabled={visible.length < 2} onClick={next}><ChevronRight size={14}/></Button>
              <span className="truncate font-medium mr-auto" title={item.name}>{item.name}</span>
              <select aria-label="文件版本" className={selectStyle} value={item.id} onChange={e => { view(e.target.value); void contrast(''); warn(''); }}>
                {group.versions.map(v => <option key={v.id} value={v.id}>{sources[v.source]}</option>)}
              </select>
              {(!!alternatives.length || canCompareCurrent) && available && <Button size="sm" aria-pressed={!!other}
                onClick={() => void contrast(other ? '' : alternatives.find(f=>f.source!=='current')?.id ?? 'current')}>
                <Columns2 size={14}/>{other ? '退出对比' : alternatives.some(f=>f.source!=='current') ? '对比' : '对比当前'}
              </Button>}
              <Button size="sm" variant="ghost" aria-label={full ? '退出全屏' : '全屏预览'} onClick={() => expand(!full)}>
                {full ? <Minimize2 size={14}/> : <Maximize2 size={14}/>}
              </Button>
            </div>
            {runId && item.source === 'current' && <p className="text-warn bg-warn-soft px-3 py-2">正在查看当前文件，内容可能与本次交付时不同。</p>}
            {other && <div className="flex gap-2 items-center px-3 py-1.5 border-b border-line">
              <select aria-label="对照版本" value={canCompareCurrent && other.source==='current'?'current':other.id}
                className={selectStyle} onChange={e => void contrast(e.target.value)}>
                {alternatives.filter(v=>!canCompareCurrent || v.source!=='current').map(v => <option key={v.id} value={v.id}>{sources[v.source]}</option>)}
                {canCompareCurrent && <option value="current">当前项目</option>}
              </select> → {sources[item.source]}
            </div>}
            {(!!item.agents?.length || !!item.taskIds?.length) && <div className="flex gap-2 py-1.5 px-3 text-[11px] border-b border-line bg-sidebar/40 text-ink-muted">
              <span className="truncate">{item.agents?.map(agentShortName).join('、')}</span>
              <span className="truncate font-mono" title={item.taskIds?.join('、')}>{item.taskIds?.join(' · ')}</span>
              <span className="ml-auto shrink-0">{item.change && changes[item.change]}</span>
            </div>}
            <Reader key={group.key} client={client} item={item} other={other}/>
            <footer className="flex flex-wrap gap-1.5 items-center border-t border-line p-2">
              <span className="flex-1 truncate text-ink-muted" title={item.name}>{sizeLabel(item.size)}</span>
              {available && item.type === 'web' && ['candidate','current'].includes(item.source) &&
                <Button size="sm" onClick={() => onPreview(toRef(item))}>打开网页</Button>}
              {available && client.exportArtifacts && <>
                {['current','generated','candidate'].includes(item.source) && <Button size="sm" aria-label="定位文件" title="定位文件" disabled={busy}
                  onClick={() => exportAs('reveal',[item])}><FolderOpen size={14}/></Button>}
                <Button size="sm" disabled={busy} onClick={() => open('export')}><Download size={13}/>导出</Button>
              </>}
              {available && <Button size="sm" variant="primary" onClick={() => open('edit')}><PencilLine size={13}/>继续修改</Button>}
            </footer>
            {!panel && (actionError || notice) && <p role="status" className={'px-3 pb-2 break-all ' + (actionError ? 'text-err' : 'text-ok')}>{actionError || notice}</p>}
          </> : <div className="m-auto p-6 text-center space-y-3 text-ink-secondary">
            <Box size={28} className="mx-auto text-ink-muted"/>
            <p>{search || type ? '没有匹配的成果' : runId ? '本次没有可查看的成果，请查看验收报告。' : '还没有成果。完成任务后可在这里查看。'}</p>
            {(search || type) && <Button size="sm" onClick={() => { find(''); category(''); }}>清除筛选</Button>}
          </div>}
        </div>
      </div>}
    {panel === 'repairs' && <RepairRecords client={client} dir={dir} conversationId={query.conversationId}
      initialId={repairId} close={() => show(undefined)} onReview={id => { show(undefined); onReview(id); }}/>}
    {panel === 'runtime' && <RuntimeConsole client={client} onFeedback={props.onFeedback}
      conversationId={query.conversationId} onRepair={id => { pickRepair(id); open('repairs'); }}
      source={{ dir, ...(pending && runId ? {runId} : {}) }} close={() => show(undefined)}/>}
    {panel === 'edit' && item && <FeedbackPanel item={item} agents={props.agents} busy={busy} error={actionError}
      close={() => show(undefined)} submit={draft => actions(async () => { await props.onFeedback(draft); show(undefined); })}/>}
    {panel === 'export' && <ExportPanel item={available ? item : undefined}
      files={visible.map(g => g === group ? item : g.file)} runId={runId} busy={busy} error={actionError}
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
  return <Center key={JSON.stringify(query)} props={{...props, runs}} query={query} selectRun={selectRun}
    only={only} toggle={value => {
      limit(value ? JSON.stringify([dir,conversationId]) : '');
      if (value && runId) {
        const related = runs.filter(r => (r as typeof r & { conversationId?: string }).conversationId === conversationId);
        if (!related.some(r => r.runId === runId)) selectRun(related[0]?.runId);
      }
    }}/>;

}
