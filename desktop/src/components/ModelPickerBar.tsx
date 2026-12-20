import { useEffect, useRef, useState } from 'react';
import { Check, ChevronUp, Users } from 'lucide-react';
import { AGENT_META } from '../shared/routing';
import type { AgentId, AgentModelCatalog, HubConfig } from '../shared/types';
import { AgentDot } from './ui/Icons';

const EFFORT_SHORT: Record<string, string> = {
  none: '关',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '超高',
  max: '最大',
};

function shortModelLabel(agent: AgentId, model?: string): string {
  if (!model) return '默认';
  if (agent === 'gemini') {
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
  if (agent === 'gemini' && model) {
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
  const [openAgent, setOpenAgent] = useState<AgentId | null>(null);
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

  const applyPatch = async (agent: AgentId, patch: { model?: string; effort?: string }) => {
    setBusy(true);
    try {
      await onUpdateAgent(agent, patch);
    } finally {
      setBusy(false);
    }
  };

  const openMenu = (id: AgentId) => {
    if (openAgent === id) {
      setOpenAgent(null);
      return;
    }
    setCustomModel(config.agents[id].model ?? '');
    setOpenAgent(id);
  };

  return (
    <div ref={wrapRef} className="relative flex flex-wrap items-center justify-between gap-2 pt-2">
      {/* Three compact per-agent model & reasoning effort pills */}
      <div className="flex flex-wrap items-center gap-1.5">
        {config.enabledAgents.map((id) => {
          const agentCfg = config.agents[id];
          const effortVal = modelEffort(id, agentCfg.model, agentCfg.effort);
          const isOpen = openAgent === id;
          const catalog = catalogById.get(id);

          return (
            <div key={id} className="relative">
              <button
                disabled={disabled}
                onClick={() => openMenu(id)}
                className={`inline-flex items-center gap-1 h-7 px-2 rounded-lg border text-[11.5px] transition-colors cursor-pointer ${
                  isOpen
                    ? 'bg-surface border-line-strong text-ink shadow-xs'
                    : 'bg-hover border-transparent text-ink-secondary hover:text-ink hover:bg-active'
                }`}
                title={`选择 ${AGENT_META[id].name} 的模型与思考强度`}
              >
                <AgentDot agent={id} size="xs" />
                <span className="font-medium text-ink">{AGENT_META[id].shortName}</span>
                <span className="max-w-[72px] truncate text-ink-muted font-mono text-[10.5px]">
                  {shortModelLabel(id, agentCfg.model)}
                </span>
                {effortVal ? (
                  <>
                    <span className="text-line-strong">·</span>
                    <span className="text-ink-secondary text-[10.5px]">
                      {EFFORT_SHORT[effortVal] ?? effortVal}
                    </span>
                  </>
                ) : null}
                <ChevronUp
                  className={`w-3 h-3 text-ink-muted transition-transform ${isOpen ? 'rotate-180' : ''}`}
                />
              </button>

              {isOpen ? (
                <div className="absolute bottom-9 left-0 z-30 w-[280px] elevated-panel rounded-2xl border border-line p-3 space-y-3 animate-fade-up">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 text-[12.5px] font-semibold text-ink">
                      <AgentDot agent={id} size="sm" />
                      {AGENT_META[id].name}
                    </div>
                    <span className="text-[10.5px] font-mono text-ink-muted">{AGENT_META[id].cli}</span>
                  </div>

                  {/* Model picker */}
                  <div className="space-y-1">
                    <div className="text-[10.5px] font-medium text-ink-muted">模型</div>
                    <div className="max-h-[208px] overflow-y-auto space-y-0.5 pr-0.5">
                      <button
                        disabled={busy}
                        onClick={() => {
                          setCustomModel('');
                          void applyPatch(id, { model: undefined, effort: agentCfg.effort });
                        }}
                        className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-[12px] text-left cursor-pointer transition-colors ${
                          !agentCfg.model ? 'bg-active text-ink font-medium' : 'text-ink-secondary hover:bg-hover hover:text-ink'
                        }`}
                      >
                        <span>默认（跟随 CLI 最新）</span>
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
                                id === 'gemini' && /-(none|low|medium|high|xhigh|max)$/i.test(m.id)
                                  ? undefined
                                  : agentCfg.effort;
                              void applyPatch(id, { model: m.id, effort: nextEffort });
                            }}
                            className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-[12px] text-left cursor-pointer transition-colors ${
                              selected ? 'bg-active text-ink font-medium' : 'text-ink-secondary hover:bg-hover hover:text-ink'
                            }`}
                          >
                            <span className="truncate">{m.label}</span>
                            {selected ? <Check className="w-3.5 h-3.5 text-ink shrink-0" /> : null}
                          </button>
                        );
                      })}
                    </div>

                    <form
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
                        placeholder="或输入自定义模型 ID"
                        className="flex-1 h-7 px-2 rounded-md bg-canvas border border-line font-mono text-[11px] text-ink placeholder:text-ink-muted focus:outline-none focus:border-line-strong"
                      />
                      <button
                        type="submit"
                        disabled={busy}
                        className="h-7 px-2 rounded-md bg-hover hover:bg-active text-[11px] font-medium text-ink cursor-pointer"
                      >
                        应用
                      </button>
                    </form>
                  </div>

                  {/* Reasoning effort picker */}
                  <div className="space-y-1.5 pt-2 border-t border-line">
                    <div className="text-[10.5px] font-medium text-ink-muted">思考强度（推理等级）</div>
                    <div className="flex flex-wrap gap-1">
                      <button
                        disabled={busy}
                        onClick={() => void applyPatch(id, { model: agentCfg.model, effort: undefined })}
                        className={`px-2 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                          !effortVal
                            ? 'bg-accent text-accent-ink'
                            : 'bg-hover text-ink-secondary hover:text-ink'
                        }`}
                      >
                        默认
                      </button>
                      {(catalog?.efforts ?? []).map((ef) => {
                        const active = effortVal === ef.id;
                        return (
                          <button
                            key={ef.id}
                            disabled={busy}
                            onClick={() => {
                              if (id === 'gemini' && agentCfg.model && /-(none|low|medium|high|xhigh|max)$/i.test(agentCfg.model)) {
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
                              active
                                ? 'bg-accent text-accent-ink'
                                : 'bg-hover text-ink-secondary hover:text-ink'
                            }`}
                          >
                            {ef.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              ) : null}
            </div>
          );
        })}
      </div>

      {/* Kickoff meeting toggle */}
      <button
        aria-pressed={meetingEnabled} onClick={onToggleMeeting}
        title={
          meetingEnabled
            ? '已开启全员评审：需求明确后，Lead 会先召集已启用成员并行讨论分工与实现，再汇总生成计划卡片。'
            : '已关闭全员评审：Lead 独自出计划（更快、更省额度）。'
        }
        className={`inline-flex items-center gap-1 h-7 px-2 rounded-lg border text-[11.5px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
          meetingEnabled
            ? 'bg-activity-soft text-activity border-transparent'
            : 'bg-transparent border-transparent text-ink-muted hover:text-ink hover:bg-hover'
        }`}
      >
        <Users className="w-3.5 h-3.5" />
        全员评审
      </button>
    </div>
  );
}
