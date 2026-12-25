import { tr } from '../../i18n/index.js';
import { useEffect, useRef, useState } from 'react';
import { ClipboardCheck, Hand, Monitor, Moon, Pause, Play, Smartphone, Square, Sun, Tablet, X } from 'lucide-react';
import { compareReplay } from './replayDiff';
import { useReplay, ReplayOptions, ReplayResult } from './Replay';
import type { BrowserReplay, CheckClient, CheckCommand, Device, Scheme } from '../../shared/checks';
import type { PreviewSource } from '../../shared/previews';
import { Button } from '../ui/Button';
import { CheckResult } from './BrowserReport';
import { devices, phases, schemes, type Feedback } from './report';
import { useCheck } from './useCheck';

export function supportsChecks(client: CheckClient) {
  return !!(client.startBrowserCheck && client.browserCheckStatus && client.controlBrowserCheck);
}

export function CheckButton({ onClick, disabled, title }: { onClick: () => void; disabled?: boolean; title?: string }) {
  return <Button size="sm" disabled={disabled} onClick={onClick} title={title ?? tr("检查当前本地预览的界面与功能")}>
    <ClipboardCheck size={14}/>{tr("网页验收")}
  </Button>;
}

const devicesUI = { desktop: Monitor, tablet: Tablet, phone: Smartphone };
const schemesUI = { light: Sun, dark: Moon };
const commands = {
  pause: ['暂停', Pause], takeover: ['手动接管', Hand], resume: ['继续', Play], stop: ['停止验收', Square],
} as const;

function change<T>(list: T[], pick: T) {
  return list.includes(pick) ? list.filter(v => v !== pick) : [...list, pick];
}

function Choice<T extends Device | Scheme>({ labels, icons, value, select, title }: {
  labels: Record<T, string>; icons: Record<T, typeof Monitor>; value: T[]; select: (items: T[]) => void; title: string;
}) {
  return <fieldset className="min-w-0">
    <legend className="sr-only">{title}{tr("，可多选")}</legend>
    <div className="flex items-center gap-1.5">
      <span className="font-medium mr-1" aria-hidden="true">{title}</span>{(Object.keys(labels) as T[]).map(v => {
      const Icon: typeof Monitor = icons[v];
      const chosen = value.includes(v);
      return <button key={v} type="button" aria-pressed={chosen} onClick={() => select(change(value, v))}
        className={'inline-flex items-center justify-center gap-1.5 flex-1 cursor-pointer border rounded-lg h-8 ' +
          (chosen ? 'bg-activity-soft border-activity text-activity font-medium' : 'text-ink-secondary border-line hover:bg-hover')}>
        <Icon size={14}/>{labels[v]}
      </button>;
    })}</div>
  </fieldset>;
}

type Props = {
  source: PreviewSource;
  token: string;
  client: CheckClient;
  onFeedback?: Feedback;
  close: () => void;
};

export function ChecksPanel(props: Props) {
  return <Panel key={JSON.stringify([props.source.dir, props.source.runId, props.token])} {...props}/>;
}

function Panel({ source, token, client, onFeedback, close }: Props) {
  const replay = useReplay(client,source.dir);
  const [baseline, setBaseline] = useState<BrowserReplay>();
  const [screens, pickScreens] = useState<Device[]>(['desktop']);
  const [themes, pickThemes] = useState<Scheme[]>([document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light']);
  const [interact, setInteract] = useState(false);
  const [fullPage, setFullPage] = useState(false);
  const [vision, setVision] = useState(false);
  const [goal, describe] = useState('');
  const [settings, configure] = useState(true);
  const { report, busy, issue, polling, error } = useCheck(client);
  const awaiting = busy === 'start';
  const changes = baseline && report && !settings && !polling ? compareReplay(baseline.steps, report.steps) : [];
  const phase = report?.phase === 'passed' && changes.some(row => !row.current) ? 'incomplete' : report?.phase;
  const scroll = useRef<HTMLDivElement>(null);
  const commandsNow: CheckCommand[] = phase === 'running' ? ['pause','takeover','stop']
    : phase === 'paused' ? ['resume','takeover','stop'] : phase === 'manual' ? ['resume','stop'] : ['stop'];
  function load(item?: BrowserReplay) {
    setBaseline(item);
    setVision(false);
    setInteract(false);
    setFullPage(false);
    if(item) {
      pickScreens(item.devices);
      pickThemes(item.schemes);
      describe(item.goal ?? '');
    }
  }
  const ready = screens.length && themes.length && !busy && (!baseline?.testedInteraction || interact);
  const submit = async () => {
    if (!ready) return;
    const accepted = await issue({
      dir: source.dir, ...(source.runId ? {runId: source.runId} : {}), token,
      devices: screens, schemes: themes, interact, vision, ...(fullPage ? { fullPage } : {}), ...(goal.trim() ? {goal: goal.trim()} : {}),
    });
    if (accepted) configure(false);
  };
  useEffect(() => {
    if (scroll.current && !polling) scroll.current.scrollTop = 0;
  }, [settings, report?.id, polling]);
  return <aside aria-label={tr("网页验收")} data-checks-panel=""
    className="flex flex-col min-h-0 min-w-0 shrink-0 w-[min(46%,354px)] bg-surface border-l border-line text-xs text-ink overflow-hidden">
    <div className="flex items-center gap-1.5 py-2 px-3 border-b border-line">
      <ClipboardCheck size={16} className="text-activity"/>
      <h3 className="font-semibold text-[13px] mr-auto">{settings ? tr("网页验收") : tr("验收记录")}</h3>
      {settings && <select aria-label={tr("截图范围")} className="text-xs bg-surface rounded-md px-1 py-1"
          value={fullPage ? 'full' : 'visible'} disabled={awaiting}
          onChange={e => setFullPage(e.target.value === 'full')}>
        <option value="visible">{tr("可见区域")}</option><option value="full">{tr("整页截图")}</option>
      </select>}
      {!settings && phase && <span role="status" className={'text-[11px] px-2 py-1 rounded-md ' +
        (phase === 'passed' ? 'text-ok bg-ok-soft' : phase === 'failed' ? 'text-err bg-err-soft' :
          phase === 'running' ? 'text-activity bg-activity-soft' : 'text-warn bg-warn-soft')}>{phases[phase]}</span>}
      {!polling && <Button size="sm" variant="ghost" aria-label={tr("关闭验收面板")} onClick={close}><X size={14}/></Button>}
    </div>
    {replay.error && <p role="alert" className="px-3 py-2 text-warn bg-warn-soft max-h-16 overflow-auto break-all">{replay.error}</p>}
    {error && <p role="alert" className="px-3 py-2 text-warn bg-warn-soft max-h-16 overflow-auto break-all">{error}</p>}
    {phase === 'manual' && <p className="px-3 pt-2 text-ink-secondary leading-5">{tr("现在可以操作左侧页面。完成后点「继续」交还控制。")}</p>}
    <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-3" ref={scroll}>
      {settings ? <fieldset disabled={awaiting} className="space-y-3 min-w-0">
        <ReplayOptions session={replay} baseline={baseline} load={load}/>
        <fieldset className="space-y-3 min-w-0" disabled={!!baseline}>
        <Choice title={tr("设备")} labels={devices} icons={devicesUI} value={screens} select={pickScreens}/>
        <Choice title={tr("主题")} labels={schemes} icons={schemesUI} value={themes} select={pickThemes}/>
        <label className="block">
          <span className="font-medium">{tr("验收目标")}</span><span className="text-ink-muted ml-2 text-[11px]">{tr("可选")}</span>
          <textarea value={goal} onChange={e => describe(e.target.value)} maxLength={600} rows={2} aria-label={tr("验收目标")}
            className="block mt-1.5 w-full rounded-lg bg-canvas border border-line py-1.5 px-2.5 resize-none leading-[18px]"
            placeholder={tr("例如，检查手机端导航是否被遮挡")}/>
        </label>
        </fieldset>
        <div className="border-t border-line pt-2.5 space-y-2.5">
          <label className="flex gap-2 items-start cursor-pointer">
            <input className="mt-0.5" type="checkbox" checked={interact} disabled={baseline && !baseline.testedInteraction} onChange={e => setInteract(e.target.checked)}/>
            <span><span className="block font-medium">{tr("交互测试")}</span>
              <span className="block text-ink-muted text-[11px] leading-4 mt-1">{tr("用演示数据点击和填写。仅在测试环境启用。")}</span>
            </span>
          </label>
          <label className="flex gap-2 items-start cursor-pointer">
            <input className="mt-0.5" type="checkbox" checked={vision} onChange={e => setVision(e.target.checked)}/>
            <span><span className="block font-medium">{tr("模型视觉分析")}</span>
              <span className="block text-ink-muted text-[11px] leading-4 mt-1">{tr("确认接收方后发送首张截图和目标，可能消耗额度。")}</span>
            </span>
          </label>
        </div>
      </fieldset> : report && <>
        {!polling && client.browserReplay && <ReplayResult session={replay} baseline={baseline} report={report} diff={changes}/>}
        <CheckResult key={report.id} report={report} client={client} onFeedback={onFeedback}/>
      </>}
    </div>
    <div className="flex flex-wrap gap-1 items-center justify-between shrink-0 p-2.5 border-t border-line">
      {settings ? <>
        <span className="text-ink-muted text-[11px]">{screens.length && themes.length ? screens.length * themes.length + tr(" 种组合") : tr("请选择设备和主题")}</span>
        <Button size="sm" variant="primary" disabled={!ready} onClick={() => void submit()}><Play size={12}/>{awaiting ? tr("等待确认…") : baseline ? tr("开始复验") : tr("开始验收")}</Button>
      </> : polling ? commandsNow.map(cmd => {
        const [name, Icon] = commands[cmd];
        return <Button key={cmd} size="sm" variant={cmd === 'stop' ? 'danger' : 'secondary'}
          disabled={!!busy} onClick={() => void issue(cmd)}><Icon size={12}/>{tr(name)}</Button>;
      }) : <>
        <Button size="sm" variant="ghost" onClick={close}>{tr("返回预览")}</Button>
        <Button size="sm" onClick={() => { load(); configure(true); }}>{tr("再次验收")}</Button>
      </>}
    </div>
  </aside>;
}
