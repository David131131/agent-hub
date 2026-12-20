import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AlertCircle, ArrowUp, CheckCircle2, Loader2, Sparkles } from 'lucide-react';
import { AGENT_META, formatUsd } from '../shared/routing';
import type { AgentId, AgentModelCatalog, AgentSnapshot, ChatMessage, HubConfig, Plan } from '../shared/types';
import { ConversationBar, type ConversationControls } from './ConversationBar';
import {previewCommand} from '../shared/previews';
import { MediaControls, AssetCard, type MediaDraft } from './MediaControls';
import { MODES, validateSelection, type MediaRequest } from '../../../src/core/mediaTypes';
import { isElectronRuntime } from '../services';
import { ViewResults } from './ResultsGallery';
import { DeliveryReport } from './DeliveryReport';
import { MeetingCard } from './MeetingCard';
import { ModelPickerBar } from './ModelPickerBar';
import type { LiveTaskRecord } from '../shared/types';
import type { RoutingSignals } from '../shared/routing';
import { PlanCard } from './PlanCard';
import { Button } from './ui/Button';
import { AgentDot } from './ui/Icons';
import { RichText } from './ui/RichText';

interface ChatViewProps {
  input: string;
  setInput: (value: string) => void;
  messages: ChatMessage[];
  config: HubConfig;
  catalogs: AgentModelCatalog[];
  statuses: AgentSnapshot[];
  leadReady: boolean;
  setupRequired?:boolean;
  leadError?: string;
  isThinking: boolean;
  isRunning: boolean;
  meetingEnabled: boolean;
  onToggleMeeting: () => void;
  onUpdateAgent: (agent: AgentId, patch: { model?: string; effort?: string }) => Promise<void>;
  dir: string;
  draft: MediaDraft;
  setMedia: (draft: MediaDraft) => void;
  onPreview?:(assetId?:string)=>void;
  onSend: (text: string, media?: MediaRequest) => Promise<void>;
  signals?: RoutingSignals;
  liveTasks: LiveTaskRecord[];
  onAdaptive?: (messageId: string, enabled: boolean) => void;
  onAssign: (messageId: string, taskId: string, agent?: AgentId) => void;
  onExecutePlan: (msgId: string, plan: Plan) => void;
  onRevisePlan: (msgId: string, feedback: string) => void;
  onCancelPlan: (msgId: string) => void;
  conversation: ConversationControls;
  target?: { messageId: string };
  onLocated: () => void;
  onOpenBoard: () => void;
  onOpenAccounts: () => void;
}

const STARTERS = [
  '帮我做个人作品集首页，带 API 和双语简介',
  '补充项目 README、目录说明与基础测试',
  '介绍一下你和 Codex、Gemini 如何分工',
];

export function ChatView({
  input,
  setInput,
  messages,
  config,
  catalogs,
  statuses,
  leadReady,
  setupRequired,
  leadError,
  isThinking,
  isRunning,
  meetingEnabled,
  onToggleMeeting,
  onUpdateAgent,
  dir,
  draft,
  setMedia,
  onSend,
  onPreview,
  signals,
  liveTasks,
  onAdaptive,
  onAssign,
  onExecutePlan,
  onRevisePlan,
  onCancelPlan,
  conversation,
  target,
  onLocated,
  onOpenBoard,
  onOpenAccounts,
}: ChatViewProps) {
  const busy = isThinking || isRunning || !leadReady;
  const bottomRef = useRef<HTMLDivElement>(null);

  const [shown, setShown] = useState(120);
  const [highlight, setHighlight] = useState('');
  const matched = target ? messages.findIndex((m) => m.id === target.messageId) : -1;
  const start = Math.max(0, messages.length - shown);
  const offset = matched < 0 ? start : Math.min(matched, start);
  const visible = messages.slice(offset);
  const hitRef = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const beforeHeight = useRef(0);
  // A search jump wins over following the latest reply on mount.
  useLayoutEffect(() => {
    if (!target) bottomRef.current?.scrollIntoView({ behavior: 'instant' });
  }, [messages.length, isThinking]);

  useLayoutEffect(() => {
    if (!target) return;
    if (matched >= 0) {
      if (matched < start) setShown(messages.length - matched);
      hitRef.current?.scrollIntoView({ block: 'center' });
      setHighlight(target.messageId);
    }
    onLocated();
  }, [target]);
  useEffect(() => {
    if (!highlight) return;
    const timer = window.setTimeout(() => setHighlight(''), 2400);
    return () => window.clearTimeout(timer);
  }, [highlight]);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && beforeHeight.current) {
      el.scrollTop += el.scrollHeight - beforeHeight.current;
      beforeHeight.current = 0;
    }
  }, [shown]);

  const [token, setToken] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const enabled = isElectronRuntime();
  const { mode, files } = draft;
  const agent = config.enabledAgents.includes(draft.agent) ? draft.agent : config.lead;
  const localPreview=!!onPreview && mode==='chat' && !files.length && previewCommand(input);
  const disabled = sending || (!localPreview && (isThinking || isRunning || (mode === 'chat' && !leadReady)));
  const submitted = messages.at(-1)?.mediaMode;
  const update = (next: MediaDraft) => {
    setError('');
    setMedia(next);
  };
  const add = (added: File[]) => {
    if (!enabled || sending) return;
    try {
      const next = [...files, ...added];
      validateSelection(next, mode);
      update({ ...draft, files: next });
    } catch (err) {
      setError((err as Error).message);
    }
  };
  const reuse = (f: File) => {
    if (sending) return;
    try {
      const next = [...files, f];
      validateSelection(next, mode);
      update({ ...draft, files: next });
    } catch (err) {
      setError((err as Error).message);
    }
  };
  const submit = async () => {
    const trimmed = input.trim();
    if ((!trimmed && !files.length) || disabled) return;
    if(localPreview){setInput('');setError('');onPreview?.();return;}
    if (mode === 'chat' && !files.length) return onSend(trimmed);
    setSending(true);
    setError('');
    try {
      validateSelection(files, mode);
      if (!trimmed && mode !== 'chat') throw new Error('请描述想创作的内容。');
      const uploads = await Promise.all(
        files.map(async (f) => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) })),
      );
      setToken('');
      await onSend(trimmed || '请分析这些附件并总结要点。', {
        mode,
        agent,
        files: uploads,
        apiKey: token || undefined,
      });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSending(false);
    }
  };

  return (
    <div
      className="flex flex-col h-full min-h-0"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) e.preventDefault();
      }}
      onDrop={(e) => {
        if (e.dataTransfer.files.length) {
          e.preventDefault();
          add(Array.from(e.dataTransfer.files));
        }
      }}
    >
      <ConversationBar {...conversation} />
      {/* Scrollable conversation */}
      <div ref={scroller} className="flex-1 overflow-y-auto px-6 py-6 [overflow-anchor:none]">
        <div className="max-w-[780px] mx-auto space-y-6">
          {offset > 0 && (
            <div className="text-center">
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  beforeHeight.current = scroller.current?.scrollHeight ?? 0;
                  setShown((n) => n + 120);
                }}
              >
                显示更早的消息（还有 {offset} 条）
              </Button>
            </div>
          )}
          {!leadReady && mode === 'chat' ? (
            <div
              className="rounded-xl px-4 py-3 flex items-start gap-3 text-[13px]"
              style={{ color: 'var(--status-warn)', backgroundColor: 'var(--status-warn-soft)' }}
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <div className="flex-1">
                <div className="font-medium mb-0.5">{setupRequired?'完成连接后即可开始对话':<>Lead（{AGENT_META[config.lead].name}）暂未就绪</>}</div>
                <p className="m-0 opacity-90">{setupRequired?'选择一个 Agent，完成安装、登录与测试。':leadError ?? '请在项目团队切换负责人，或先安装并登录。'}</p>
              </div>
              <Button variant="secondary" size="sm" onClick={onOpenAccounts}>
                打开连接向导
              </Button>
            </div>
          ) : null}

          {messages.length === 0 ? (
            <div className="pt-14 pb-8 text-center animate-fade-up">
              <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-hover border border-line text-[11px] font-medium text-ink-secondary mb-5">
                {config.enabledAgents.map(id=><span key={id} className="flex items-center gap-1">
                  <AgentDot agent={id} size="xs"/>{AGENT_META[id].shortName}
                  {id===config.lead?' 负责':''}{config.review && id===config.reviewer?' 总结':''}
                </span>)}
              </div>
              <h2 className="text-[24px] font-semibold tracking-[-0.025em] text-ink mb-2">直接说你想做什么</h2>
              <p className="text-[14px] text-ink-muted max-w-[460px] mx-auto leading-relaxed mb-8">
                {AGENT_META[config.lead].shortName} 会先读项目说明，按依赖拆分任务。
                <br />
                确认后按依赖执行，交付前检查项目改动。
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-left max-w-[700px] mx-auto">
                {STARTERS.map((prompt) => (
                  <button
                    key={prompt}
                    disabled={disabled}
                    onClick={() => (mode !== 'chat' || files.length ? setInput(prompt) : void onSend(prompt))}
                    className="surface-card rounded-xl p-3.5 text-left text-[12.5px] leading-relaxed text-ink-secondary hover:text-ink hover:bg-hover transition-colors cursor-pointer"
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            visible.map((msg) => {
              if (msg.role === 'user') {
                return (
                  <div key={msg.id} className="flex justify-end animate-fade-up">
                    <div className="max-w-[78%] rounded-2xl rounded-br-md bg-accent text-accent-ink px-4 py-2.5 text-[13.5px] leading-relaxed whitespace-pre-wrap">
                      {msg.mediaMode && msg.mediaMode !== 'chat' && (
                        <div className="text-[11px] opacity-75 mb-1">{MODES[msg.mediaMode]?.label}</div>
                      )}
                      {msg.content}
                      {msg.files?.map((f) => (
                        <AssetCard key={f.id} dir={dir} cid={conversation.id} asset={f} again={reuse} />
                      ))}
                    </div>
                  </div>
                );
              }

              if (msg.artifact)
                return <AssetCard key={msg.id} dir={dir} cid={conversation.id} asset={msg.artifact} again={reuse} enlarge={onPreview} />;
              if (msg.delivery) return <DeliveryReport key={msg.id} delivery={msg.delivery} runId={msg.runId} />;
              if (msg.role === 'system') {
                return (
                  <div key={msg.id} className="flex justify-center animate-fade-up">
                    <div
                      className={`text-[12px] px-3 py-1.5 rounded-full ${
                        msg.isError ? 'text-err bg-err-soft' : 'text-ink-muted bg-hover'
                      }`}
                    >
                      {msg.content}
                    </div>
                  </div>
                );
              }

              if (msg.role === 'meeting') {
                return (
                  <div key={msg.id}>
                    <MeetingCard meeting={msg.meeting} live={msg.meetingLive} />
                  </div>
                );
              }

              if (msg.role === 'review') {
                const delivery=msg.runId?messages.find(m=>m.runId===msg.runId&&m.delivery)?.delivery:undefined;
                const who = msg.reviewer ?? 'gemini';
                return (
                  <div
                    key={msg.id}
                    className="surface-card rounded-2xl p-4 animate-fade-up border-l-2"
                    style={{ borderLeftColor: `var(--agent-${who})` }}
                  >
                    <div className="flex items-center gap-2 mb-2.5">
                      <CheckCircle2 className="w-4 h-4 text-ok" />
                      <span className="text-[12px] font-semibold text-ink">
                        {AGENT_META[who].shortName} 工作总结（做了什么 / 还没做什么）
                      </span>
                      <ViewResults runId={msg.runId} delivery={delivery}/>
                      {msg.runId ? (
                        <span className="font-mono text-[10px] text-ink-muted bg-hover px-1.5 py-0.5 rounded">
                          {msg.runId}
                        </span>
                      ) : null}
                      <button
                        onClick={onOpenBoard}
                        className="ml-auto text-[11px] text-ink-muted hover:text-ink cursor-pointer"
                      >
                        打开看板 →
                      </button>
                    </div>
                    <RichText text={msg.content} />
                  </div>
                );
              }

              const leadAgent = msg.agent ?? 'claude';
              return (
                <div key={msg.id} className="animate-fade-up">
                  <div className="flex items-center gap-2 mb-2">
                    <AgentDot agent={leadAgent} size="sm" />
                    <span className="text-[12px] font-semibold text-ink">
                      {AGENT_META[leadAgent].shortName}
                    </span>
                    <span className="text-[11px] text-ink-muted">
                      {msg.handoff ? `接手 Lead（原 ${AGENT_META[msg.handoff.fromAgent].shortName}）` : 'Lead'}
                    </span>
                    {msg.costUsd !== undefined ? (
                      <span className="ml-auto font-mono text-[10px] text-ink-muted tabular-nums">
                        {formatUsd(msg.costUsd)}
                      </span>
                    ) : null}
                  </div>
                  <div className="pl-4">
                    <RichText text={msg.content} />
                    {onPreview && /预览|截图|界面效果/.test(msg.content)&&<Button size="sm" className="mt-2" onClick={()=>onPreview()}>在 Agent Hub 预览</Button>}

                    {msg.planErrors?.length ? (
                      <div
                        className="mt-3 rounded-xl px-3.5 py-2.5 text-[12px] flex items-start gap-2"
                        style={{ color: 'var(--status-err)', backgroundColor: 'var(--status-err-soft)' }}
                      >
                        <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                        <span>计划校验未通过：{msg.planErrors.join('；')}</span>
                      </div>
                    ) : null}

                    {msg.plan ? (
                      <PlanCard
                        busy={busy}
                        plan={msg.plan}
                        decision={msg.planDecision ?? 'pending'}
                        config={config}
                        statuses={statuses}
                        signals={signals}
                        adaptive={msg.adaptive ?? config.adaptivePlanning.enabled}
                        onAdaptive={onAdaptive ? enabled => onAdaptive(msg.id, enabled) : undefined}
                        overrides={msg.overrides}
                        assignments={msg.planDecision === 'running'
                          ? Object.fromEntries(liveTasks.map(t => [t.task.id, {agent: t.agent, reason: t.reason}]))
                          : msg.assignments}
                        onAssign={(taskId, agent) => onAssign(msg.id, taskId, agent)}
                        onExecute={() => onExecutePlan(msg.id, msg.plan!)}
                        onRevise={(fb) => onRevisePlan(msg.id, fb)}
                        onCancel={() => onCancelPlan(msg.id)}
                        onOpenBoard={onOpenBoard}
                      />
                    ) : null}
                  </div>
                </div>
              );
            }).map((element, i) => {
              const id = visible[i].id;
              return (
                <div key={id} ref={target?.messageId === id ? hitRef : undefined}
                  className={highlight === id ? 'rounded-xl ring-2 ring-gemini/40 ring-offset-4 ring-offset-canvas' : undefined}>
                  {element}
                </div>
              );
            })
          )}

          {isThinking && !messages.some((m) => m.meetingLive) ? (
            <div className="flex items-center gap-2 text-[13px] text-ink-muted animate-fade-up">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              <span>
                {submitted && submitted !== 'chat'
                  ? `正在创作 · ${MODES[submitted].label}…`
                  : submitted
                    ? '正在分析附件…'
                    : 'Lead 正在思考并查看项目…'}
              </span>
            </div>
          ) : null}

          <div ref={bottomRef} />
        </div>
      </div>

      {/* Bottom composer */}
      <div className="shrink-0 border-t border-line bg-canvas px-6 py-4">
        <div className="max-w-[780px] mx-auto">
          <div className="surface-card rounded-2xl p-2 flex flex-col gap-1.5 focus-within:ring-1 focus-within:ring-line-strong transition-shadow">
            {enabled && (
              <MediaControls
                enabledAgents={config.enabledAgents}
                draft={{ ...draft, agent }}
                setDraft={update}
                disabled={sending}
                add={add}
                token={token}
                setToken={setToken}
                error={error}
              />
            )}
            <textarea
              onPaste={(e) => {
                if (enabled && e.clipboardData.files.length) {
                  e.preventDefault();
                  add(Array.from(e.clipboardData.files));
                }
              }}
              rows={2}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  submit();
                }
              }}
              placeholder={
                isRunning
                  ? '任务执行中，可先写草稿，结束后发送…'
                  : mode === 'chat'
                    ? '描述你的目标，或向 Lead 提问（Enter 发送，Shift+Enter 换行）'
                    : `描述你想创作的内容 · ${MODES[mode].label}`
              }
              className="w-full resize-none bg-transparent px-2.5 pt-1.5 text-[13.5px] leading-relaxed text-ink placeholder:text-ink-muted focus:outline-none"
            />
            <div className="flex items-center justify-between px-1.5 pb-0.5">
              <div className="flex items-center gap-1.5 text-[11px] text-ink-muted">
                <Sparkles className="w-3 h-3" />
                {localPreview?<span>本地预览 · 不发送给模型</span>:isRunning ? (
                  <button className="cursor-pointer hover:text-ink" onClick={onOpenBoard}>
                    正在执行 · 查看看板
                  </button>
                ) : (
                  <span>
                    {mode === 'chat' ? 'Lead 只读分析 · 执行前必须经你确认' : '独立创作 · 结果保存在本次对话'}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  onClick={submit}
                  disabled={(!input.trim() && !files.length) || disabled}
                  aria-label={mode === 'chat' ? '发送' : '生成'}
                  className="w-8 h-8 rounded-xl bg-accent text-accent-ink flex items-center justify-center hover:opacity-90 disabled:opacity-35 transition-opacity cursor-pointer disabled:cursor-not-allowed"
                >
                  <ArrowUp className="w-4 h-4" />
                </button>
              </div>
            </div>
          </div>
          <ModelPickerBar
            config={config}
            catalogs={catalogs}
            meetingEnabled={meetingEnabled}
            onToggleMeeting={onToggleMeeting}
            disabled={isRunning || isThinking}
            onUpdateAgent={onUpdateAgent}
          />
        </div>
      </div>
    </div>
  );
}
