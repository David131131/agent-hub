import { tr } from '../i18n/index.js';
import { createPortal } from 'react-dom';
import { useContext } from 'react';
import { modelLabel } from './workbench/MemberModel';
import { useWorkbench, PageContext } from './workbench';
import { Panel } from './deliverables/Panel';
import { useUsage } from './UsageControls';
import { useEffect, useRef, useState } from 'react';
import { Check, ChevronUp, Users } from 'lucide-react';
import { DSH_MODELS, EFFORT_LABELS, modelSettings, providerId } from '../shared/types';
import { agentMeta } from '../shared/routing';
import type { AgentId, AgentModelCatalog, HubConfig } from '../shared/types';
import { AgentDot } from './ui/Icons';

const EFFORT_SHORT: Record<string, string> = EFFORT_LABELS;

function shortModelLabel(agent: AgentId, model?: string): string {
  if (!model) return tr("默认");
  if (providerId(agent)==='dsh') {
    const option=DSH_MODELS.find(item=>item.id===model);
    if (option) return option.label.replace('DeepSeek ', '');
  }
  if (agentMeta(agent).modelEffortSuffix) {
    return model
      .replace(/^gemini-4-/, '')
      .replace(/^gemini-/, '')
      .replace(/-(none|low|medium|high|xhigh|max)$/i, '')
      .replace(/^./, (c) => c.toUpperCase());
  }
  return model.length > 14 ? model.slice(0, 13) + '…' : model;
}

function modelEffort(agent: AgentId, model?: string, explicitEffort?: string): string | undefined {
  if (explicitEffort) return explicitEffort;
  if (agentMeta(agent).modelEffortSuffix && model) {
    const m = /-(none|low|medium|high|xhigh|max)$/i.exec(model);
    if (m) return m[1]!.toLowerCase();
  }
  return undefined;
}

interface ModelPickerBarProps {
  disabled?: boolean;
  config: HubConfig;
  catalogs: AgentModelCatalog[];
  meetingEnabled: boolean;
  onToggleMeeting: () => void;
  onUpdateAgent: (agent: AgentId, patch: { model?: string; effort?: string }) => Promise<void>;
}

export function ModelPickerBar({
  disabled,
  config,
  catalogs,
  meetingEnabled,
  onToggleMeeting,
  onUpdateAgent,
}: ModelPickerBarProps) {
  const usage = useUsage();
  const shell=useWorkbench();
  const page=useContext(PageContext);
  const [settings,show]=useState(false);
  useEffect(()=>{show(false);setOpenAgent(null);},[page,shell?.dir]);
  const preset = usage && (usage.settings.mode === 'economy' || usage.settings.mode === 'quality');
  if (preset) meetingEnabled = usage.settings.mode === 'quality';
  const [alignRight, setAlignRight] = useState(false);
  const [openAgent, setOpenAgent] = useState<AgentId | null>(null);
  const [selectedMember, setSelectedMember] = useState<AgentId | null>(null);
  const [customModel, setCustomModel] = useState('');
  const [busy, setBusy] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onOutside = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpenAgent(null);
      }
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenAgent(null);
    };
    document.addEventListener('mousedown', onOutside);
    window.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      window.removeEventListener('keydown', onEsc);
    };
  }, []);

  const catalogById = new Map(catalogs.map((c) => [c.id, c]));

  const { enabledAgents, lead, reviewer, review } = config;
  const priority = new Set([
    lead,
    ...(review ? [reviewer] : []),
    ...(selectedMember && enabledAgents.includes(selectedMember) ? [selectedMember] : []),
    ...enabledAgents,
  ]);
  const visible = enabledAgents.length > 4 ? [...priority].slice(0, 3) : enabledAgents;
  const others = enabledAgents.filter((id) => !visible.includes(id));

  const applyPatch = async (agent: AgentId, patch: { model?: string; effort?: string }) => {
    setBusy(true);
    try {
      await onUpdateAgent(agent, patch);
    } finally {
      setBusy(false);
    }
  };

  const openMenu = (id: AgentId, anchor: HTMLElement) => {
    setAlignRight(anchor.getBoundingClientRect().left + 292 > window.innerWidth);
    if (openAgent === id) {
      setOpenAgent(null);
      return;
    }
    setCustomModel(modelSettings(config.agents, id).model ?? '');
    setOpenAgent(id);
  };

  const content=(
    <div ref={wrapRef} className={shell?'relative space-y-3':'relative flex flex-wrap items-center justify-between gap-2 pt-2'}>
      <div className={shell?'grid gap-1.5':'flex flex-wrap items-center gap-1.5'}>
        {visible.map((id) => {
          const agentCfg = modelSettings(config.agents, id);
          const effortVal = modelEffort(id, agentCfg.model, agentCfg.effort);
          const isOpen = openAgent === id;
          const catalog = catalogById.get(providerId(id));

          return (
            <div key={id} className="relative min-w-0">
              <button
                disabled={disabled}
                onClick={(e) => openMenu(id, e.currentTarget)}
                className={`inline-flex items-center gap-1 h-7 px-2 rounded-lg border text-[11.5px] transition-colors cursor-pointer ${
                  isOpen
                    ? 'bg-surface border-line-strong text-ink shadow-xs'
                    : 'bg-hover border-transparent text-ink-secondary hover:text-ink hover:bg-active'
                }`}
                title={tr("选择 {0} 的模型与思考强度", agentMeta(id).name)}
              >
                <AgentDot agent={id} size="xs" />
                <span className="max-w-[88px] truncate font-medium text-ink">{agentMeta(id).shortName}</span>
                <span className="max-w-[72px] truncate text-ink-muted font-mono text-[10.5px]">
                  {shortModelLabel(id, agentCfg.model)}
                </span>
                {effortVal ? (
                  <>
                    <span className="text-line-strong">·</span>
                    <span className="text-ink-secondary text-[10.5px]">{EFFORT_SHORT[effortVal] ?? effortVal}</span>
                  </>
                ) : null}
                <ChevronUp className={`w-3 h-3 text-ink-muted transition-transform ${isOpen ? 'rotate-180' : ''}`} />
              </button>

              {isOpen ? (
                <div
                  className={`${shell ? 'relative mt-1' : 'absolute bottom-9 ' + (alignRight ? 'right-0' : 'left-0')} z-30 w-[280px] max-h-[65vh] overflow-y-auto elevated-panel rounded-2xl border border-line p-3 space-y-3 animate-fade-up`}
                >
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 text-[12.5px] font-semibold text-ink">
                      <AgentDot agent={id} size="sm" />
                      {agentMeta(id).name}
                    </div>
                    <span className="text-[10.5px] font-mono text-ink-muted">{agentMeta(id).cli}</span>
                  </div>

                  {/* Model picker */}
                  <div className="space-y-1">
                    <div className="text-[10.5px] font-medium text-ink-muted">{tr("模型")}</div>
                    <div className="max-h-[208px] overflow-y-auto space-y-0.5 pr-0.5">
                      <button
                        disabled={busy}
                        onClick={() => {
                          setCustomModel('');
                          void applyPatch(id, { model: undefined, effort: agentCfg.effort });
                        }}
                        className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-[12px] text-left cursor-pointer transition-colors ${
                          !agentCfg.model
                            ? 'bg-active text-ink font-medium'
                            : 'text-ink-secondary hover:bg-hover hover:text-ink'
                        }`}
                      >
                        <span>{tr("默认（跟随")}{agentMeta(id).connection ? tr("连接设置") : tr("CLI 最新")}）</span>
                        {!agentCfg.model ? <Check className="w-3.5 h-3.5 text-ink shrink-0" /> : null}
                      </button>

                      {(catalog?.models ?? []).map((m) => {
                        const selected = agentCfg.model === m.id;
                        return (
                          <button
                            key={m.id}
                            disabled={busy}
                            onClick={() => {
                              setCustomModel(m.id);
                              const nextEffort =
                                agentMeta(id).modelEffortSuffix && /-(none|low|medium|high|xhigh|max)$/i.test(m.id)
                                  ? undefined
                                  : agentCfg.effort;
                              void applyPatch(id, { model: m.id, effort: nextEffort });
                            }}
                            className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-[12px] text-left cursor-pointer transition-colors ${
                              selected
                                ? 'bg-active text-ink font-medium'
                                : 'text-ink-secondary hover:bg-hover hover:text-ink'
                            }`}
                          >
                            <span className="truncate">{m.label}</span>
                            {selected ? <Check className="w-3.5 h-3.5 text-ink shrink-0" /> : null}
                          </button>
                        );
                      })}
                    </div>

                    {catalog?.allowCustomModel !== false && agentMeta(id).connection !== 'local' && <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        const val = customModel.trim();
                        void applyPatch(id, { model: val || undefined, effort: agentCfg.effort });
                      }}
                      className="flex items-center gap-1.5 pt-1"
                    >
                      <input
                        type="text"
                        value={customModel}
                        onChange={(e) => setCustomModel(e.target.value)}
                        placeholder={tr("或输入自定义模型 ID")}
                        className="flex-1 h-7 px-2 rounded-md bg-canvas border border-line font-mono text-[11px] text-ink placeholder:text-ink-muted focus:outline-none focus:border-line-strong"
                      />
                      <button
                        type="submit"
                        disabled={busy}
                        className="h-7 px-2 rounded-md bg-hover hover:bg-active text-[11px] font-medium text-ink cursor-pointer"
                      >
                        {tr("应用")}
                      </button>
                    </form>}
                  </div>

                  {agentMeta(id).efforts.length > 0 && (
                  <div className="space-y-1.5 pt-2 border-t border-line">
                    <div className="text-[10.5px] font-medium text-ink-muted">{tr("思考强度（推理等级）")}</div>
                    <div className="flex flex-wrap gap-1">
                      <button
                        disabled={busy}
                        onClick={() => void applyPatch(id, { model: agentCfg.model, effort: undefined })}
                        className={`px-2 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                          !effortVal ? 'bg-accent text-accent-ink' : 'bg-hover text-ink-secondary hover:text-ink'
                        }`}
                      >
                        {tr("默认")}
                      </button>
                      {(catalog?.efforts ?? []).map((ef) => {
                        const active = effortVal === ef.id;
                        return (
                          <button
                            key={ef.id}
                            disabled={busy}
                            onClick={() => {
                              if (
                                agentMeta(id).modelEffortSuffix &&
                                agentCfg.model &&
                                /-(none|low|medium|high|xhigh|max)$/i.test(agentCfg.model)
                              ) {
                                const swapped = agentCfg.model.replace(
                                  /-(none|low|medium|high|xhigh|max)$/i,
                                  `-${ef.id}`,
                                );
                                const exists = (catalog?.models ?? []).some((m) => m.id === swapped);
                                if (exists) {
                                  setCustomModel(swapped);
                                  void applyPatch(id, { model: swapped, effort: undefined });
                                  return;
                                }
                              }
                              void applyPatch(id, { model: agentCfg.model, effort: ef.id });
                            }}
                            className={`px-2 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                              active ? 'bg-accent text-accent-ink' : 'bg-hover text-ink-secondary hover:text-ink'
                            }`}
                          >
                            {ef.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>)}
                </div>
              ) : null}
            </div>
          );
        })}
        {others.length > 0 && (
          <label className="relative inline-flex items-center h-7 px-2 text-xs bg-hover rounded-lg text-ink-secondary focus-within:ring-1 ring-line-strong">
            {tr("另 ")}{others.length}{tr(" 位")}
            <select
              aria-label={tr("其他成员的模型")}
              className="absolute inset-0 w-full cursor-pointer opacity-0"
              disabled={disabled || busy}
              value=""
              onChange={(event) => {
                const id = event.target.value as AgentId;
                setSelectedMember(id);
                openMenu(id, event.currentTarget);
              }}
            >
              <option value="" disabled>
                {tr("选择成员")}
              </option>
              {others.map((id) => (
                <option value={id} key={id}>
                  {agentMeta(id).name} · {modelSettings(config.agents, id).model || tr("默认")}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      {/* Kickoff meeting toggle */}
      <button
        aria-pressed={meetingEnabled}
        onClick={preset ? ()=>{ show(false);usage.show(); } : onToggleMeeting}
        title={
          preset
            ? tr("由项目工作模式控制，点击打开用量中心")
            : meetingEnabled
              ? tr("已开启全员评审：需求明确后，Lead 会先召集已启用成员并行讨论分工与实现，再汇总生成计划卡片。")
              : tr("已关闭全员评审：Lead 独自出计划（更快、更省额度）。")
        }
        className={`inline-flex items-center gap-1 h-7 px-2 rounded-lg border text-[11.5px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
          meetingEnabled
            ? 'bg-activity-soft text-activity border-transparent'
            : 'bg-transparent border-transparent text-ink-muted hover:text-ink hover:bg-hover'
        }`}
      >
        <Users className="w-3.5 h-3.5" />
        {tr("全员评审")}
      </button>
      {shell && <p className="text-xs text-ink-secondary">{tr("全员评审会邀请已启用成员参与讨论，可能增加调用。成员和模型设置只针对当前项目。")}</p>}
    </div>
  );
  if (!shell) return content;
  const leadModel=modelLabel(config,lead);
  if (!shell.picker || (page && page!=='lead')) return null;
  return createPortal(<>
    <button type="button" onClick={()=>show(true)} aria-label={tr("主线成员设置")} aria-expanded={settings}
      title={[tr("设置负责人和项目成员模型"),agentMeta(lead).name,leadModel].filter(Boolean).join(' · ')}
      className="rounded-full bg-hover px-2.5 py-1.5 inline-flex gap-1.5 items-center text-xs cursor-pointer">
      <AgentDot agent={lead}/><span className="max-w-[12vw] truncate font-medium">{agentMeta(lead).shortName}</span>
      <span className="text-ink-secondary">{meetingEnabled?tr("全员评审"):tr("讨论与规划")}</span>
      <ChevronUp size={12} className={settings?'':'rotate-180'}/>
    </button>
    {settings && <Panel title={tr("主线成员设置")} close={()=>{show(false);setOpenAgent(null);}}>
      <p className="text-ink-secondary text-xs">{tr("负责人为 ")}{agentMeta(lead).name}{tr("。执行计划前仍需确认。")}</p>
      {content}
    </Panel>}
  </>,shell.picker);
}
