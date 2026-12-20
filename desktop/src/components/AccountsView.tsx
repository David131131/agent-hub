import type { HubClient } from '../shared/client';
import { ConnectionsPanel } from './ConnectionsPanel';
import { DesktopPreferences } from './DesktopPreferences';
import { isProvider, providerId } from '../shared/types';
import { WindowsGit } from './WindowsGit';
import { isWindows } from '../shared/platform';
import { useEffect, useRef, useState } from 'react';
import { Activity, Check, ChevronRight, Copy, Download, Loader2, LogIn, RefreshCw, ShieldCheck, Terminal } from 'lucide-react';
import { agentMeta } from '../shared/routing';
import type { ActionFeedback, AgentId, AgentSnapshot, DesktopMeta, HubConfig } from '../shared/types';
import { AuthStatusPill } from './ui/Badge';
import { Button } from './ui/Button';
import { AgentDot } from './ui/Icons';
import { teamHealth, type AccountChecks, type ConnectionTab } from './teamHealth';
import { useUsage } from './UsageControls';

export type { ConnectionTab };
const tabs = [['cli','官方 CLI'],['cloud','云端 API'],['local','本地模型'],['api','自定义 API']] as const;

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
    <section aria-label="项目团队连接状态" className="surface-card rounded-2xl px-4 py-3 space-y-2">
      <div className="flex items-center flex-wrap gap-x-3 gap-y-1 text-xs text-ink-muted">
        <h3 className="text-[13px] font-semibold text-ink">项目团队连接状态</h3>
        {active > 0 && <span>测试通过 {passed} / {active}</span>}
        {issues > 0 && <span className="font-medium text-warn">{issues} 项待处理</span>}
        {paused > 0 && <span>{paused} 人已暂停</span>}
        {members.length > 4 && (
          <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}
            className="ml-auto cursor-pointer text-ink-secondary hover:text-ink">
            {expanded ? '收起' : '查看全部 ' + members.length + ' 人'}
          </button>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        {visible.map(({ id, label, state, tab }) => {
          const provider = providerId(id);
          const name = isProvider(id) ? agentMeta(id).shortName : agentMeta(id).name;
          const group = tabs.find(([key]) => key === tab)![1];
          const title = '前往' + group + (tab === 'cloud' ? '，请选择 ' : '，查看 ') + agentMeta(provider).shortName;
          return (
            <button type="button" key={id} title={title} aria-label={name + '，' + label + '，' + title}
              className="inline-flex max-w-full items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-canvas border border-line hover:bg-hover cursor-pointer text-xs"
              onClick={() => {
                choose(tab);
                requestAnimationFrame(() => {
                  const target = document.getElementById('connection-' + provider) ?? document.getElementById('tab-' + tab);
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
      {active > 0 && <p className="text-xs text-ink-muted">重新检测只更新状态。「官方 CLI」页的 Ping 会测试每个账号的首位成员，可能消耗额度。</p>}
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
  const [checking, setChecking] = useState<'detect' | 'ping' | 'runtime' | null>(null);
  const runtime = meta?.nodeRuntime;
  const [detectError, setDetectError] = useState('');
  const [starting, setStarting] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<Record<string, ActionFeedback>>({});
  const lastAutoCheckRef = useRef(0);
  const pendingRefreshRef = useRef<AgentId | undefined>(undefined);
  const localOnly = useUsage()?.settings.mode === 'local-only';
  const [checks, setChecks] = useState<AccountChecks>({});
  const [showHealth, setShowHealth] = useState(false);
  const health = dir && config ? teamHealth(config, statuses, localOnly, checks) : undefined;
  const navigate = (next: ConnectionTab) => {
    setShowHealth(false);
    choose(next);
  };
  useEffect(() => setChecks({}), [dir, config, statuses]);
  const invalidate = (id: AgentId) => {
    setChecks((previous) => ({ ...previous, [providerId(id)]: 'changed' }));
    onInvalidate(id);
  };
  const verify = (id: AgentId) => {
    setChecks((previous) => ({ ...previous, [providerId(id)]: 'passed' }));
    onVerified(id);
  };

  // Automatically re-check agent auth status (free, no ping) when returning from Terminal.
  useEffect(() => {
    const onFocus = () => {
      const now = Date.now();
      if (!pendingRefreshRef.current && now - lastAutoCheckRef.current < 5_000) return;
      if (checking !== null) return;
      const pending = pendingRefreshRef.current;
      pendingRefreshRef.current = undefined;
      lastAutoCheckRef.current = now;
      void onDetect(false, pending).catch(() => setDetectError('检测失败，请检查账号配置后重新检测。'));
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [checking, onDetect]);

  const runCheck = async (ping: boolean) => {
    setChecking(ping ? 'ping' : 'detect');
    const pending = pendingRefreshRef.current;
    pendingRefreshRef.current = undefined;
    try {
      setDetectError('');
      await onDetect(ping, pending);
    } catch {
      setDetectError('检测失败，请检查账号配置后重新检测。');
    } finally {
      setChecking(null);
    }
  };

  const copyCmd = (key: string, cmd: string) => {
    void navigator.clipboard.writeText(cmd);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1500);
  };

  const handleInstall = async (id: AgentId) => {
    setStarting(true);
    try {
      const res = await onInstall(id);
      if (res.ok) pendingRefreshRef.current = id;
      setFeedback((prev) => ({ ...prev, [id]: res }));
    } catch (e) {
      setFeedback((prev) => ({ ...prev, [id]: { ok: false, message: String(e) } }));
    } finally {
      setStarting(false);
    }
  };

  const handleLogin = async (id: AgentId) => {
    try {
      const res = await onLogin(id);
      if (res.ok) {
        invalidate(id);
        pendingRefreshRef.current = id;
      }
      setFeedback((prev) => ({ ...prev, [id]: res }));
    } catch (error) {
      setFeedback((prev) => ({ ...prev, [id]: { ok: false, message: String(error) } }));
    }
  };

  return (
    <div className="h-full overflow-y-auto px-6 py-6 [@media(max-height:740px)]:py-3">
      <div className="max-w-[920px] mx-auto space-y-6 [@media(max-height:740px)]:space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="text-[18px] font-semibold tracking-[-0.02em] text-ink">模型与连接</h2>
            <p className="text-[13px] text-ink-muted mt-1 max-w-2xl leading-relaxed">
              在这里连接服务，再到「项目团队」选择成员、负责人和总结人。
            </p>
          </div>
          <div className="flex items-center gap-2">
            {onGuide && (
              <Button size="sm" onClick={onGuide}>
                连接向导
              </Button>
            )}
            <Button variant="secondary" size="sm" onClick={() => void runCheck(false)} disabled={checking !== null}>
              {checking === 'detect' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <RefreshCw className="w-3.5 h-3.5" />
              )}
              重新检测
            </Button>
            {tab === 'cli' && <Button
              variant="primary"
              size="sm"
              onClick={() => void runCheck(true)}
              disabled={checking !== null}
              title="向每个启用账号的首位成员发送测试请求，可能消耗额度"
            >
              {checking === 'ping' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Activity className="w-3.5 h-3.5" />
              )}
              测试连接 (Ping)
            </Button>}
          </div>
        </div>

        {detectError && <p role="alert" className="text-warn text-sm">{detectError}</p>}
        <div className="flex flex-wrap gap-2 items-center justify-between">
          <nav aria-label="连接类型" className="inline-flex gap-1 bg-hover p-1 rounded-xl">
            {tabs.map(([id,label])=>
              <button key={id} id={'tab-' + id} aria-pressed={tab===id} onClick={()=>navigate(id)}
                className={'text-[13px] font-medium rounded-lg px-4 py-1.5 cursor-pointer '+(tab===id?'text-ink bg-surface shadow-sm':'text-ink-muted hover:text-ink')}>{label}</button>)}
          </nav>
          {health && <Button size="sm" variant="ghost" aria-expanded={showHealth} onClick={() => setShowHealth(open => !open)}>
            <Activity size={14} />
            团队状态
            <span className={health.issues ? 'text-warn' : 'text-ink-muted'}>
              {health.issues ? health.issues + ' 项待处理' : health.passed + '/' + (health.members.length - health.paused) + ' 已测试通过'}
            </span>
            <ChevronRight size={13} className={showHealth ? 'rotate-90' : ''} />
          </Button>}
        </div>
        {health && showHealth && <TeamHealthSummary health={health} choose={navigate} />}
        {tab !== 'cli' ? <ConnectionsPanel key={tab} dir={dir} kind={tab} client={client} onVerified={verify} onInvalidate={invalidate} onRefresh={()=>onDetect(false)} /> : <>
        <DesktopPreferences accountOnly />
        <WindowsGit />
        {runtime && (
          <section aria-label="Node.js 和 npm" className="surface-card rounded-2xl px-5 py-4 flex gap-3 items-center">
            {runtime.source === 'unavailable' ? (
              <>
                <div className="flex-1">
                  <h3 className="text-[14px] font-semibold text-warn">Node.js 和 npm 未就绪</h3>
                  <p className="text-xs text-ink-secondary mt-1" role="alert">
                    {runtime.message}
                  </p>
                </div>
                <Button
                  size="sm"
                  disabled={checking !== null}
                  onClick={async () => {
                    setChecking('runtime');
                    try {
                      await onRetryNode();
                    } finally {
                      setChecking(null);
                    }
                  }}
                >
                  {checking === 'runtime' ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
                  {checking === 'runtime' ? '正在准备…' : '重试安装'}
                </Button>
              </>
            ) : (
              <>
                <span className="bg-ok-soft text-ok rounded-full p-1.5">
                  <Check size={16} />
                </span>
                <div className="flex-1">
                  <h3 className="text-[14px] font-semibold">
                    Node.js {runtime.node} · npm {runtime.npm}
                  </h3>
                  <p className="text-xs text-ink-secondary mt-1">
                    {runtime.source === 'managed'
                      ? '已自动安装到 Agent Hub 专用目录，系统环境保持不变。'
                      : '正在使用本机已有环境。'}
                    {statuses.length > 0 && !statuses.some((s) => s.installed && s.auth !== 'missing')
                      ? '选择一个 Agent，完成安装和登录即可开始。'
                      : ''}
                  </p>
                </div>
                <span className="text-[12px] text-ok font-medium">已就绪</span>
              </>
            )}
          </section>
        )}
        <div className="space-y-3.5">
          {statuses
            .filter((s) => isProvider(s.id) && !agentMeta(s.id).connection)
            .map((s) => {
              const info = agentMeta(s.id);
              const fb = feedback[s.id];
              const display = s.installed ? s.loginCommandText : s.installCommand;
              const command = (s.commandPrefix ?? '') + display;
              return (
                <div key={s.id} id={'connection-' + s.id} tabIndex={-1} className="surface-card rounded-2xl p-5 space-y-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2.5">
                        <AgentDot agent={s.id} size="md" />
                        <h3 className="text-[15px] font-semibold text-ink">{s.name}</h3>
                        <span className="text-[11px] text-ink-muted bg-hover px-1.5 py-0.5 rounded font-mono">
                          {info.cli}
                        </span>
                        <span className="text-[11px] text-ink-muted">{info.provider}</span>
                        <AuthStatusPill installed={s.installed} auth={s.auth} />
                      </div>
                      <p className="m-0 text-[12.5px] text-ink-secondary pl-5">
                        {s.id === 'dsh'
                          ? '按 DeepSeek API 用量单独计费。配置后在项目「团队」里启用。'
                          : '擅长 ' + s.strengths}
                      </p>
                    </div>

                    <div className="flex items-center gap-2">
                      {!s.installed ? (
                        <Button
                          variant="primary"
                          size="sm"
                          disabled={starting || (info.needsNode && runtime?.source === 'unavailable')}
                          onClick={() => void handleInstall(s.id)}
                        >
                          <Download className="w-3.5 h-3.5" />
                          {(s.id === 'dsh' || s.id === 'kimi') && s.version ? '升级 '+agentMeta(s.id).shortName : '一键安装'}
                        </Button>
                      ) : (
                        <Button
                          variant={s.auth === 'ok' ? 'secondary' : 'primary'}
                          size="sm"
                          onClick={() => void handleLogin(s.id)}
                        >
                          <LogIn className="w-3.5 h-3.5" />
                          {s.id === 'dsh' ? '配置 API Key' : s.auth === 'ok' ? '重新登录' : '一键登录'}
                        </Button>
                      )}
                    </div>
                  </div>

                  {/* Version & detail readout */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
                    <div className="rounded-xl bg-canvas border border-line px-3.5 py-2.5">
                      <div className="text-[10px] font-medium uppercase tracking-[0.05em] text-ink-muted mb-1">
                        版本与状态
                      </div>
                      <div className="font-mono text-[12px] text-ink truncate">
                        {s.installed ? s.version || '已安装' : '未检测到命令行工具'}
                      </div>
                      {s.pingTarget && s.pingPassed && s.auth === 'ok' && !checks[providerId(s.id)] && (
                        <div className="text-xs text-ink-secondary">
                          已测试 {agentMeta(s.pingTarget).name}{s.pingModel && ' · ' + s.pingModel}
                        </div>
                      )}
                      {s.detail ? (
                        <div className="text-[11.5px] text-ink-muted mt-0.5 break-words">{s.detail}</div>
                      ) : null}
                    </div>

                    <div className="rounded-xl bg-canvas border border-line px-3.5 py-2.5 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-[10px] font-medium uppercase tracking-[0.05em] text-ink-muted mb-1">
                          {s.installed ? (s.id === 'dsh' ? '编辑密钥文件' : '登录命令') : '安装命令'}
                        </div>
                        <code title={command} className="font-mono text-[11.5px] text-ink-secondary block truncate">
                          {display}
                        </code>
                      </div>
                      <button
                        onClick={() => copyCmd(s.id, command)}
                        className="p-1.5 rounded-md text-ink-muted hover:text-ink hover:bg-hover cursor-pointer shrink-0"
                        title="复制命令"
                      >
                        {copiedKey === s.id ? (
                          <Check className="w-3.5 h-3.5 text-ok" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                      </button>
                    </div>
                  </div>

                  <p className="m-0 text-[12px] text-ink-muted flex items-start gap-2">
                    <Terminal className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    <span>{s.loginHint}</span>
                  </p>

                  {fb ? (
                    <div
                      className={`rounded-lg px-3 py-2 text-[12px] ${
                        fb.ok ? 'text-ok bg-ok-soft' : 'text-warn bg-warn-soft'
                      }`}
                    >
                      {fb.message}
                    </div>
                  ) : null}
                </div>
              );
            })}
        </div>

        {/* Security & path note */}
        <div className="rounded-2xl border border-line bg-canvas p-4 space-y-2 text-[12px] text-ink-muted">
          <div className="flex items-center gap-2 text-ink-secondary font-medium">
            <ShieldCheck className="w-4 h-4" />
            <span>运行环境与隐私说明</span>
          </div>
          <p className="m-0 leading-relaxed">
            注意：Claude Code 的脚本化调用（<code className="font-mono">claude -p</code>
            ）可能消耗账号额度，实际计量和费用请以账号页面为准。
            {isWindows
              ? '启动时会检测 Windows 常用安装目录。安装和登录在 PowerShell 中完成。Claude 的 Windows 原生环境不提供 Bash 沙盒，请只执行可信项目。'
              : '启动时会自动检测 ~/.local/bin 和 /opt/homebrew/bin 等常用目录。'}
          </p>
          {meta ? (
            <div className="font-mono text-[11px] pt-1 space-y-0.5 opacity-80 break-all">
              <div>AGENT_HUB_HOME: {meta.hubHome}</div>
              <div>PROJECTS_DIR: {meta.projectsDir}</div>
              <div>PATH: {meta.enrichedPath}</div>
            </div>
          ) : null}
        </div>
        </>}
      </div>
    </div>
  );
}
