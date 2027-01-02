import { tr } from '../i18n/index.js';
import type { HubClient } from '../shared/client';
import { ConnectionsPanel } from './ConnectionsPanel';
import { DesktopPreferences } from './DesktopPreferences';
import { isProvider, providerId } from '../shared/types';
import { WindowsGit } from './WindowsGit';
import { SetupReadiness } from './gettingStarted/SetupReadiness';
import { isWindows } from '../shared/platform';
import { ConnectionRow } from './accountControls/ConnectionRow';
import { connectionState, nativeIds } from './accountControls/model';
import { useEffect, useState } from 'react';
import { Activity, ChevronRight, Loader2, RefreshCw, ShieldCheck } from 'lucide-react';
import { agentMeta } from '../shared/routing';
import type { ActionFeedback, AgentId, AgentSnapshot, DesktopMeta, HubConfig } from '../shared/types';
import { Button } from './ui/Button';
import { AgentDot } from './ui/Icons';
import { teamHealth, type AccountChecks, type ConnectionTab } from './teamHealth';
import { useUsage } from './UsageControls';

export type { ConnectionTab };
const tabs = [['cli','官方 Agent'],['cloud','云端 API'],['local','本地模型'],['api','自定义 API']] as const;

function TeamHealthSummary({ health, choose }: {
  health: ReturnType<typeof teamHealth>;
  choose: (tab: ConnectionTab) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const { members, issues, passed, paused } = health;
  const active = members.length - paused;
  const priority = { issue: 0, unchecked: 1, passed: 2, paused: 3 };
  const sorted = [...members].sort((a, b) => priority[a.state] - priority[b.state]);
  const visible = expanded ? sorted : sorted.slice(0, 4);
  return (
    <section aria-label={tr("项目团队连接状态")} className="surface-card rounded-2xl px-4 py-3 space-y-2">
      <div className="flex items-center flex-wrap gap-x-3 gap-y-1 text-xs text-ink-muted">
        <h3 className="text-[13px] font-semibold text-ink">{tr("项目团队连接状态")}</h3>
        {active > 0 && <span>{tr("测试通过 ")}{passed} / {active}</span>}
        {issues > 0 && <span className="font-medium text-warn">{issues}{tr(" 项待处理")}</span>}
        {paused > 0 && <span>{paused}{tr(" 人已暂停")}</span>}
        {members.length > 4 && (
          <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}
            className="ml-auto cursor-pointer text-ink-secondary hover:text-ink">
            {expanded ? tr("收起") : tr("查看全部 ") + members.length + tr(" 人")}
          </button>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        {visible.map(({ id, label, state, tab }) => {
          const provider = providerId(id);
          const name = isProvider(id) ? agentMeta(id).shortName : agentMeta(id).name;
          const group = tr(tabs.find(([key]) => key === tab)![1]);
          const title = tr("前往") + group + (tab === 'cloud' ? tr("，请选择 ") : tr("，查看 ")) + agentMeta(provider).shortName;
          return (
            <button type="button" key={id} title={title} aria-label={name + '，' + label + '，' + title}
              className="inline-flex max-w-full items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-canvas border border-line hover:bg-hover cursor-pointer text-xs"
              onClick={() => {
                choose(tab);
                requestAnimationFrame(() => {
                  const target = document.getElementById('connection-' + provider) ?? document.getElementById('connection-tab-' + provider) ?? document.getElementById('tab-' + tab);
                  target?.focus({ preventScroll: true });
                  target?.scrollIntoView({ block: 'nearest' });
                });
              }}>
              <AgentDot agent={id} size="xs" />
              <span className="truncate font-medium text-ink">{name}</span>
              <span className={'shrink-0 ' + (state === 'passed' ? 'text-ok' : state === 'issue' ? 'text-warn' : 'text-ink-secondary')}>
                {label}
              </span>
              <ChevronRight size={12} aria-hidden="true" className="shrink-0 text-ink-muted" />
            </button>
          );
        })}
      </div>
      {active > 0 && <p className="text-xs text-ink-muted">{tr("重新检测只更新状态。测试时可选择具体成员，可能消耗额度。")}</p>}
    </section>
  );
}

interface AccountsViewProps {
  dir?: string;
  config?: HubConfig;
  client: HubClient;
  onVerified: (agent: AgentId) => void;
  onInvalidate: (agent: AgentId) => void;
  tab: ConnectionTab;
  choose: (tab: ConnectionTab) => void;
  onGuide?: () => void;
  statuses: AgentSnapshot[];
  meta: DesktopMeta | null;
  onDetect: (ping: boolean, login?: AgentId) => Promise<void>;
  onRetryNode: () => Promise<void>;
  onInstall: (agent: AgentId) => Promise<ActionFeedback>;
  onLogin: (agent: AgentId) => Promise<ActionFeedback>;
}

export function AccountsView({
  client, dir, config, onVerified, onInvalidate, tab, choose, onGuide,
  statuses,
  meta,
  onDetect,
  onRetryNode,
  onInstall,
  onLogin,
}: AccountsViewProps) {
  const [checking, setChecking] = useState<'detect' | 'runtime' | null>(null);
  const [environmentRevision, setEnvironmentRevision] = useState(0);
  const runtime = meta?.nodeRuntime;
  const [detectError, setDetectError] = useState('');
  const [probes, setProbes] = useState<AgentSnapshot[]>([]);
  const rows = [...probes, ...statuses];
  const connected = nativeIds.filter(id => connectionState(id, rows).active).length;
  const localOnly = useUsage()?.settings.mode === 'local-only';
  const [checks, setChecks] = useState<AccountChecks>({});
  const [showHealth, setShowHealth] = useState(false);
  const health = dir && config ? teamHealth(config, rows, localOnly, checks) : undefined;
  const navigate = (next: ConnectionTab) => {
    setShowHealth(false);
    choose(next);
  };
  useEffect(() => { setChecks({}); setProbes([]); }, [dir, config, statuses]);
  const invalidate = (id: AgentId) => {
    setProbes(prev => prev.filter(p => providerId(p.id) !== providerId(id)));
    setChecks((previous) => ({ ...previous, [providerId(id)]: 'changed' }));
    onInvalidate(id);
  };
  const verify = (id: AgentId) => {
    setChecks((previous) => ({ ...previous, [providerId(id)]: 'passed' }));
    onVerified(id);
  };

  const verifiedNative = (id: AgentId, result: AgentSnapshot) => {
    setChecks(prev => ({ ...prev, [providerId(id)]: undefined }));
    setProbes(prev => [...prev.filter(p => p.id !== id), result]);
    onVerified(id);
  };
  const runCheck = async () => {
    setChecking('detect');
    setEnvironmentRevision(n => n + 1);
    try {
      setDetectError('');
      await onDetect(false);
    } catch {
      setDetectError(tr("检测失败，请检查账号配置后重新检测。"));
    } finally {
      setChecking(null);
    }
  };

  return (
    <div className="h-full overflow-y-auto px-6 py-6 [@media(max-height:740px)]:py-3">
      <div className="max-w-[920px] mx-auto space-y-6 [@media(max-height:740px)]:space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="text-[18px] font-semibold tracking-[-0.02em] text-ink">{tr("模型与连接")}</h2>
            <p className="text-[13px] text-ink-muted mt-1 max-w-2xl leading-relaxed">
              {tr("在这台电脑上启用服务，再到「项目团队」选择参与工作的成员。")}
            </p>
          </div>
          <div className="flex items-center gap-2">
            {onGuide && (
              <Button size="sm" onClick={onGuide}>
                {tr("连接向导")}
              </Button>
            )}
            <Button variant="secondary" size="sm" onClick={() => void runCheck()} disabled={checking !== null}>
              {checking === 'detect' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <RefreshCw className="w-3.5 h-3.5" />
              )}
              {tr("重新检测")}
            </Button>
          </div>
        </div>

        {detectError && <p role="alert" className="text-warn text-sm">{detectError}</p>}
        <div className="flex flex-wrap gap-2 items-center justify-between">
          <nav aria-label={tr("连接类型")} className="inline-flex gap-1 bg-hover p-1 rounded-xl">
            {tabs.map(([id,label])=>
              <button key={id} id={'tab-' + id} aria-pressed={tab===id} onClick={()=>navigate(id)}
                className={'text-[13px] font-medium rounded-lg px-4 py-1.5 cursor-pointer '+(tab===id?'text-ink bg-surface shadow-sm':'text-ink-muted hover:text-ink')}>{tr(label)}</button>)}
          </nav>
          {health && <Button size="sm" variant="ghost" aria-expanded={showHealth} onClick={() => setShowHealth(open => !open)}>
            <Activity size={14} />
            {tr("团队状态")}
            <span className={health.issues ? 'text-warn' : 'text-ink-muted'}>
              {health.issues ? health.issues + tr(" 项待处理") : health.passed + '/' + (health.members.length - health.paused) + tr(" 已测试通过")}
            </span>
            <ChevronRight size={13} className={showHealth ? 'rotate-90' : ''} />
          </Button>}
        </div>
        {health && showHealth && <TeamHealthSummary health={health} choose={navigate} />}
        {tab !== 'cli' ? <ConnectionsPanel key={tab} dir={dir} kind={tab} client={client} onVerified={verify}
          statuses={statuses} config={config} onInvalidate={invalidate} onRefresh={() => onDetect(false)} /> : <>
          <div className="flex items-center justify-between text-xs text-ink-secondary gap-2">
            <span>{localOnly ? tr("仅本地模式下，官方 Agent 暂停调用。") : tr("启用或重新检测时，不会发送测试消息。")}</span>
            <span className="tabular-nums">{tr("已启用 ")}{connected} / {nativeIds.length}</span>
          </div>
          <section aria-label={tr("官方 Agent")} className="surface-card rounded-2xl divide-y divide-line">
            {nativeIds.map(provider => <ConnectionRow key={provider} id={provider} statuses={rows}
              dir={dir} client={client} config={config} localOnly={localOnly} locked={!!checking}
              refresh={id => onDetect(false, id)} verify={verifiedNative} invalidate={invalidate}
              install={onInstall} login={onLogin}/>)}
          </section>
          <p className="flex gap-2 text-xs text-ink-muted leading-5">
            <ShieldCheck className="shrink-0 mt-0.5" size={15}/>
            {tr("关闭后停止所有项目的新调用和额度刷新，保留官方登录、会话记录和团队分工。")}
          </p>
          {client.setupCheck ? (
            <SetupReadiness revision={environmentRevision} client={client} node={runtime} locked={!!checking} retry={async()=>{
              setChecking('runtime');
              try { await onRetryNode(); }
              finally { setChecking(null); }
            }}/>
          ) : <WindowsGit />}
          {!client.setupCheck && runtime?.source === 'unavailable' &&
            <div className="flex gap-3 items-center rounded-xl bg-warn-soft p-3 text-xs text-ink">
              <span className="flex-1">{tr("部分成员的运行环境未就绪，请重新准备。")}</span>
              <Button size="sm" disabled={!!checking} onClick={async () => {
                setChecking('runtime');
                try { await onRetryNode(); }
                catch { setDetectError(tr("准备失败，请稍后重试。")); }
                finally { setChecking(null); }
              }}>{checking === 'runtime' ? tr("正在准备…") : tr("重试安装")}</Button>
            </div>}
          <details className="text-xs text-ink-secondary">
            <summary className="cursor-pointer font-medium">{tr("额度查询与隐私")}</summary>
            <div className="mt-3 space-y-2 leading-5">
              <DesktopPreferences accountOnly />
              {runtime && runtime.source !== 'unavailable' && <p>{tr("运行环境已就绪。")}</p>}
              <p>{tr("测试和实际调用可能消耗额度，费用以服务商为准。")}{isWindows && tr("Claude 的 Windows 原生环境缺少隔离保护，请只运行可信项目。")}</p>
            </div>
          </details>
        </>}
      </div>
    </div>
  );
}
