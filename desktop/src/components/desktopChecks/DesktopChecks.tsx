import { tr } from '../../i18n/index.js';
import { SavedCases } from './SavedCases';
import { useEffect, useState } from 'react';
import { Hand, MonitorCheck, Pause, Play, Square, Terminal } from 'lucide-react';
import type { DesktopCase, DesktopCheck } from '../../shared/desktopChecks';
import type { RuntimeStatus } from '../../shared/runtime';
import type { PreviewSource } from '../../shared/previews';
import type { DeliverablesProps } from '../../shared/artifacts';
import { Button } from '../ui/Button';
import { selectStyle } from '../deliverables/Panel';
import { failureMessage } from '../deliverables/model';
import { isActive, phases, planOf, validStep, version, windowStep } from './model';
import { RepairSetup } from './RepairSetup';
import { Report, reportName } from './Report';
import { ManualSteps, Steps } from './Steps';
import { useDesktopCheck } from './useDesktopCheck';

type Props = Pick<DeliverablesProps, 'client' | 'onFeedback' | 'conversationId'> & {
  onRepair?: (id: string) => void;
  runtime: RuntimeStatus;
  source: PreviewSource;
  enabled: boolean;
  close: () => void;
};

export function DesktopChecks({ client, runtime, source, enabled, close, onFeedback, conversationId, onRepair }: Props) {
  const { dir, runId } = source;
  const session = useDesktopCheck(client, source, runtime.id);
  const { report, busy, control, error } = session;
  const [plan, setPlan] = useState<DesktopCase[]>([windowStep]);
  const [capture, setCapture] = useState(false);
  const [manual, setManual] = useState(false);
  const [logs, setLogs] = useState(false);
  const [history, setHistory] = useState<DesktopCheck[]>([]);
  const [past, setPast] = useState('');
  const [historyFilter, filterHistory] = useState('');
  const historyPhases = [...new Set(history.map(r => r.phase))];
  const filtered = history.filter(r => !historyFilter || r.phase === historyFilter);
  const [selected, select] = useState<number[]>([]);
  const [repair, setRepair] = useState(false);
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(true);
  const running = isActive(report);
  const view = past ? history.find(r => r.id === past) : report;
  const valid = plan.every(validStep);
  const ready = enabled && runtime.window === 'ready' && !!client.startDesktopCheck &&
    !!client.desktopCheckStatus && !!client.controlDesktopCheck;
  const windowLabel = ready ? tr("窗口已就绪") : enabled && runtime.window === 'waiting' ? tr("等待窗口就绪") : tr("仅手动检查");

  useEffect(() => {
    let live = true;
    const src = { dir, runId };
    const failed = (e: unknown) => { if (live) setNotice(failureMessage(e)); };
    void client.desktopCheckHistory?.(src).then(rows => {
      if (live) setHistory(rows.filter(r => r.dir === dir && !isActive(r)));
    }, failed);
    Promise.resolve(client.desktopCheckPlan?.(src)).then(saved => {
      if (live && saved?.length) setPlan(planOf(saved));
    }, failed).finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [client, dir, runId]);

  useEffect(() => { if (!ready) setCapture(false); }, [ready]);

  function edit(steps: DesktopCase[], message = '') {
    if (report && !running) setHistory(rows => [{ ...report, steps: report.steps.map(({ shot: _shot, ...s }) => s) },
      ...rows.filter(r => r.id !== report.id)].slice(0, 16));
    session.reset();
    select([]);
    setPast('');
    filterHistory('');
    setManual(false);
    setLogs(false);
    setPlan(steps);
    setNotice(message);
    setCapture(false);
  }
  const waiting = report?.phase === 'manual';
  const result = view?.phase === 'passed' && view.steps.length === 1 ? tr("窗口检查通过") : view && phases[view.phase];
  const status = waiting ? tr("请在试运行窗口操作。接管期间不记录输入、不截图。继续时只核对当前结果。")
    : running ? tr("停止验收会保留应用窗口。") : !ready && !view && !manual
      ? !enabled ? tr("本次未开启自动验收，可手动检查。要自动验收，请停止运行，勾选启用后重新试运行。")
        : runtime.window === 'waiting' ? tr("正在等待可验证的应用窗口，可先编辑步骤。") : tr("无法确认窗口或缺少控制权限，请查看日志或手动检查。") : '';
  const disabled = !!busy || loading;
  const repairable = !past && !logs && view?.phase === 'failed' && view.steps.some(s => s.state === 'failed')
    && client.prepareDesktopRepair && client.startDesktopRepair && client.desktopRepairs && onRepair;
  if (repair && repairable && view) return <RepairSetup client={client} onFeedback={onFeedback} report={view} conversationId={conversationId}
    selected={selected} onOpen={repairable} back={() => setRepair(false)}/>;
  return <div data-desktop-checks="" className="flex flex-1 min-h-0 flex-col border border-line rounded-xl text-xs overflow-hidden">
    <header className="flex items-center px-4 py-2.5 gap-2 border-b border-line bg-canvas">
      <MonitorCheck size={16}/><h2 className="font-semibold text-[13px]">{tr("桌面验收")}</h2>
      <span className={ready ? 'text-ok' : 'text-ink-secondary'}>{windowLabel}</span>
      <span role="status" className="font-medium">{busy || result || (manual ? tr("手动检查中") : tr("尚未验证"))}</span>
      <span className="flex-1 truncate text-ink-muted" title={version(source)}>{past ? tr("历史报告") : version(source)}</span>
      {!running && historyPhases.length > 1 && <select aria-label={tr("按历史验收状态筛选")} className={selectStyle}
        value={historyFilter} disabled={disabled} onChange={e => {
          filterHistory(e.target.value);
          if (past && e.target.value && view?.phase !== e.target.value) { setPast(''); setNotice(''); }
        }}>
        <option value="">{tr("全部结果")}</option>
        {historyPhases.map(phase => <option key={phase} value={phase}>{phases[phase]}</option>)}
      </select>}
      {!running && history.length > 0 && <select className={selectStyle + ' w-48'} aria-label={tr("本次会话报告")}
        value={past} disabled={disabled} onChange={e => {
          select([]); setPast(e.target.value); setCapture(false); setManual(false); setLogs(false); setNotice('');
        }}>
        <option value="">{report ? tr("本次验收") : tr("本次会话报告")}</option>
        {filtered.map(r => <option key={r.id} value={r.id}>{reportName(r)}</option>)}
      </select>}
      {!running && <Button size="sm" variant="ghost" disabled={!!busy} onClick={close}>{tr("收起验收")}</Button>}
      <Button size="sm" variant="ghost" aria-pressed={logs} disabled={!!busy} onClick={() => setLogs(!logs)}>
        <Terminal size={14}/>{logs ? tr("返回验收") : tr("运行日志")}
      </Button>
    </header>
    {(error || notice || view?.message || status) && <div role={error ? 'alert' : 'status'}
      className={'px-4 py-2 max-h-20 overflow-auto leading-5 break-all shrink-0 ' + (error ? 'text-err bg-err-soft'
        : waiting || view?.phase === 'failed' ? 'text-warn bg-warn-soft' : 'text-ink-secondary bg-hover')}>
      {error || notice || view?.message} {status}
    </div>}
    {logs ? <pre className="terminal-surface p-4 overflow-auto flex-1 whitespace-pre-wrap break-all select-text">
      {[runtime.command || tr("命令未记录"), ...(runtime.logs.length ? runtime.logs.slice(-150) : [tr("暂无日志")])].join('\n')}
    </pre> :
      <section className="min-h-0 flex-1 p-4 overflow-auto" aria-label={tr("桌面验收内容")}>
        {view ? <Report key={view.id} report={view} historical={!!past} session={session} client={client}
          selected={repairable ? selected : undefined}
          toggle={i => select(list => list.includes(i) ? list.filter(n => n !== i) : [...list, i].sort((a,b) => a-b))}
          onFeedback={onFeedback} previous={history.filter(r => r.id !== view.id && r.startedAt <= view.startedAt)}/>
          : manual ? <ManualSteps plan={plan}/> : <fieldset disabled={disabled} className="min-w-0">
            <Steps plan={plan} change={steps => { setPlan(steps); setNotice(''); }}/>
          </fieldset>}
      </section>}
    <footer className="flex gap-2 items-center flex-wrap border-t border-line px-4 py-3">
      {running ? <>
        {report?.phase === 'running' && <Button size="sm" disabled={!!busy} onClick={() => control('pause')}><Pause size={13}/>{tr("暂停")}</Button>}
        {(waiting || report?.phase === 'paused') && <Button size="sm" variant="primary" disabled={!!busy}
          onClick={() => control('resume')}><Play size={13}/>{tr("继续验收")}</Button>}
        {(report?.phase === 'running' || report?.phase === 'paused') && <Button size="sm" disabled={!!busy}
          onClick={() => control('takeover')}><Hand size={14}/>{tr("手动接管")}</Button>}
        <span className="flex-1"/>
        <Button size="sm" variant="danger" disabled={!!busy} onClick={() => control('stop')}><Square size={12}/>{tr("停止验收")}</Button>
      </> : view ? <>
        <span className="text-ink-muted flex-1">{repairable
          ? selected.length ? tr("已选 ") + selected.length + tr(" 项，下一步核对成员和用量") : tr("勾选失败项后可申请修复")
          : tr("复跑前请核对目标和步骤，需重新授权。")}</span>
        <Button size="sm" disabled={!!busy} onClick={() => edit(plan)}>{tr("返回编辑")}</Button>
        {view.steps.some(s => s.state === 'failed') && <Button size="sm" disabled={!!busy}
          onClick={() => edit(planOf(view.steps, true), tr("已载入失败项及前置步骤，后续步骤不在本次检查范围内。"))}>{tr("复跑失败项")}</Button>}
        <Button size="sm" variant={repairable ? 'secondary' : 'primary'} disabled={!!busy} onClick={() => edit(planOf(view.steps), tr("已载入原步骤，请核对后开始验收。"))}>{tr("复跑全部")}</Button>
        {repairable && <Button size="sm" variant="primary" disabled={disabled || !selected.length}
          onClick={() => setRepair(true)}>{tr("修复并复验")}</Button>}
      </> : manual ? <Button size="sm" onClick={() => { setManual(false); setLogs(false); }}>{tr("返回编辑")}</Button> : <>
        {ready && <label className="flex items-center gap-1.5">
          <input type="checkbox" disabled={disabled || logs} checked={capture} onChange={e => setCapture(e.target.checked)}/>
          {tr("允许本次截取窗口图像")}
        </label>}
        <span className="flex-1 text-ink-muted">{!valid && tr("请补全步骤，仅使用可见文字")}</span>
        {client.desktopCases && <SavedCases dir={source.dir} client={client} steps={planOf(plan)} disabled={logs || disabled}
          onLoad={steps => edit(steps, tr("已载入用例，请核对步骤后再开始验收。"))}/>}
        {client.desktopCheckPlan && <Button size="sm" disabled={logs || disabled || !valid}
          onClick={() => void session.act(tr("保存中"), async () => {
            await client.desktopCheckPlan!(source, planOf(plan));
            setNotice(tr("已保存本项目的检查步骤，不含截图和授权。"));
          })}>{tr("保存步骤")}</Button>}
        <Button size="sm" disabled={logs || disabled} onClick={() => { setManual(true); setCapture(false); setNotice(''); }}>{tr("手动检查")}</Button>
        {ready && <Button variant="primary" size="sm" disabled={logs || disabled || !valid}
          onClick={() => { setCapture(false); setNotice(''); session.start(planOf(plan), capture); }}><Play size={12}/>{tr("开始验收")}</Button>}
      </>}
    </footer>
  </div>;
}
