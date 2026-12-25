import { tr } from '../i18n/index.js';
import { WindowsGit } from './WindowsGit';
import { LanguagePicker } from './DesktopPreferences';
import { useEffect, useRef, useState } from 'react';
import { ConnectionRow } from './accountControls/ConnectionRow';
import { connectionState, paused } from './accountControls/model';
import { RefreshCw } from 'lucide-react';
import { setupAgent } from '../shared/setup';
import { agentMeta } from '../shared/routing';
import { providerId, type AgentId, type AgentSnapshot, type DesktopMeta } from '../shared/types';
import type { HubClient } from '../shared/client';
import { Button } from './ui/Button';
import { HubLogo } from './ui/Icons';

interface Props {
  client: HubClient;
  dir?: string;
  enabled: AgentId[];
  preferred: AgentId;
  statuses: AgentSnapshot[];
  meta: DesktopMeta;
  refresh: (ping: boolean, id?: AgentId) => Promise<void>;
  connections: (tab: 'local' | 'cloud' | 'api') => void;
  dismiss: () => void;
  finish: (agent: AgentId) => void;
}
export function SetupGuide({ client, dir, enabled, preferred, statuses, meta, refresh, connections: openConnections, dismiss, finish }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const candidates = enabled.filter(id => !paused(providerId(id), statuses));
  const [choice, select] = useState(() => setupAgent(candidates.length ? candidates : enabled, statuses, preferred));
  const selected = choice && enabled.includes(choice) ? choice : enabled[0];
  const [busy, wait] = useState(false);
  const [error, fail] = useState('');
  const [probe, setProbe] = useState<AgentSnapshot>();
  const passed = !!selected && probe?.id === selected && !paused(providerId(selected), statuses);
  const reset = () => { setProbe(undefined); fail(''); };
  useEffect(reset, [statuses, selected]);
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    el.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')?.focus();
    return () => el.close();
  }, []);
  const check = async () => {
    reset();
    wait(true);
    try { await refresh(false); }
    catch { fail(tr("检测失败，请稍后重试。")); }
    finally { wait(false); }
  };
  return (
    <dialog ref={ref} aria-labelledby="setup-title"
      onCancel={e => { e.preventDefault(); if (!busy) dismiss(); }} onKeyDown={e => e.stopPropagation()}
      className="app-no-drag fixed m-auto w-[590px] max-w-[94vw] max-h-[92vh] overflow-auto p-0 bg-surface text-ink border border-line rounded-2xl shadow-2xl backdrop:bg-black/30 backdrop:backdrop-blur-sm">
      <div className="p-6 space-y-5">
        <header className="flex items-center gap-3">
          <HubLogo className="size-11" />
          <div>
            <h2 id="setup-title" className="font-semibold text-lg">{dir ? tr("连接项目成员") : tr("连接你的第一个 Agent")}</h2>
            <p className="text-[13px] text-ink-secondary mt-1">{tr("选择一名成员，连接后单独测试。之后可在「账号」里添加其他成员。")}</p>
          </div>
        </header>
        <LanguagePicker />
        <WindowsGit />
        <div className={'grid gap-2 ' + (enabled.length > 5 ? 'grid-cols-3' : 'grid-flow-col auto-cols-fr')}>
          {enabled.map(id => (
            <button key={id} disabled={busy} aria-pressed={selected === id} onClick={() => select(id)}
              className="cursor-pointer min-w-[90px] max-w-full flex-1 border rounded-xl py-2 px-2 space-y-1 transition-colors hover:bg-hover"
              style={{ borderColor: selected === id ? 'var(--agent-' + agentMeta(id).color + ')' : 'var(--border-subtle)',
                background: selected === id ? 'var(--agent-' + agentMeta(id).color + '-soft)' : undefined }}>
              <div className="text-[13px] font-semibold break-all">{agentMeta(id).shortName}</div>
              <div className="text-[11px] text-ink-secondary">
                {passed && selected === id ? tr("测试通过") : tr(connectionState(id, statuses).label)}
              </div>
            </button>
          ))}
        </div>
        {selected ? <div className="rounded-xl border border-line">
          <ConnectionRow key={selected} id={selected} statuses={passed && probe ? [probe, ...statuses] : statuses}
            dir={dir} client={client} locked={busy} onBusy={wait} refresh={id => refresh(false, id)}
            verify={(_, value) => setProbe(value)} invalidate={reset}/>
        </div> : <p className="text-sm text-ink-secondary">{tr("当前团队没有官方成员，请选择其他连接方式。")}</p>}
        <p className="text-xs leading-5 text-ink-secondary" role="status">
          {error || (passed ? tr("连接测试通过，可以开始使用。") : tr("开关对这台电脑上的所有项目生效。关闭会停止新调用和额度刷新，保留官方账号与团队设置。"))}
          {selected && agentMeta(selected).needsNode && meta.nodeRuntime?.source === 'unavailable' && tr(" 运行环境未就绪，请在账号页重试。")}
        </p>
        <div className="flex flex-wrap items-center gap-1 text-xs text-ink-muted">
          {tr("其他连接方式")}
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => openConnections('cloud')}>{tr("云端 API")}</Button>
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => openConnections('local')}>{tr("本地模型")}</Button>
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => openConnections('api')}>{tr("自定义 API")}</Button>
        </div>
        <footer className="flex items-center gap-2">
          <Button variant="ghost" disabled={busy} onClick={dismiss}>{tr("稍后设置")}</Button>
          <span className="flex-1"/>
          <Button disabled={busy} onClick={() => void check()}><RefreshCw size={14} className={busy ? 'animate-spin' : ''}/>{tr("重新检测")}</Button>
          <Button variant="primary" disabled={!passed || busy} onClick={() => selected && finish(selected)}>
            {dir ? tr("进入对话") : tr("开始使用")}
          </Button>
        </footer>
      </div>
    </dialog>
  );
}
