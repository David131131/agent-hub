import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { CircleCheck, FolderOpen, Loader2, RefreshCw } from 'lucide-react';
import { tr } from '../i18n/index.js';
import type { AgentId, AgentSnapshot, DesktopMeta, HubConfig } from '../shared/types';
import { agentMeta } from '../shared/routing';
import type { HubClient } from '../shared/client';
import { WindowsGit } from './WindowsGit';
import { LanguagePicker } from './DesktopPreferences';
import { ConnectionRow } from './accountControls/ConnectionRow';
import { connectionState, passed } from './accountControls/model';
import { AgentChoices, GuideProgress } from './onboarding/AgentChoices';
import { guideConfig, guideHint, guideStep, initialSelection } from './onboarding/guide';
import { Button } from './ui/Button';
import { HubLogo } from './ui/Icons';

interface Props {
  client: HubClient;
  dir?: string;
  enabled: AgentId[];
  preferred: AgentId;
  statuses: AgentSnapshot[];
  meta?: DesktopMeta;
  scanning?: boolean;
  refresh: (ping: boolean, id?: AgentId) => Promise<void>;
  connections: (tab: 'local' | 'cloud' | 'api') => void;
  dismiss: () => void;
  finish: (agent: AgentId) => void;
  firstRun?: boolean;
  onOpenExisting?: () => Promise<void>;
  onSample?: (verified?: AgentId) => Promise<void>;
  environment?: (revision: number) => ReactNode;
  initialAgent?: AgentId;
  onSelectAgent?: (id: AgentId) => void;
  localOnly?: boolean;
  config?: HubConfig;
}

export function SetupGuide({
  client, dir, enabled, preferred, statuses, meta, refresh, connections, dismiss, finish,
  firstRun, onSample, onOpenExisting, environment, initialAgent, onSelectAgent, localOnly = false, config, scanning = false,
}: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const [choice, setChoice] = useState<AgentId | undefined>(
    () => initialAgent && enabled.includes(initialAgent) ? initialAgent : undefined,
  );
  const selected = choice && enabled.includes(choice) ? choice : initialSelection(enabled, statuses, preferred);
  const [busyAgent, setBusyAgent] = useState<AgentId>();
  const [pending, setPending] = useState<'check' | 'sample' | 'existing'>();
  const [environmentRevision, setEnvironmentRevision] = useState(0);
  const [error, setError] = useState<string>();
  const lock = useRef(false);
  const busy = !!pending || (!!busyAgent && busyAgent === selected);
  const offerSample = !!onSample && (!dir || firstRun);
  const selectedConfig = useMemo(() => guideConfig(config, selected), [config, selected]);
  // Only a new, successful test in this guide can unlock the last step. A
  // refresh can replace an account while an older test is still in flight.
  const current = selected && connectionState(selected, statuses);
  const scope = useMemo(() => ({}), [client, dir, selected, selectedConfig, current?.state, current?.disabled, localOnly, scanning]);
  const [probe, setProbe] = useState<{ scope: object; value: AgentSnapshot }>();
  const ready = !!selected && !scanning && !localOnly && current?.active && probe?.scope === scope &&
    passed(probe.value, selected, config);
  const stale = !localOnly && current?.active && probe?.value.id === selected && probe?.scope !== scope;
  const rows = useMemo(() => statuses.map(s => s.pingPassed ? { ...s, pingPassed: false } : s), [statuses]);
  const shown = ready && probe ? [probe.value, ...rows] : rows;
  const reset = () => { setProbe(undefined); setError(undefined); };

  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    el.querySelector<HTMLButtonElement>('[data-onboarding-agent][aria-pressed="true"]')?.focus();
    return () => el.close();
  }, []);
  useEffect(() => { setBusyAgent(undefined); }, [client, dir, selected]);
  useEffect(() => {
    if (!scanning && selected && (!choice || !enabled.includes(choice))) setChoice(selected);
  }, [scanning, choice, enabled, selected]);

  function choose(id: AgentId) {
    if (busy || lock.current || choice === id) return;
    reset();
    setChoice(id);
    onSelectAgent?.(id);
  }

  async function act(action: 'sample' | 'check' | 'existing') {
    if (busy || lock.current) return;
    lock.current = true;
    setPending(action);
    setError(undefined);
    try {
      if (action === 'existing') await onOpenExisting?.();
      else if (action === 'sample') await onSample?.(ready ? selected : undefined);
      else {
        setProbe(undefined);
        setEnvironmentRevision(n => n + 1);
        await refresh(false);
      }
    } catch (reason) {
      setError(action === 'check' ? tr("检测失败，请稍后重试。")
        : action === 'existing' ? tr("无法打开项目，请检查文件夹和访问权限后重试。")
        : reason instanceof Error && reason.name === 'StarterError' ? reason.message
          : tr("未能创建示例，请检查所选文件夹后重试。"));
    } finally {
      lock.current = false;
      setPending(undefined);
    }
  }

  return (
    <dialog ref={ref} aria-labelledby="setup-title" data-onboarding-guide=""
      onCancel={event => { event.preventDefault(); if (!busy && !lock.current) dismiss(); }}
      onKeyDown={event => event.stopPropagation()}
      aria-busy={!!pending}
      onClickCapture={event=>{ if(lock.current) {event.preventDefault();event.stopPropagation();} }}
      className="app-no-drag fixed m-auto w-[654px] max-w-[94vw] max-h-[94vh] overflow-hidden p-0 bg-surface text-ink border border-line rounded-2xl shadow-2xl backdrop:bg-black/30 backdrop:backdrop-blur-sm open:flex open:flex-col">
      <header className="shrink-0 flex items-center gap-2.5 px-6 pt-4 pb-3">
        <HubLogo className="size-8 shrink-0" />
        <h2 id="setup-title" className="flex-1 font-semibold text-lg tracking-tight">
          {dir ? tr("连接项目成员") : tr("连接你的第一个 Agent")}
        </h2>
        <div inert={pending==='existing'}><LanguagePicker /></div>
      </header>
      <div inert={pending==='existing'} className="min-h-0 overflow-y-auto overscroll-contain px-6 pb-3.5 pt-0.5 space-y-3">
        {selected ? <>
          <GuideProgress step={guideStep(selected, rows, !!ready)}/>
          <AgentChoices agents={enabled} selected={selected} statuses={shown} locked={busy} choose={choose}/>
          <div className="rounded-xl border border-line pb-2.5">
            <ConnectionRow key={selected} id={selected} statuses={shown} dir={dir} client={client}
              config={selectedConfig} localOnly={localOnly} locked={busy || scanning}
              onBusy={waiting => setBusyAgent(waiting ? selected : undefined)}
              refresh={id => refresh(false, id)}
              verify={(id, value) => { if (id === selected) setProbe({scope, value}); }}
              invalidate={reset}/>
            <p className={'px-4 text-xs leading-5 flex items-center gap-2 ' +
              (ready ? 'text-ok' : 'text-ink-secondary')} role="status">
              {scanning ? <><Loader2 aria-hidden="true" size={14} className="animate-spin"/>{tr("正在检测本机工具和登录状态，不会发送消息。")}</> :
                ready ? <><CircleCheck aria-hidden="true" size={15}/>{tr("连接测试通过，可以开始使用。")}</> :
                stale ? tr("连接信息已更新，请重新测试所选成员。") : guideHint(selected, rows, localOnly)}
              {!environment && agentMeta(selected).needsNode && meta?.nodeRuntime?.source === 'unavailable' &&
                tr(" 运行环境未就绪，请在账号页重试。")}
            </p>
            <p className="px-4 mt-0.5 text-xs text-ink-muted">{tr("开关对本机所有项目生效。关闭后保留登录与团队设置。")}</p>
          </div>
        </> : <p className="text-sm text-ink-secondary">{tr("当前团队没有官方成员，请选择其他连接方式。")}</p>}
        <div className="flex flex-wrap items-center gap-1 text-xs text-ink-secondary">
          <span className="mr-1">{tr("其他连接方式")}</span>
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => connections('cloud')}>{tr("云端 API")}</Button>
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => connections('local')}>{tr("本地模型")}</Button>
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => connections('api')}>{tr("自定义 API")}</Button>
        </div>
        {environment?.(environmentRevision) ?? <WindowsGit />}
        {offerSample && <div data-onboarding-example="" className="flex flex-wrap gap-2.5 items-center rounded-xl bg-hover p-3">
          <FolderOpen size={19} aria-hidden="true" className="shrink-0 text-ink-secondary"/>
          <div className="min-w-0 flex-1 basis-48">
            <strong className="block text-[13px] font-semibold">{tr("专注花园 · 离线示例")}</strong>
            <p className="text-xs text-ink-secondary mt-1">{tr("无需账号或模型调用。只在所选位置新建示例文件夹，有 Git 时尝试创建初始提交。")}</p>
          </div>
          <Button size="sm" className="shrink-0 ml-auto" disabled={busy} data-start-sample="" data-onboarding-sample="" onClick={() => void act('sample')}>
            {pending === 'sample' ? <><Loader2 aria-hidden="true" size={14} className="animate-spin"/>{tr("等待选择…")}</> : tr("创建示例项目")}
          </Button>
        </div>}
      </div>
      <footer className="shrink-0 border-t border-line px-5 py-3">
        {error && <p role="alert" className="text-xs mb-2 text-err">{error}</p>}
        <div className="flex flex-wrap items-center gap-1.5">
          <Button variant="ghost" disabled={busy} onClick={dismiss}>{tr("稍后设置")}</Button>
          {firstRun && !dir && onOpenExisting && <Button type="button" data-open-existing="" disabled={busy}
            onClick={()=>void act('existing')}>
            <FolderOpen size={14} aria-hidden="true"/>
            {pending==='existing' ? tr("正在打开…") : tr("打开已有项目")}
          </Button>}
          <span className="flex-1"/>
          <Button disabled={busy || scanning} onClick={() => void act('check')}>
            <RefreshCw aria-hidden="true" size={14} className={pending === 'check' ? 'animate-spin' : ''}/>{tr("重新检测")}
          </Button>
          <Button variant="primary" disabled={!ready || busy} onClick={() => selected && finish(selected)}>
            {dir ? tr("进入对话") : tr("开始使用")}
          </Button>
        </div>
      </footer>
    </dialog>
  );
}
