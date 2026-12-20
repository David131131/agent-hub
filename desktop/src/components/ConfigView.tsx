import { type ReactNode, useEffect, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  Code2,
  FileText,
  GitBranch,
  ListChecks,
  type LucideIcon,
  RotateCcw,
  Save,
  SlidersHorizontal,
} from 'lucide-react';
import { AGENT_META, TASK_TYPE_LABELS } from '../shared/routing';
import type { AgentId, ConfigSnapshot, HubConfig, ProjectEntry } from '../shared/types';
import { AGENT_IDS, TASK_TYPES } from '../shared/types';
import { Button } from './ui/Button';
import { AgentDot } from './ui/Icons';

import { projectOverrides } from '../shared/projectOverrides';
interface ConfigViewProps {
  onDirty: (dirty: boolean) => void;
  initialScope?:'project'|'global';
  reviewTrust?:(fingerprint:string)=>Promise<void>;
  snapshot: ConfigSnapshot;
  currentProject: ProjectEntry | null;
  onSave: (scope: 'global' | 'project', data: Record<string, unknown>) => Promise<void>;
}

function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v));
}

function SettingSwitch({ icon: Icon, title, description, checked, onChange }: {
  icon: LucideIcon;
  title: string;
  description: string;
  checked: boolean;
  onChange: (enabled: boolean) => void;
}) {
  return (
    <label className="flex items-center gap-4 px-5 py-5 cursor-pointer hover:bg-hover transition-colors">
      <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-hover text-ink-secondary">
        <Icon size={18} aria-hidden="true" />
      </span>
      <span className="flex-1">
        <span className="block text-[14px] font-medium text-ink">{title}</span>
        <span className="block mt-1 text-[12px] leading-relaxed text-ink-muted">{description}</span>
      </span>
      <input
        type="checkbox"
        role="switch"
        aria-label={title}
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        className="peer sr-only"
      />
      <span aria-hidden="true" className="w-9 h-5 p-0.5 shrink-0 rounded-full bg-ink-muted/45 peer-checked:bg-accent peer-focus-visible:ring-2 peer-focus-visible:ring-ink peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-surface transition-colors">
        <span className={`block size-4 rounded-full shadow-sm transition-transform ${checked ? 'bg-accent-ink translate-x-4' : 'bg-white'}`} />
      </span>
    </label>
  );
}

function VisualSettings({ draft, onChange, children }: {
  draft: HubConfig;
  onChange: (patch: Partial<HubConfig>) => void;
  children: ReactNode;
}) {
  return (
    <>
      <section aria-label="常用设置" className="surface-card rounded-2xl overflow-hidden divide-y divide-line/60">
        <SettingSwitch
          icon={GitBranch}
          title="智能分配"
          description="根据任务类型和剩余额度选择合适的 Agent。"
          checked={draft.smartRouting.enabled}
          onChange={(enabled) => onChange({ smartRouting: { ...draft.smartRouting, enabled } })}
        />
        <SettingSwitch
          icon={ListChecks}
          title="自动验收"
          description="对比改动前后的构建与测试结果。命令在本机执行，请仅对可信项目开启。"
          checked={draft.verification.enabled}
          onChange={(enabled) => onChange({ verification: { ...draft.verification, enabled } })}
        />
        <SettingSwitch
          icon={FileText}
          title="工作总结"
          description="任务结束时，自动汇总每位 Agent 的改动和待办事项。"
          checked={draft.review}
          onChange={(review) => onChange({ review })}
        />
      </section>
      <details className="group/advanced">
        <summary className="flex items-center gap-3 cursor-pointer p-4 rounded-xl hover:bg-hover transition-colors list-none">
          <SlidersHorizontal size={16} className="text-ink-secondary shrink-0" />
          <span className="font-medium text-[13.5px] text-ink shrink-0">高级设置</span>
          <span className="text-[12px] text-ink-muted truncate">任务分配、动态计划、并行与降级、验收和 CLI 参数</span>
          <ChevronDown size={16} className="ml-auto shrink-0 text-ink-muted transition-transform group-open/advanced:rotate-180" />
        </summary>
        <div className="mt-3 space-y-4">
          {children}
        </div>
      </details>
    </>
  );
}

export function ConfigView({ onDirty, snapshot, currentProject, onSave,initialScope,reviewTrust }: ConfigViewProps) {
  const [scope, setScope] = useState<'global' | 'project'>(currentProject && initialScope==='project'?'project':'global');
  const [viewMode, setViewMode] = useState<'visual' | 'json'>('visual');
  const scopedConfig = scope === 'global' ? snapshot.globalEffective : (snapshot.projectEffective ?? snapshot.effective);
  const [draft, setDraft] = useState<HubConfig>(() => clone(scopedConfig));
  const [jsonText, setJsonText] = useState('');
  const [jsonEdited, setJsonEdited] = useState(false);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    setDraft(clone(scopedConfig));
    setJsonEdited(false);
    const raw = scope === 'global' ? snapshot.globalRaw : snapshot.projectRaw ?? {};
    setJsonText(JSON.stringify(scope==='project'||Object.keys(raw).length ? raw : scopedConfig, null, 2));
  }, [snapshot, scope, scopedConfig]);

  const dirty = saving || JSON.stringify(draft) !== JSON.stringify(scopedConfig) || (viewMode === 'json' && jsonEdited);
  useEffect(() => { onDirty(dirty); }, [dirty, onDirty]);
  useEffect(() => () => onDirty(false), [onDirty]);

  const updateRouting = (type: keyof HubConfig['routing'], agent: AgentId) => {
    setDraft((prev) => ({ ...prev, routing: { ...prev.routing, [type]: agent } }));
    setStatus(null);
  };

  const updateSmart = (patch: Partial<HubConfig['smartRouting']>) => {
    setDraft(prev => ({...prev, smartRouting: {...prev.smartRouting, ...patch}}));
    setStatus(null);
  };

  const moveFallback = (index: number, dir: -1 | 1) => {
    setDraft((prev) => {
      const next = [...prev.fallbackOrder];
      const target = index + dir;
      if (target < 0 || target >= next.length) return prev;
      [next[index], next[target]] = [next[target]!, next[index]!];
      return { ...prev, fallbackOrder: next };
    });
    setStatus(null);
  };

  const visualPayload=()=>scope==='project'?projectOverrides(snapshot.projectRaw,scopedConfig,draft):draft as unknown as Record<string,unknown>;
  const trust=scope==='project'?snapshot.projectTrust:undefined;
  const handleSave = async () => {
    setSaving(true);
    setStatus(null);
    try {
      let payload: Record<string, unknown>;
      if (viewMode === 'json') {
        const parsed = JSON.parse(jsonText);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('配置根层级必须是 JSON 对象。');
        }
        payload = parsed as Record<string, unknown>;
      } else {
        payload = visualPayload();
      }
      await onSave(scope, payload);
      setStatus({ kind: 'ok', text: `已保存到 ${scope === 'global' ? snapshot.globalPath : snapshot.projectPath}` });
    } catch (e) {
      setStatus({ kind: 'err', text: (e as Error).message });
    } finally {
      setSaving(false);
    }
  };

  const handleReset = () => {
    setDraft(clone(scopedConfig));
    setJsonEdited(false);
    const raw = scope === 'global' ? snapshot.globalRaw : snapshot.projectRaw ?? {};
    setJsonText(JSON.stringify(scope==='project'||Object.keys(raw).length ? raw : scopedConfig, null, 2));
    setStatus(null);
  };

  const activeFilePath = scope === 'global' ? snapshot.globalPath : snapshot.projectPath;

  return (
    <div className="h-full flex flex-col min-h-0">
      <div className="flex-1 overflow-y-auto px-6 py-6">
        <div className="max-w-[920px] mx-auto space-y-6">
          {snapshot.team && <p className="text-xs px-3 py-2 bg-hover text-ink-secondary rounded-xl">此项目已使用本机团队设置。负责人、总结、并行和已指定的模型以「项目团队」为准，恢复跟随配置后使用这里的值。</p>}
          {/* Header & switches */}
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-[18px] font-semibold tracking-[-0.02em] text-ink">运行设置</h2>
              <p className="text-[12.5px] font-mono text-ink-muted mt-1 break-all">
                {activeFilePath ?? '未选择项目'}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex items-center rounded-lg bg-hover p-0.5">
                <button
                  onClick={() => setScope('global')}
                  className={`px-2.5 py-1 rounded-md text-[12px] font-medium cursor-pointer transition-colors ${
                    scope === 'global' ? 'bg-surface text-ink shadow-xs' : 'text-ink-muted hover:text-ink'
                  }`}
                >
                  全局配置
                </button>
                <button
                  onClick={() => setScope('project')}
                  disabled={!currentProject}
                  className={`px-2.5 py-1 rounded-md text-[12px] font-medium cursor-pointer transition-colors disabled:opacity-40 ${
                    scope === 'project' ? 'bg-surface text-ink shadow-xs' : 'text-ink-muted hover:text-ink'
                  }`}
                >
                  项目覆盖
                </button>
              </div>
              <div className="inline-flex items-center rounded-lg bg-hover p-0.5">
                <button
                  onClick={() => setViewMode('visual')}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[12px] font-medium cursor-pointer transition-colors ${
                    viewMode === 'visual' ? 'bg-surface text-ink shadow-xs' : 'text-ink-muted hover:text-ink'
                  }`}
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                  可视化
                </button>
                <button
                  onClick={() => {
                    setJsonEdited(false);
                    setJsonText(JSON.stringify(visualPayload(), null, 2));
                    setViewMode('json');
                  }}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[12px] font-medium cursor-pointer transition-colors ${
                    viewMode === 'json' ? 'bg-surface text-ink shadow-xs' : 'text-ink-muted hover:text-ink'
                  }`}
                >
                  <Code2 className="w-3.5 h-3.5" />
                  JSON
                </button>
              </div>
            </div>
          </div>

          {trust && <div className="rounded-xl p-3 border border-line bg-surface text-xs">
            <div className="flex items-center justify-between gap-2">
              <b>{trust.status==='trusted'?'已信任当前项目配置':'限制模式 · 已忽略项目执行设置'}</b>
              {reviewTrust && <button type="button" className="cursor-pointer underline" onClick={()=>void reviewTrust(trust.fingerprint).catch(e=>setStatus({kind:'err',text:(e as Error).message}))}>
                {trust.status==='trusted'?'撤销信任':'检查并授权'}
              </button>}
            </div>
            <p className="text-ink-muted my-1 break-all">可在 JSON 中检查原始设置。变更后需重新确认。</p>
            <div className="font-mono break-all max-h-20 overflow-auto">{trust.fields.join(' · ')}</div>
          </div>}
          {viewMode === 'json' ? (
            <div className="space-y-2">
              <textarea
                value={jsonText}
                onChange={(e) => {
                  setJsonEdited(true);
                  setJsonText(e.target.value);
                  setStatus(null);
                }}
                spellCheck={false}
                className="terminal-surface w-full h-[520px] rounded-2xl p-4 font-mono text-[12.5px] leading-relaxed focus:outline-none focus:ring-1 focus:ring-line-strong resize-y"
              />
            </div>
          ) : (
            <VisualSettings
              draft={draft}
              onChange={(patch) => {
                setDraft((prev) => ({ ...prev, ...patch }));
                setStatus(null);
              }}
            >
              <section className="surface-card rounded-2xl p-5 space-y-3">
                <h3 className="text-[14px] font-semibold text-ink">智能分配规则</h3>
                <p className="text-[12px] text-ink-muted">
                  优先按任务分配矩阵或 Lead 建议选人。额度达到保留线时，优先交给额度充足的 Agent。未知额度按原规则处理。
                </p>
                <fieldset disabled={!draft.smartRouting.enabled} className="flex flex-wrap items-center gap-x-6 gap-y-3 text-[12.5px] text-ink-secondary disabled:opacity-50">
                  <label className="flex items-center gap-2">
                    额度保留线
                    <input type="number" min={0} max={100} value={draft.smartRouting.reservePercent}
                      onChange={e => updateSmart({ reservePercent: Math.min(100, Math.max(0, Math.round(Number(e.target.value)))) })}
                      className="w-16 h-8 px-2 rounded-lg bg-canvas border border-line font-mono text-ink" />%
                  </label>
                  <label className="flex items-center gap-2">
                    <input type="checkbox" className="w-4 h-4 accent-current" checked={draft.smartRouting.balanceLoad}
                      onChange={e => updateSmart({balanceLoad: e.target.checked})} />
                    优先空闲的 Agent
                  </label>
                  <label className="flex items-center gap-2">
                    <input type="checkbox" className="w-4 h-4 accent-current" checked={draft.smartRouting.useHistory}
                      onChange={e => updateSmart({useHistory: e.target.checked})} />
                    参考本项目同类任务记录
                  </label>
                </fieldset>
                {draft.smartRouting.enabled && draft.smartRouting.useHistory && (
                  <p className="text-[11.5px] text-ink-muted">同一 Agent 至少执行过 3 次同类任务，且成功率低于 50% 时，优先考虑其他人选。</p>
                )}
              </section>
              <section className="surface-card rounded-2xl p-5 space-y-3">
                <label className="flex items-center justify-between gap-3 text-[14px] font-semibold text-ink">
                  默认启用动态计划调整
                  <input type="checkbox" className="w-4 h-4 accent-current" checked={draft.adaptivePlanning.enabled}
                    onChange={e => {
                      setDraft({...draft, adaptivePlanning: {...draft.adaptivePlanning, enabled:e.target.checked}});
                      setStatus(null);
                    }} />
                </label>
                <p className="text-[12px] text-ink-muted leading-relaxed">
                  Lead 根据每批结果给未开始的任务补充说明或增加依赖，保留已有任务、验收标准和手动分配。仅在 Git 隔离副本中生效，每次复核会额外调用模型。
                </p>
                <label className="flex items-center justify-between gap-3 text-[12.5px] text-ink-secondary">
                  每次运行的复核上限
                  <select className="rounded-lg border border-line px-2 py-1 bg-canvas text-ink"
                    value={draft.adaptivePlanning.maxReviews}
                    onChange={e => {
                      setDraft({...draft, adaptivePlanning: {...draft.adaptivePlanning, maxReviews:Number(e.target.value)}});
                      setStatus(null);
                    }}>
                    {[1,2,3,4,5].map(n=><option key={n} value={n}>{n} 次</option>)}
                  </select>
                </label>
                <p className="text-[11.5px] text-ink-muted">多批次计划可在执行前单独开关，复核上限同样适用。</p>
              </section>
              {/* Task Routing Matrix */}
              <section className="surface-card rounded-2xl overflow-hidden">
                <div className="px-5 pt-5 pb-3">
                  <h3 className="text-[14px] font-semibold text-ink">任务分配矩阵</h3>
                  <p className="text-[12px] text-ink-muted mt-0.5">
                    决定每种任务类型默认交给哪个 agent 执行；改完保存后下次计划立即生效。
                  </p>
                </div>
                <div className="py-2">
                  {TASK_TYPES.map((type) => {
                    const meta = TASK_TYPE_LABELS[type];
                    const selected = draft.routing[type];
                    return (
                      <div
                        key={type}
                        className="px-5 py-2.5 flex flex-wrap items-center justify-between gap-3 even:bg-hover"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="text-[13px] font-medium text-ink">{meta.label}</span>
                            <span className="font-mono text-[10.5px] text-ink-muted">{type}</span>
                          </div>
                          <div className="text-[11px] text-ink-muted mt-0.5">{meta.desc}</div>
                        </div>

                        <div className="inline-flex items-center rounded-xl bg-hover p-0.5">
                          {(AGENT_IDS as readonly AgentId[]).map((agent) => {
                            const active = selected === agent;
                            return (
                              <button
                                key={agent}
                                onClick={() => updateRouting(type, agent)}
                                className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-[12px] font-medium transition-all cursor-pointer ${
                                  active
                                    ? 'bg-surface text-ink shadow-xs'
                                    : 'text-ink-muted hover:text-ink'
                                }`}
                              >
                                <span className={active ? 'opacity-100' : 'opacity-35 transition-opacity'}>
                                  <AgentDot agent={agent} size="xs" />
                                </span>
                                {AGENT_META[agent].shortName}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>

              {/* Execution & Fallback */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <section className="surface-card rounded-2xl p-5 space-y-4">
                  <h3 className="text-[14px] font-semibold text-ink">并行与执行</h3>

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-[12.5px]">
                      <span className="text-ink-secondary">最大并发任务数</span>
                      <span className="font-mono font-semibold text-ink tabular-nums">
                        {draft.concurrency}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={1}
                      max={8}
                      value={draft.concurrency}
                      onChange={(e) => {
                        setDraft((p) => ({ ...p, concurrency: Number(e.target.value) }));
                        setStatus(null);
                      }}
                      className="w-full accent-current"
                    />
                    <div className="text-[11px] text-ink-muted">默认 3；并行越费额度，按需调节。</div>
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-[12.5px] text-ink-secondary block">单个任务超时（分钟）</label>
                    <input
                      type="number"
                      min={1}
                      max={180}
                      value={draft.taskTimeoutMinutes}
                      onChange={(e) => {
                        setDraft((p) => ({ ...p, taskTimeoutMinutes: Math.max(1, Number(e.target.value) || 30) }));
                        setStatus(null);
                      }}
                      className="w-28 h-8.5 px-3 rounded-lg bg-canvas border border-line font-mono text-[13px] text-ink focus:outline-none focus:border-line-strong"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label className="flex items-center justify-between gap-2 text-[12.5px] text-ink-secondary">
                      临时故障自动重试
                      <select className="rounded-lg border border-line px-2 py-1 bg-canvas text-ink"
                        value={draft.maxTaskRetries}
                        onChange={e => {
                          setDraft(prev => ({ ...prev, maxTaskRetries: Number(e.target.value) }));
                          setStatus(null);
                        }}>
                        {[0, 1, 2, 3].map(n => <option key={n} value={n}>{n ? `最多 ${n} 次` : '关闭'}</option>)}
                      </select>
                    </label>
                    <p className="text-[11.5px] leading-relaxed text-ink-muted">
                      仅在隔离副本遇到网络中断或服务暂时不可用时续做，可能额外消耗额度。限流由其他 Agent 接力。
                    </p>
                  </div>

                  <fieldset className="border-t border-line pt-4 space-y-3 text-[12.5px]">
                    <legend className="font-medium text-ink">验收与修复</legend>
                    <label className="flex justify-between items-center">
                      自动修复上限
                      <select className="rounded-lg border border-line px-2 py-1 bg-canvas" disabled={!draft.verification.enabled}
                        value={draft.verification.maxRepairRounds}
                        onChange={e => setDraft({ ...draft, verification: { ...draft.verification, maxRepairRounds: Number(e.target.value) } })}>
                        {[0,1,2,3,4,5].map(n => <option key={n} value={n}>{n ? n + ' 轮' : '不修复'}</option>)}
                      </select>
                    </label>
                    <label className="flex justify-between items-center">
                      优先修复者
                      <select className="rounded-lg border border-line px-2 py-1 bg-canvas" disabled={!draft.verification.enabled}
                        value={draft.verification.repairAgent ?? ''}
                        onChange={e => setDraft({ ...draft, verification: { ...draft.verification, repairAgent: (e.target.value || undefined) as AgentId | undefined } })}>
                        <option value="">原任务负责人</option>
                        {AGENT_IDS.map(id => <option key={id} value={id}>{AGENT_META[id].shortName}</option>)}
                      </select>
                    </label>
                    <p className="text-[11px] text-ink-muted">自定义命令与超时可在 JSON 中设置 verification.commands 和 timeoutSeconds。</p>
                  </fieldset>
                  <div className="space-y-2.5 pt-1">
                    <label className="flex items-center justify-between gap-3">
                      <span className="text-[12.5px] text-ink-secondary">负责总结的 Agent</span>
                      <select
                        disabled={!draft.review}
                        value={draft.reviewer ?? 'gemini'}
                        onChange={(e) => {
                          setDraft((p) => ({ ...p, reviewer: e.target.value as AgentId }));
                          setStatus(null);
                        }}
                        className="h-8 px-2.5 rounded-lg bg-canvas border border-line text-[12px] text-ink"
                      >
                        <option value="gemini">Gemini（默认）</option>
                        <option value="claude">Claude Code</option>
                        <option value="codex">Codex</option>
                      </select>
                    </label>

                    <label className="flex items-center justify-between gap-3 cursor-pointer">
                      <div>
                        <div className="text-[13px] font-medium text-ink">优先信任 Lead 的选人建议</div>
                        <div className="text-[11.5px] text-ink-muted">启用后覆盖上方任务类型路由表</div>
                      </div>
                      <input
                        type="checkbox"
                        checked={draft.trustLeadAgentChoice}
                        onChange={(e) => {
                          setDraft((p) => ({ ...p, trustLeadAgentChoice: e.target.checked }));
                          setStatus(null);
                        }}
                        className="w-4 h-4 accent-current"
                      />
                    </label>
                  </div>
                </section>

                <section className="surface-card rounded-2xl p-5 space-y-4">
                  <div>
                    <h3 className="text-[14px] font-semibold text-ink">不可用时降级顺序</h3>
                    <p className="text-[11.5px] text-ink-muted mt-0.5">
                      某个 agent 未安装或未登录时，按此顺序自动改派。
                    </p>
                  </div>
                  <div className="space-y-2">
                    {draft.fallbackOrder.map((id, idx) => (
                      <div
                        key={id}
                        className="flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl bg-hover"
                      >
                        <div className="flex items-center gap-2.5">
                          <span className="font-mono text-[11px] text-ink-muted w-4">{idx + 1}.</span>
                          <AgentDot agent={id} size="sm" />
                          <span className="text-[13px] font-medium text-ink">{AGENT_META[id].name}</span>
                        </div>
                        <div className="flex items-center gap-1">
                          <button
                            onClick={() => moveFallback(idx, -1)}
                            disabled={idx === 0}
                            className="p-1 rounded text-ink-muted hover:text-ink hover:bg-hover disabled:opacity-30 cursor-pointer"
                            aria-label="上移"
                          >
                            <ArrowUp className="w-3.5 h-3.5" />
                          </button>
                          <button
                            onClick={() => moveFallback(idx, 1)}
                            disabled={idx === draft.fallbackOrder.length - 1}
                            className="p-1 rounded text-ink-muted hover:text-ink hover:bg-hover disabled:opacity-30 cursor-pointer"
                            aria-label="下移"
                          >
                            <ArrowDown className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>

                  <div className="space-y-1.5 pt-2">
                    <label className="text-[12.5px] text-ink-secondary block">默认新建项目目录</label>
                    <input
                      type="text"
                      value={draft.projectsDir}
                      onChange={(e) => {
                        setDraft((p) => ({ ...p, projectsDir: e.target.value }));
                        setStatus(null);
                      }}
                      className="w-full h-8.5 px-3 rounded-lg bg-canvas border border-line font-mono text-[12px] text-ink focus:outline-none focus:border-line-strong"
                    />
                  </div>
                </section>
              </div>

              {/* Per-agent CLI parameters */}
              <section className="surface-card rounded-2xl overflow-hidden">
                <div className="px-5 pt-5 pb-3">
                  <h3 className="text-[14px] font-semibold text-ink">各 Agent 模型与沙盒</h3>
                  <p className="text-[12px] text-ink-muted mt-0.5">
                    模型留空则始终使用各官方 CLI 的默认最新模型。
                  </p>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-3 divide-y md:divide-y-0 md:divide-x divide-line">
                  {/* Claude */}
                  <div className="p-4 space-y-3">
                    <div className="flex items-center gap-2 text-[13px] font-semibold text-ink">
                      <AgentDot agent="claude" size="sm" />
                      Claude Code
                    </div>
                    <label className="block space-y-1">
                      <span className="text-[11px] text-ink-muted">模型覆盖（可选）</span>
                      <input
                        type="text"
                        placeholder="默认最新"
                        value={draft.agents.claude.model ?? ''}
                        onChange={(e) => {
                          setStatus(null);
                          setDraft((p) => ({
                            ...p,
                            agents: {
                              ...p.agents,
                              claude: { ...p.agents.claude, model: e.target.value || undefined },
                            },
                          }));
                        }}
                        className="w-full h-8 px-2.5 rounded-lg bg-canvas border border-line font-mono text-[12px] text-ink"
                      />
                    </label>
                    <label className="block space-y-1">
                      <span className="text-[11px] text-ink-muted">思考强度（reasoning effort）</span>
                      <select
                        value={draft.agents.claude.effort ?? ''}
                        onChange={(e) => {
                          setStatus(null);
                          setDraft((p) => ({
                            ...p,
                            agents: {
                              ...p.agents,
                              claude: { ...p.agents.claude, effort: e.target.value || undefined },
                            },
                          }));
                        }}
                        className="w-full h-8 px-2 rounded-lg bg-canvas border border-line font-mono text-[12px] text-ink"
                      >
                        <option value="">默认</option>
                        <option value="low">low（低）</option>
                        <option value="medium">medium（中）</option>
                        <option value="high">high（高）</option>
                        <option value="xhigh">xhigh（超高）</option>
                        <option value="max">max（最大）</option>
                      </select>
                    </label>
                    <label className="block space-y-1">
                      <span className="text-[11px] text-ink-muted">权限模式</span>
                      <select
                        value={draft.agents.claude.workerPermissionMode}
                        onChange={(e) => {
                          setStatus(null);
                          setDraft((p) => ({
                            ...p,
                            agents: {
                              ...p.agents,
                              claude: { ...p.agents.claude, workerPermissionMode: e.target.value },
                            },
                          }));
                        }}
                        className="w-full h-8 px-2 rounded-lg bg-canvas border border-line font-mono text-[12px] text-ink"
                      >
                        <option value="acceptEdits">acceptEdits</option>
                        <option value="auto">auto</option>
                        <option value="bypassPermissions">bypassPermissions</option>
                      </select>
                    </label>
                  </div>

                  {/* Codex */}
                  <div className="p-4 space-y-3">
                    <div className="flex items-center gap-2 text-[13px] font-semibold text-ink">
                      <AgentDot agent="codex" size="sm" />
                      Codex
                    </div>
                    <label className="block space-y-1">
                      <span className="text-[11px] text-ink-muted">模型覆盖（可选）</span>
                      <input
                        type="text"
                        placeholder="默认最新"
                        value={draft.agents.codex.model ?? ''}
                        onChange={(e) => {
                          setStatus(null);
                          setDraft((p) => ({
                            ...p,
                            agents: {
                              ...p.agents,
                              codex: { ...p.agents.codex, model: e.target.value || undefined },
                            },
                          }));
                        }}
                        className="w-full h-8 px-2.5 rounded-lg bg-canvas border border-line font-mono text-[12px] text-ink"
                      />
                    </label>
                    <label className="block space-y-1">
                      <span className="text-[11px] text-ink-muted">思考强度（reasoning effort）</span>
                      <select
                        value={draft.agents.codex.effort ?? ''}
                        onChange={(e) => {
                          setStatus(null);
                          setDraft((p) => ({
                            ...p,
                            agents: {
                              ...p.agents,
                              codex: { ...p.agents.codex, effort: e.target.value || undefined },
                            },
                          }));
                        }}
                        className="w-full h-8 px-2 rounded-lg bg-canvas border border-line font-mono text-[12px] text-ink"
                      >
                        <option value="">默认</option>
                        <option value="low">low（低）</option>
                        <option value="medium">medium（中）</option>
                        <option value="high">high（高）</option>
                        <option value="xhigh">xhigh（超高）</option>
                      </select>
                    </label>
                    <label className="block space-y-1">
                      <span className="text-[11px] text-ink-muted">沙盒范围</span>
                      <select
                        value={draft.agents.codex.workerSandbox}
                        onChange={(e) => {
                          setStatus(null);
                          setDraft((p) => ({
                            ...p,
                            agents: {
                              ...p.agents,
                              codex: { ...p.agents.codex, workerSandbox: e.target.value },
                            },
                          }));
                        }}
                        className="w-full h-8 px-2 rounded-lg bg-canvas border border-line font-mono text-[12px] text-ink"
                      >
                        <option value="workspace-write">workspace-write</option>
                        <option value="read-only">read-only</option>
                        <option value="danger-full-access">danger-full-access</option>
                      </select>
                    </label>
                  </div>

                  {/* Gemini */}
                  <div className="p-4 space-y-3">
                    <div className="flex items-center gap-2 text-[13px] font-semibold text-ink">
                      <AgentDot agent="gemini" size="sm" />
                      Gemini (Antigravity)
                    </div>
                    <label className="block space-y-1">
                      <span className="text-[11px] text-ink-muted">模型覆盖（可选）</span>
                      <input
                        type="text"
                        placeholder="默认最新"
                        value={draft.agents.gemini.model ?? ''}
                        onChange={(e) => {
                          setStatus(null);
                          setDraft((p) => ({
                            ...p,
                            agents: {
                              ...p.agents,
                              gemini: { ...p.agents.gemini, model: e.target.value || undefined },
                            },
                          }));
                        }}
                        className="w-full h-8 px-2.5 rounded-lg bg-canvas border border-line font-mono text-[12px] text-ink"
                      />
                    </label>
                    <label className="block space-y-1">
                      <span className="text-[11px] text-ink-muted">思考强度（effort）</span>
                      <select
                        value={draft.agents.gemini.effort ?? ''}
                        onChange={(e) => {
                          setStatus(null);
                          setDraft((p) => ({
                            ...p,
                            agents: {
                              ...p.agents,
                              gemini: { ...p.agents.gemini, effort: e.target.value || undefined },
                            },
                          }));
                        }}
                        className="w-full h-8 px-2 rounded-lg bg-canvas border border-line font-mono text-[12px] text-ink"
                      >
                        <option value="">默认</option>
                        <option value="none">none（关）</option>
                        <option value="low">low（低）</option>
                        <option value="medium">medium（中）</option>
                        <option value="high">high（高）</option>
                        <option value="xhigh">xhigh（超高）</option>
                        <option value="max">max（最大）</option>
                      </select>
                    </label>
                    <label className="block space-y-1">
                      <span className="text-[11px] text-ink-muted">CLI 可执行名</span>
                      <input
                        type="text"
                        value={draft.agents.gemini.bin}
                        onChange={(e) => {
                          setStatus(null);
                          setDraft((p) => ({
                            ...p,
                            agents: {
                              ...p.agents,
                              gemini: { ...p.agents.gemini, bin: e.target.value },
                            },
                          }));
                        }}
                        className="w-full h-8 px-2.5 rounded-lg bg-canvas border border-line font-mono text-[12px] text-ink"
                      />
                    </label>
                  </div>
                </div>
              </section>
            </VisualSettings>
          )}
        </div>
      </div>

      {/* Bottom save bar */}
      <div className="shrink-0 border-t border-line bg-canvas px-6 py-3 flex items-center justify-between gap-3">
        <div className="text-[12px] min-w-0 truncate">
          {status ? (
            <span className={`inline-flex items-center gap-1.5 ${status.kind === 'ok' ? 'text-ok' : 'text-err'}`}>
              {status.kind === 'ok' ? <Check className="w-3.5 h-3.5 shrink-0" /> : null}
              <span className="truncate">{status.text}</span>
            </span>
          ) : (
            <span className="text-ink-muted">
              {scope === 'global' ? '全局默认值，作用于所有项目。' : '仅覆盖当前项目的 .agent-hub.json。'}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <Button variant="ghost" size="sm" onClick={handleReset} disabled={saving}>
            <RotateCcw className="w-3.5 h-3.5" />
            还原
          </Button>
          <Button variant="primary" size="sm" onClick={() => void handleSave()} disabled={saving}>
            <Save className="w-3.5 h-3.5" />
            {saving ? '保存中…' : '保存配置'}
          </Button>
        </div>
      </div>
    </div>
  );
}
