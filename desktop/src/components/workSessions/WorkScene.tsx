import { tr } from '../../i18n/index.js';
import { checkDetail, checkTitle } from '../../i18n/checks914.js';
import { createContext, useContext, useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Activity, FileCode2, FileDiff, ListChecks, MonitorPlay, X } from 'lucide-react';
import type { WorkRound, WorkSession, WorkSessionProps } from '../../shared/workSessions';
import { Button } from '../ui/Button';
import { ActivityClock, CheckActivity, Phase, RoundUsage } from './ProgressLine';
import { activityLabel, observedFiles, progressMessage, recentActivity } from './progress';
import { PatchExcerpt } from './PatchExcerpt';
import { active, checkName, currentCandidate, verificationName } from './model';
import type { Channel } from './useWorkState';

export type ActivityDock = {id:string; runId?:string; node:HTMLElement; close:()=>void};
export const ActivityContext = createContext<ActivityDock|null>(null);
export function DockedScene(props:Omit<SceneProps,'wide'|'close'>) {
  const slot=useContext(ActivityContext);
  if(!slot || props.session.id!==slot.id || props.session.rounds.at(-1)?.id!==slot.runId) return null;
  return createPortal(<WorkScene {...props} wide={false} docked close={slot.close}/>,slot.node);
}

interface SceneProps {
  docked?:boolean;
  session: WorkSession; channel: Channel; close: () => void; wide: boolean;
  review: WorkSessionProps['onReview']; preview?: WorkSessionProps['onPreview'];
}

function Drawer({close, children}: {close: () => void; children: ReactNode}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return createPortal(<dialog ref={ref} data-work-scene="" aria-label={tr("工作现场")} onCancel={close}
    onKeyDown={event => event.stopPropagation()}
    className="app-no-drag fixed inset-y-0 right-0 ml-auto h-full max-h-full w-[400px] max-w-[94vw] bg-surface text-ink border-l border-line shadow-xl backdrop:bg-black/25 text-xs">
    {children}
  </dialog>, document.body);
}

const heading = 'font-semibold flex items-center gap-1.5 mb-2 text-ink';

function CheckList({round}:{round: WorkRound}) {
  const { verification, checks } = round;
  return <div>
    <h4 className={heading}><ListChecks size={14}/>{tr("检查")}
      <span className="font-normal text-ink-secondary ml-auto">{verification ? verificationName[verification]
        : round.phase === 'checking' ? tr("正在检查") : active(round) ? tr("检查尚未开始") : tr("结论未记录")}</span>
    </h4>
    {round.phase === 'checking' && round.checkProgress && <CheckActivity progress={round.checkProgress}/>}
    {checks.length ? checks.map((check,i) => <details key={i} className="py-1" open={check.state === 'failed'}>
      <summary className="cursor-pointer">
        <span className={check.state === 'passed' ? 'text-ok' : 'text-warn'}>{checkName[check.state]}</span>
        {' · '}{checkTitle(check.name)}{check.durationMs != null && ' · ' + check.durationMs + ' ms'}
      </summary>
      <pre className="max-h-44 overflow-auto whitespace-pre-wrap break-all mt-2 p-2 rounded-lg bg-hover select-text">{checkDetail(check) || tr("未记录详情")}</pre>
    </details>) : !active(round) && <p>{tr("暂无检查记录")}</p>}
  </div>;
}

export function WorkScene({session,channel,review,preview,wide,close,docked}:SceneProps) {
  const round = session.rounds.at(-1);
  const candidate = currentCandidate(session);
  const message = round && progressMessage(round);
  const recent = round ? recentActivity(round) : [];
  const inspect = candidate?.head && candidate.canReview && candidate.phase !== 'published' ? candidate : undefined;
  const leave = (action:()=>void) => { if (!wide) close(); action(); };
  const panel = <div className="flex flex-col h-full leading-relaxed">
    {!docked && <header className="shrink-0 px-4 py-2.5 border-b border-line flex items-center gap-2">
      <strong className="text-[13px]">{tr("工作现场")}</strong>
      <span className="ml-auto text-ink-secondary truncate">{session.member.label}</span>
      <Button size="sm" variant="ghost" aria-label={tr("关闭工作现场")} onClick={close}><X size={15}/></Button>
    </header>}
    <div className="flex-1 min-h-0 overflow-auto text-ink-secondary divide-y divide-line [overflow-wrap:anywhere] [&>div]:px-4 [&>div]:py-3">
      {round ? <>
        <div>
          <div className="flex flex-wrap items-center gap-x-2 mb-1.5" role="status">
            <strong className="text-ink">{tr("第 {0} 轮",session.rounds.length)}</strong><Phase round={round}/>
          </div>
          {active(round) && channel.ready && <ActivityClock round={round}/>}
          {message && message !== activityLabel(recent.at(-1) ?? '') && <p className="select-text">{message}</p>}
          <div className="mt-2"><RoundUsage round={round} engine={session.member.engine}/></div>
          <p className="text-[11px] text-ink-muted select-text">{tr("运行号 · ")}{round.id}</p>
        </div>
        <div>
          <h4 className={heading}><Activity size={14}/>{tr("工具与活动")}</h4>
          {recent.length ? <ol className="space-y-1.5 select-text">
            {recent.slice(-6).reverse().map((entry,i) => <li key={i} className="flex items-baseline gap-2">
              <span className={'size-1.5 rounded-full shrink-0 ' + (i ? 'bg-ink-muted/40' : 'bg-activity')}/>{activityLabel(entry)}
            </li>)}
          </ol> : <p>{tr("暂无活动记录")}</p>}
          {recent.length > 6 && <p className="mt-2 text-ink-muted">{tr("最近 6 条，完整记录见本轮详情。")}</p>}
        </div>
        <div>
          <h4 className={heading}><FileCode2 size={14}/>{tr("本轮文件变动")}{(round.files.length > 0 || !active(round)) && ` · ${round.files.length}`}</h4>
          {round.files.length ? <ul className="space-y-1 max-h-44 overflow-auto font-mono text-[11px] select-text">
            {round.files.map((file,i) => <li key={i}>{file}</li>)}</ul> : <p>{observedFiles(round) ? tr("已观察到文件活动，变更清单待核对。") :
              round.phase === 'checking' ? tr("本轮清单待确认") : tr("暂无文件变动记录")}</p>}
        </div>
        <CheckList round={round}/>
      </> : <div>{tr("开始工作后，这里会显示实际活动、文件变动与检查结果。")}</div>}
      {inspect && <div className="space-y-2">
        <h4 className={heading}><FileDiff size={14}/>{inspect.id === round?.id ? tr("本轮候选") : tr("保留的较早候选")}
          <code title={inspect.head} className="ml-auto font-normal select-text">{inspect.head?.slice(0,9)}</code>
        </h4>
        {inspect.id !== round?.id && <p>{tr("下面的差异和预览来自较早的版本。运行号 · ")}{inspect.id}</p>}
        {channel.ready && channel.patch && !!inspect.files.length && <PatchExcerpt key={inspect.id + ':' + inspect.head}
          files={inspect.files} runId={inspect.id} read={channel.patch}/>}
        <div className="flex flex-wrap gap-2">
          {preview && <Button size="sm" disabled={!channel.ready} onClick={() => leave(() => preview(inspect.id))}>
            <MonitorPlay size={13}/>{tr("预览候选")}</Button>}
          <Button size="sm" disabled={!channel.ready} onClick={() => leave(() => review(inspect.id))}>{tr("审阅候选")}</Button>
        </div>
      </div>}
      {!channel.ready && <div className="text-warn">{tr("连接已断开，仅显示上次读取的记录。")}</div>}
    </div>
  </div>;
  if (docked) return panel;
  return wide ? <aside data-work-scene="" aria-label={tr("工作现场")} className="shrink-0 w-[clamp(300px,23vw,360px)] min-h-0 bg-surface border-l border-line peer-[:not(:empty)]:hidden">
    {panel}
  </aside> : <Drawer close={close}>{panel}</Drawer>;
}
