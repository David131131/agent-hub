import { tr } from '../../i18n/index.js';
import { useState } from 'react';
import { Hand, Pause, Play, RefreshCw, Square, Trash2 } from 'lucide-react';
import type { RepairRecord, RepairScope } from '../../shared/repairs';
import type { DesktopStep } from '../../shared/desktopChecks';
import type { DeliverablesProps } from '../../shared/artifacts';
import { agentShortName, formatDuration } from '../../shared/routing';
import { Button } from '../ui/Button';
import { Panel, selectStyle } from '../deliverables/Panel';
import { expectation, goal, states, version } from './model';
import { advice, attemptSummary, inProgress, prefixLength, preflightInfo, readiness, repairFilters,
  repairState, resultAt, statusFilter } from './repairs';
import { useRepairs } from './useRepairs';

type Props = Pick<DeliverablesProps, 'client' | 'onReview'> & RepairScope & {
  initialId?: string;
  close: () => void;
};
type Session = ReturnType<typeof useRepairs>;

function StepResult({ step }: { step?: DesktopStep }) {
  if (!step) return <span className="text-ink-muted">{tr("未验证")}</span>;
  return <div className="min-w-0 break-all">
    <span className={step.state === 'failed' ? 'text-err' : step.state === 'passed' ? 'text-ok' :
      step.state === 'attention' ? 'text-warn' : 'text-ink-secondary'}>
      {step.state === 'attention' ? tr("待人工确认") : states[step.state]}
    </span>
    {step.elapsedMs != null && <span className="ml-2 text-ink-muted">{formatDuration(step.elapsedMs)}</span>}
    {step.actual && <p className="text-ink-secondary">{step.actual}</p>}
  </div>;
}

function Comparison({ row }: { row: RepairRecord }) {
  const { before, after } = row;
  const columns = 'grid grid-cols-3 gap-3 px-3 py-2';
  return <div className="border border-line rounded-xl divide-y divide-line leading-5">
    <div className={columns + ' bg-canvas rounded-t-xl text-ink-secondary'}>
      <span>{tr("原检查步骤与预期")}</span><span>{tr("修复前")}</span><span>{tr("复验结果")}{row.partial && tr("（部分）")}</span>
    </div>
    {before.steps.map((s, i) => <div key={i} className={columns}>
      <div className="break-all">
        <span className="font-medium">{i + 1}. {goal(s)}</span>
        {row.selected.includes(i) && <span className="ml-2 text-activity">{tr("修复项")}</span>}
        <p className="text-ink-muted">{expectation(s)}</p>
      </div>
      <StepResult step={s}/>
      {after?.steps[i] && !resultAt(row, i) ? <span className="text-warn">{tr("步骤不一致，待人工确认")}</span> :
        <StepResult step={resultAt(row, i)}/>}
    </div>)}
  </div>;
}

function Diagnostics({ row }: { row: RepairRecord }) {
  const { preflight, candidateId } = row;
  const attempts = row.attempts?.slice(-6).reverse();
  const last = attempts?.[0];
  const guide = last && !inProgress(row) && advice(last);
  return <>
    {preflight && <div className="space-y-1 break-all text-ink-secondary">
      <div className="flex items-baseline gap-x-2 flex-wrap">
        <span className={preflight.mode === 'automatic' ? 'text-ok' : 'text-warn'}>
          {candidateId ? tr("候选预检") : tr("来源预检")} · {readiness[preflight.mode]}
        </span>
        <span className="text-ink-muted">{preflightInfo(preflight)}</span>
      </div>
      {preflight.mode !== 'automatic' && <div className="leading-5">
        {preflight.message !== row.message && <p>{preflight.message}</p>}
        {preflight.issues?.map((issue,i) => <p key={i}>{issue}</p>)}
      </div>}
    </div>}
    {guide && last && <div className="rounded-lg px-3 py-2 leading-5 bg-warn-soft text-warn break-all">
      <strong className="font-medium">{attemptSummary(last)}</strong>
      {last.message !== row.message && <span>　{last.message}</span>}
      <p>{guide}</p>
    </div>}
    {attempts && attempts.length > 0 && <details className="leading-5">
      <summary className="cursor-pointer font-medium">{tr("最近 ")}{attempts.length}{tr(" 次复验")}
        {candidateId && <span className="ml-2 font-normal text-ink-muted break-all">{tr("候选 ")}{candidateId}</span>}
      </summary>
      <ol aria-label={tr("复验历史")} className="mt-1 divide-y divide-line">
        {attempts.map((a,i) => <li key={a.startedAt + '-' + i} className="py-2 break-all">
          <div className="flex flex-wrap gap-x-3">
            <span className="text-ink-muted tabular-nums">{new Date(a.startedAt).toLocaleString()}</span>
            <span>{a.partial ? tr("部分") : tr("全部")}{tr(" · 通过 ")}{a.passed} / {a.total}{tr(" 步")}</span>
            <span>{attemptSummary(a)}</span>
            <span className="ml-auto text-ink-muted">{formatDuration(a.endedAt - a.startedAt)}</span>
          </div>
          <p className="text-ink-secondary">{a.message}</p>
        </li>)}
      </ol>
    </details>}
  </>;
}

function Entry({ row, session, onReview, client }: Pick<Props, 'client' | 'onReview'> & {
  row: RepairRecord; session: Session;
}) {
  const [partial, limit] = useState(false);
  const [clearing, confirm] = useState(false);
  const { act, busy, problem } = session;
  const active = inProgress(row);
  const phase = row.phase === 'checking' ? row.after?.phase : undefined;
  const stale = row.preflight?.mode === 'stale';
  const canReplay = !!client.replayDesktopRepair && !active && !stale && !!row.candidateId && row.canReplay;
  const retry = row.phase !== 'passed' && !!row.attempts?.length;
  const manual = row.preflight?.mode === 'manual' || (row.manualOnly && row.phase === 'ready');
  const total = row.before.steps.length;
  const count = prefixLength(row);
  const subset = canReplay && (row.phase !== 'passed' || !row.partial) && count > 0 && count < total;
  const limited = subset && partial;
  const candidate = row.candidateId;
  return <div className="flex flex-col flex-1 min-w-0 min-h-0">
    <div className="flex-1 overflow-auto p-4 space-y-3">
      <div className="flex items-center flex-wrap gap-3">
        <h3 className="font-semibold text-sm">{repairState(row)}</h3>
        <span className="text-ink-secondary break-all">{agentShortName(row.agent)}</span>
        {row.manualOnly && <span className="text-ink-muted">{tr("提交时选择手动验证")}</span>}
        <span className="ml-auto text-ink-muted">
          {row.calls == null ? tr("调用次数未记录") : tr("调用 ") + row.calls + tr(" 次")} · {row.tokens == null ? tr("Token 未记录") : row.tokens.toLocaleString() + ' Token'}
        </span>
      </div>
      <div className="grid grid-cols-2 gap-2 break-all">
        <div className="bg-canvas rounded-lg px-3 py-2">
          <p className="text-ink-muted mb-1">{tr("来源版本")}</p>
          {version(row.before)} <span title={row.sourceHead}>· {row.sourceHead.slice(0, 9)}</span>
        </div>
        <div className="bg-canvas rounded-lg px-3 py-2">
          <p className="text-ink-muted mb-1">{tr("修复候选")}</p>
          {candidate || tr("暂无新候选")} {row.head && <span title={row.head}>· {row.head.slice(0, 9)}</span>}
        </div>
      </div>
      <div role="status" className="text-ink-secondary break-all leading-5">
        {row.message} {row.after?.message !== row.message && row.after?.message}
        {phase === 'manual' && <p className="text-warn">{tr("请在试运行窗口处理。接管期间不记录输入和截图，继续后仅核对当前结果。")}</p>}
      </div>
      <Diagnostics row={row}/>
      <Comparison row={row}/>
      {!active && (row.phase === 'failed' || row.phase === 'incomplete') &&
        <p className="leading-5 text-ink-secondary">{tr("如需再次修复，请试运行目标版本并从新报告发起，重新确认成员和预算。")}</p>}
      {candidate && <details className="text-ink-secondary leading-5 break-all" open={row.files.length < 4}>
        <summary className="cursor-pointer font-medium text-ink">{tr("相对来源的改动 · ")}{row.files.length}{tr(" 个文件")}</summary>
        {row.files.map(f => <p key={f} className="font-mono select-text">{f}</p>)}
      </details>}
      {row.canReview && !stale && row.canReplay && <p className="text-ink-muted leading-5">{tr("审阅会比较新候选与原项目。采纳需另行确认，撤销时恢复采纳前的项目，原候选单独保留。")}</p>}
    </div>
    <footer className="border-t border-line px-4 py-3 space-y-2">
      {clearing ? <div className="flex items-center gap-2">
        <span className="flex-1">{tr("仅清理此条文字记录，保留候选和项目文件。")}</span>
        <Button size="sm" disabled={busy} onClick={() => confirm(false)}>{tr("取消")}</Button>
        <Button size="sm" variant="danger" disabled={busy || !!problem} onClick={() => {
          confirm(false); void act(row, 'clear');
        }}>{tr("确认清理")}</Button>
      </div> : <>
        {canReplay && <div className="flex gap-x-3 gap-y-1 flex-wrap items-center text-ink-secondary">
          {subset && <label className="flex items-center gap-1.5 cursor-pointer">
            <input type="checkbox" checked={partial} disabled={busy} onChange={e => limit(e.target.checked)}/>
            {tr("仅失败项及前置步骤")}
          </label>}
          <span>{limited ? tr("检查第 1 至 ") + count + tr(" 步，其余不验证") : tr("复验全部 ") + total + tr(" 步")} · {manual ? tr("预检通过后再授权") : tr("重新授权运行和验收")}</span>
          <span className="text-ink-muted">{tr("沿用候选，不重复修复")}</span>
        </div>}
        <fieldset className="flex flex-wrap items-center gap-2 min-w-0" disabled={busy || !!problem}>
          {client.controlDesktopRepair && (active ? <>
            {phase === 'running' && <Button size="sm" onClick={() => void act(row, 'pause')}><Pause size={13}/>{tr("暂停")}</Button>}
            {(phase === 'running' || phase === 'paused') && <Button size="sm" onClick={() => void act(row, 'takeover')}>
              <Hand size={14}/>{tr("手动接管")}</Button>}
            {(phase === 'manual' || phase === 'paused') && <Button size="sm" variant="primary" onClick={() => void act(row, 'resume')}>
              <Play size={13}/>{tr("继续复验")}</Button>}
            <Button size="sm" variant="danger" onClick={() => void act(row, 'stop')}>
              <Square size={12}/>{row.phase === 'checking' || row.phase === 'launching' ? tr("停止复验") : tr("停止修复")}
            </Button>
          </> : <Button size="sm" variant="ghost" onClick={() => confirm(true)}><Trash2 size={13}/>{tr("清理记录")}</Button>)}
          <span className="flex-1"/>
          {row.canReview && candidate && !active && !stale && <Button size="sm" onClick={() => onReview(candidate)}>{row.canReplay ? tr("查看改动与采纳") : tr("查看审阅记录")}</Button>}
          {canReplay && <Button size="sm" variant="primary" onClick={() => { limit(false); void act(row, limited ? 'partial' : 'full'); }}>
            <Play size={13}/>{manual ? tr("重新检查并复验") : retry ? tr("重试复验") : row.phase === 'passed' && !limited ? tr("复验全部") : tr("开始复验")}
          </Button>}
        </fieldset>
      </>}
    </footer>
  </div>;
}

export function RepairRecords(props: Props) {
  return <RecordsPanel key={JSON.stringify([props.dir, props.conversationId, props.initialId])} {...props}/>;
}

function RecordsPanel({ client, dir, conversationId, initialId, close, onReview }: Props) {
  const session = useRepairs(client, { dir, conversationId });
  const [filter, setFilter] = useState('');
  const [id, select] = useState(initialId);
  const { rows, problem, busy, error } = session;
  const visible = rows?.filter(r => !filter || statusFilter(r) === filter);
  const current = visible?.find(r => r.id === id) ?? (!id || filter ? visible?.[0] : undefined);
  return <Panel title={tr("修复记录")} wide close={close}>
    <div className="flex gap-3 items-center text-xs text-ink-secondary">
      <select className={selectStyle} aria-label={tr("按修复状态筛选")} value={filter} disabled={busy}
        onChange={e => { setFilter(e.target.value); select(undefined); }}>
        <option value="">{tr("全部状态")}</option>
        {Object.entries(repairFilters).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select>
      <span>{tr("本对话 · ")}{rows ? visible?.length + tr(" 条") : tr("读取中")}</span>
      <span className="flex-1">{tr("关闭记录后可再次查看，复验需要手动发起。")}</span>
      <Button size="sm" disabled={busy} onClick={session.refresh}><RefreshCw size={13}/>{tr("刷新")}</Button>
    </div>
    {(problem || error) && <p role="alert" className="text-xs text-err bg-err-soft p-2 rounded-lg break-all overflow-auto max-h-20">{problem || error}</p>}
    <div data-repairs="" className="flex border border-line rounded-xl overflow-hidden text-xs flex-1 min-h-0">
      <nav aria-label={tr("本对话的修复记录")} className="bg-canvas w-48 shrink-0 border-r border-line overflow-auto p-2 space-y-1">
        {visible?.map(r => <button key={r.id} aria-pressed={current?.id === r.id} disabled={busy} onClick={() => select(r.id)}
          className="block text-left w-full px-3 py-2 rounded-lg space-y-1 hover:bg-hover aria-pressed:bg-active cursor-pointer">
          <span className="block font-medium">{repairState(r)}</span>
          <span className="block truncate text-ink-secondary">{version(r.before)}</span>
          <span className="block text-ink-muted text-[11px]">{new Date(r.startedAt).toLocaleString()}</span>
        </button>)}
      </nav>
      {!problem && current ? <Entry key={current.id} row={current} session={session} client={client} onReview={onReview}/> :
        <div className="flex-1 grid place-items-center text-ink-muted">{problem ? tr("请刷新重试") : rows ? id && visible?.length ? tr("原记录不可用，请重新选择。") : tr("没有符合条件的修复记录") : tr("正在读取修复记录…")}</div>}
    </div>
  </Panel>;
}
