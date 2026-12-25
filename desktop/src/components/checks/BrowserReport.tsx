import { tr } from '../../i18n/index.js';
import { useEffect, useRef, useState } from 'react';
import { AlertCircle, Camera, Check, ChevronDown, Circle, CircleX, ClipboardCheck,
  LoaderCircle, MinusCircle, RefreshCw } from 'lucide-react';
import type { BrowserCheck, BrowserStep, CheckClient } from '../../shared/checks';
import type { PreviewSource } from '../../shared/previews';
import { Button } from '../ui/Button';
import { failureMessage } from '../deliverables/model';
import { Evidence } from './Evidence';
import { active, labels, phases, problem, stepLabel, stepStatus, type Feedback } from './report';

export interface BrowserReportProps {
  source?: PreviewSource;
  client?: CheckClient;
  report?: BrowserCheck;
  onFeedback?: Feedback;
}

const status = {
  passed: [Check, 'text-ok bg-ok-soft'],
  pending: [Circle, 'text-ink-muted bg-hover'],
  skipped: [MinusCircle, 'text-ink-muted bg-hover'],
  running: [LoaderCircle, 'text-activity bg-activity-soft'],
  failed: [CircleX, 'text-err bg-err-soft'],
  attention: [AlertCircle, 'text-warn bg-warn-soft'],
} as const;

function Count({ name, steps }: { name: string; steps: BrowserStep[] }) {
  const judged = steps.filter(s => s.state === 'passed' || problem(s));
  return <div className="min-w-0">
    <div className="text-[11px] text-ink-muted">{name}</div>
    <div className="mt-1 font-medium tabular-nums">{judged.length
      ? judged.filter(s => s.state === 'passed').length + '/' + judged.length + tr(" 通过")
      : tr("未验证")}</div>
  </div>;
}

export function CheckResult({ report, client, onFeedback }: Required<Pick<BrowserReportProps, 'report'|'client'>> & {
  onFeedback?: Feedback;
}) {
  const { steps } = report;
  const inProgress = active(report);
  const issues = steps.filter(problem);
  const [issueOnly, filter] = useState(false);
  const [selected, select] = useState<number | null>();
  const current = steps.findIndex(s => s.state === 'running');
  const focus = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (inProgress && selected === undefined && current >= 0)
      focus.current?.scrollIntoView({ block: 'nearest' });
  }, [inProgress, current, selected]);
  const expanded = selected === undefined ? (inProgress ? current : steps.findIndex(problem)) : selected;
  const skipped = steps.filter(s => stepStatus(s, inProgress) === 'skipped').length;
  return <div className="space-y-3 text-xs text-ink [overflow-wrap:anywhere]">
    {!inProgress && <>
      <div className="grid grid-cols-3 gap-x-1 gap-y-2 rounded-xl border border-line p-3">
        <Count name="功能测试" steps={steps.filter(s => s.kind === 'function')}/>
        <Count name="界面检查" steps={steps.filter(s => s.kind === 'visual')}/>
        <Count name="模型分析" steps={steps.filter(s => s.kind === 'model')}/>
      </div>
      <p className="text-[11px] text-ink-muted">
        {issues.length}{tr(" 项需处理 · ")}{skipped}{tr(" 项未验证 · ")}{report.rounds}{tr(" 轮修复")}
        {report.endedAt != null && report.endedAt >= report.startedAt &&
          ' · ' + ((report.endedAt - report.startedAt) / 1000).toFixed(1) + tr(" 秒")}
      </p>
    </>}
    {report.message && <p role="status" className="rounded-lg bg-hover p-2 text-ink-secondary leading-relaxed select-text">{report.message}</p>}
    <div className="flex items-center gap-2">
      <b className="font-medium mr-auto">{tr("验收步骤 ")}<span className="text-ink-muted tabular-nums">{steps.length}</span></b>
      {!inProgress && !!issues.length && <button type="button" className="cursor-pointer text-[11px] text-ink-secondary hover:text-ink"
        aria-pressed={issueOnly} onClick={() => { filter(!issueOnly); select(undefined); }}>
        {issueOnly ? tr("显示全部") : tr("只看问题")}
      </button>}
    </div>
    {!steps.length && <p className="text-ink-muted">{inProgress ? tr("等待首条步骤记录…") : tr("没有记录到验收步骤。")}</p>}
    <ol aria-label={tr("验收步骤")} className="space-y-1.5">
      {steps.map((s, i) => {
        if (issueOnly && !problem(s)) return null;
        const state = stepStatus(s, inProgress);
        const waiting = state === 'running' && (report.phase === 'paused' || report.phase === 'manual');
        const [Icon, tone] = status[waiting ? 'pending' : state];
        const open = expanded === i;
        return <li key={i} className={'rounded-xl border ' +
          (open ? 'border-line bg-surface' : 'border-transparent hover:bg-hover')}>
          <button type="button" aria-expanded={open} ref={current === i ? focus : undefined}
            onClick={() => select(open ? null : i)}
            className="flex items-start text-left gap-2 w-full cursor-pointer p-2 rounded-xl">
            <span className={'inline-flex items-center justify-center rounded-full shrink-0 size-6 ' + tone}>
              <Icon size={14} className={state === 'running' && !waiting ? 'motion-safe:animate-spin' : ''}/>
            </span>
            <span className="min-w-0 flex-1">
              <span className="block font-medium leading-5">{s.title}</span>
              <span className="flex items-center flex-wrap gap-1.5 text-[11px] text-ink-muted mt-0.5">
                <span>{stepLabel(s)}</span><span>{waiting ? phases[report.phase] : labels[state]}</span>{s.shot && <Camera size={12} aria-label={tr("有截图")}/>}
              </span>
            </span>
            <ChevronDown size={14} className={'shrink-0 mt-1 text-ink-muted ' + (open ? 'rotate-180' : '')}/>
          </button>
          {open && <div className="space-y-2 px-2.5 pb-2.5">
            <p className="whitespace-pre-wrap leading-relaxed select-text text-ink-secondary">{s.detail || tr("没有更多记录。")}</p>
            <Evidence key={s.shot || 'none'} client={client} check={report} step={s} onFeedback={inProgress ? undefined : onFeedback}/>
          </div>}
        </li>;
      })}
    </ol>
    {!inProgress && onFeedback && <div className="border-t border-line pt-2">
      <div className="text-[11px] text-ink-muted mb-2">{tr("整份报告")}</div>
      <Evidence check={report} client={client} onFeedback={onFeedback}/>
    </div>}
  </div>;
}

function StoredReport({ client, source, onFeedback }: { client: CheckClient; source: PreviewSource; onFeedback?: Feedback }) {
  const [report, set] = useState<BrowserCheck>();
  const [message, note] = useState('');
  const [retry, refresh] = useState(0);
  const { dir, runId } = source;
  useEffect(() => {
    let live = true;
    set(undefined);
    note('');
    void client.latestBrowserCheck!({ dir, ...(runId ? {runId} : {}) }).then(result => {
      if (!live) return;
      if (!result || result.runId !== runId) note(tr("没有与此版本对应的网页验收报告。"));
      else set(result);
    }, e => { if (live) note(failureMessage(e)); });
    return () => { live = false; };
  }, [dir, runId, client, retry]);
  return <div className="space-y-2 border-t border-line p-3 max-h-[55vh] overflow-auto">
    <div className="flex gap-2 items-center">
      <span className="min-w-0 flex-1 break-all">{report ? report.title + ' · ' + phases[report.phase] : message || tr("读取报告中…")}</span>
      <Button size="sm" variant="ghost" aria-label={tr("刷新网页验收报告")} onClick={() => refresh(retry + 1)}><RefreshCw size={13}/></Button>
    </div>
    {report && <CheckResult key={report.id} report={report} client={client} onFeedback={onFeedback}/>}
  </div>;
}

export function BrowserReport({ source, report, client, onFeedback }: BrowserReportProps) {
  const [open, toggle] = useState(false);
  const api = client ?? (typeof window !== 'undefined' ? window.agentHub as CheckClient | undefined : undefined);
  if (report && (!source || source.runId === report.runId))
    return <section className="min-w-0 space-y-2 text-xs" aria-label={tr("网页验收报告")}>
      <h3 className="font-medium break-all">{report.title} · {phases[report.phase]}</h3>
      <CheckResult key={report.id} report={report} client={api ?? {}} onFeedback={onFeedback}/>
    </section>;
  if (!source || !api?.latestBrowserCheck) return null;
  return <section aria-label={tr("网页验收报告")} className="min-w-0 rounded-xl bg-surface border border-line text-xs">
    <button type="button" aria-expanded={open} onClick={() => toggle(!open)}
      className="flex gap-2 items-center w-full p-3 cursor-pointer hover:bg-hover rounded-xl">
      <ClipboardCheck size={15} className="text-activity"/>
      <span className="font-medium mr-auto">{tr("网页验收报告")}</span>
      <ChevronDown size={14} className={open ? 'rotate-180' : ''}/>
    </button>
    {open && <StoredReport key={JSON.stringify([source.dir, source.runId])} source={source} client={api} onFeedback={onFeedback}/>}
  </section>;
}
