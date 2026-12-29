import { ImageHandoffCard } from './handoff914';
import { imageDraftSource, restoreImageDraft } from './handoff914/imageDraft';
import { isImageFailure } from '../../../src/core/nativeMedia/messages';
import { ActivityClock } from './workSessions/ProgressLine';
import { DraftAttachments } from './DraftAttachments';
import { tr } from '../i18n/index.js';
import { pairedReviews } from './inspection/chatResults';
import { DirectAction } from './DirectAction';
import { PageContext, useWorkbench } from './workbench';
import { pageSize, transcriptPage } from '../shared/desktop';
import { progressQuery } from '../../../src/core/leadIntent';
import { CoordinationContext, LeadPlan } from './LeadPlan';
import { useMemo, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { BookmarkPlus, AlertCircle, ArrowUp, ClipboardList, Loader2, UsersRound, X } from 'lucide-react';
import { RouteCard, PlanningRecovery, LeadModePicker } from './leadRouting';
import { RequestUsage } from './strategy/RequestUsage';
import { useUsage } from './UsageControls';
import { applyUsageSettings, DEFAULT_USAGE } from '../../../src/core/usage';
import { canWork, DEFAULT_LEAD, DEFAULT_REVIEWER, providerId, supportsRole } from '../shared/types';
import { agentMeta, availableAgentSet, formatUsd } from '../shared/routing';
import type { AgentId, AgentModelCatalog, AgentSnapshot, ChatMessage, HubConfig, IsolationMode, Plan } from '../shared/types';
import { AssistanceHistory } from './assistance/AssistanceHistory';
import { historyEntry } from './assistance/displayState';
import { ConversationBar, type ConversationControls } from './ConversationBar';
import {previewCommand} from '../shared/previews';
import { ReferencePicker } from './references';
import { chatRecipients } from '../../../src/core/references/capabilities';
import { imageIntent } from '../../../src/core/imageIntent';
import { MediaControls, AssetCard, readAssetFile, type MediaDraft } from './MediaControls';
import { MODES, inputKind, selectableAgent, validateSelection, type MediaRequest } from '../../../src/core/mediaTypes';
import { isElectronRuntime } from '../services';
import { DeliveryReport } from './DeliveryReport';
import { MeetingCard } from './MeetingCard';
import { ModelPickerBar } from './ModelPickerBar';
import type { LiveTaskRecord } from '../shared/types';
import type { RoutingSignals } from '../shared/routing';
import { PlanCard } from './PlanCard';
import { Button } from './ui/Button';
import { AgentDot } from './ui/Icons';
import { WorkReply } from './briefs/Brief';
import { RichText } from './ui/RichText';
import { AgentSprite } from './pixel/AgentSprite';
import { PixelWelcomeRow } from './pixel/PixelStage';
import { FirstTask, type StarterActions } from './gettingStarted/FirstTask';
import { shouldShowMascot, useMascotMode } from './pixel/registry';

interface ChatViewProps {
  draftProjectKey?: string;
  openingInput?: import('./openingInput').OpeningInput;
  starter?: StarterActions;
  activeCreator?: { member: AgentId; phase: string };
  onRemember?: (text: string) => void;
  assistance?: React.ReactNode;
  input: string;
  setInput: (value: string) => void;
  messages: ChatMessage[];
  config: HubConfig;
  catalogs: AgentModelCatalog[];
  statuses: AgentSnapshot[];
  leadReady: boolean;
  checkingTeam?: boolean;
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
  progress?: React.ReactNode;
  onInspect?: (runId: string, tab: 'changes' | 'checks' | 'preview', head?: string) => void;
  onDirect?: (text: string) => Promise<void>;
  onSend: (text: string, media?: MediaRequest) => Promise<void>;
  signals?: RoutingSignals;
  planIsolation?: IsolationMode;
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
  onOpenTeam?: () => void;
  showTeamHint?: boolean;
  onDismissTeamHint?: () => void;
  onHighlightTeam?: (active: boolean) => void;
}

const WRITE_EXAMPLES = [
  '生成一个个人作品集首页，展示作品和联系方式',
  '补充项目 README，写清安装与启动步骤',
  '为核心功能补上基础测试',
];

const READ_EXAMPLES = [
  '帮我拟一份个人网站的内容大纲',
  '比较两种实现方案的优缺点',
  '列出开工前需要确认的问题',
];

function MemoryBookmark({ msg, save }: { msg: ChatMessage; save?: (text: string) => void }) {
  if (!save || !['user', 'lead', 'review'].includes(msg.role) || !msg.content.trim() ||
      msg.assistance || msg.delivery || msg.isError || msg.artifact) return null;
  return (
    <button
      aria-label={tr("保存到项目记忆")}
      title={tr("保存到项目记忆")}
      type="button"
      onClick={() => save(msg.content)}
      className={'size-6 flex items-center justify-center rounded-md text-ink-muted hover:bg-hover hover:text-ink cursor-pointer opacity-0 group-hover/message:opacity-100 focus-visible:opacity-100 ' +
        (msg.role === 'user' ? 'mr-1 mt-2 shrink-0' : 'absolute -left-6 top-1')}
    >
      <BookmarkPlus size={15} />
    </button>
  );
}

// Only translate app-owned diagnoses. Leave CLI/user text as given.
function planningError(message:string) {
  if (isImageFailure(message)) return tr(message);
  const match=/^Lead（(gemini(?:@[\p{L}\p{N}_-]+)?)）出错：Gemini 未能生成有效计划。(.+)$/u.exec(message);
  if(!match)return message;
  const reason=tr(match[2]);
  return reason===match[2]?message:tr("负责人 {0} 未能生成有效计划。{1}", match[1],reason);
}

export function ChatView({
  draftProjectKey,
  openingInput,
  starter,
  activeCreator,
  onRemember,
  assistance,
  input,
  setInput,
  messages,
  config,
  catalogs,
  statuses,
  leadReady,
  checkingTeam,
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
  onInspect,
  progress,
  onDirect,
  onPreview,
  signals,
  planIsolation,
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
  onOpenTeam,
  showTeamHint,
  onDismissTeamHint,
  onHighlightTeam,
}: ChatViewProps) {
  const usage = useUsage();
  const desk = useWorkbench();
  const memberPage = useContext(PageContext);
  const disabledProviders = new Set(statuses.filter(s => s.disabled).map(s => providerId(s.id)));
  const ready = availableAgentSet(statuses.filter(s => !disabledProviders.has(providerId(s.id))));
  if (usage) config = applyUsageSettings(config, usage.settings, ready);
  else if (config.workMode === 'local-only') {
    // A restored plan can render before the usage provider is available.
    config = applyUsageSettings(config, { ...DEFAULT_USAGE, mode: 'local-only' }, ready);
  }
  // Apply the saved usage mode before checking the account. A project can have
  // a paused default cloud lead and still use its enabled local lead.
  const leadDisabled = disabledProviders.has(providerId(config.lead));
  if (leadDisabled) {
    leadReady = false;
    leadError = tr("负责人账号已关闭。请在「项目团队」选择已连接的负责人，或在「模型与连接」中重新启用账号。");
  }
  const localOnly = config.workMode === 'local-only';
  if (localOnly && !config.enabledAgents.some(id=>ready.has(id))) {
    leadReady = false;
    leadError = tr("当前为仅本地模式。请在账号页连接本地模型、在团队启用，或到用量中心切换模式。");
  }
  const workers = config.enabledAgents.filter(id => canWork(config, id));
  const canExecute = workers.some(id => ready.has(id) &&
    (!config.smartRouting.enabled || (signals?.remaining?.[providerId(id)] ?? signals?.remaining?.[id]) !== 0));
  const composer = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    openingInput?.enter(draftProjectKey, conversation.id, composer.current);
  }, [openingInput, draftProjectKey, conversation.id]);
  const mascotMode = useMascotMode();
  const latest = messages.at(-1);
  const submittedAt = isThinking && latest?.role === 'user' && latest.demandId ? Date.parse(latest.timestamp) : NaN;
  const busy = isThinking || isRunning || !leadReady;
  const pendingPlan = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  const [page, setPage] = useState<number>();
  const [highlight, setHighlight] = useState('');
  const matched = target ? messages.findIndex((m) => m.id === target.messageId) : -1;
  const {start:offset,end,remaining} = transcriptPage(messages.length,page,matched);
  const [foundReview, revealReview] = useState<string>();
  const located = target?.messageId ?? foundReview;
  const pairs = useMemo(() => pairedReviews(messages,offset,end,located), [messages,offset,end,located]);
  const visible = messages.slice(offset,end).filter((_,i)=>!i || !pairs.has(messages[offset+i-1].id));
  const hitRef = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const followDelivery = useRef(true);
  useLayoutEffect(() => {
    const node = scroller.current;
    if (!node || !node.firstElementChild || target || page !== undefined || highlight) return;
    const observer = new ResizeObserver(() => {
      if (followDelivery.current && node.clientHeight && !pendingPlan.current && node.querySelector('[data-inline-result]'))
        node.scrollTop = node.scrollHeight;
    });
    observer.observe(node.firstElementChild);
    return () => observer.disconnect();
  },[page, target, highlight]);
  const paging = useRef<'up'|'down' | undefined>(undefined);
  // A search jump wins over following the latest reply on mount.
  useLayoutEffect(() => {
    if (target || page !== undefined) return;
    (pendingPlan.current ?? bottomRef.current)?.scrollIntoView({ behavior: 'instant', block: 'start' });
  }, [messages.length, isThinking]);

  useLayoutEffect(() => {
    if (!target) return;
    revealReview(target.messageId);
    if (matched >= 0) {
      setPage(remaining ? offset : undefined);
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
    if (!el || !paging.current) return;
    el.scrollTop = paging.current === 'up' ? el.scrollHeight : 0;
    paging.current = undefined;
  }, [offset, page]);

  const [token, setToken] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const enabled = isElectronRuntime();
  if (localOnly && draft.mode !== 'chat') draft = {...draft, mode:'chat'};
  const { mode, files } = draft;
  const agent = config.enabledAgents.includes(draft.agent) ? draft.agent : config.lead;
  const leadHost=useContext(CoordinationContext);
  const [progressRequest,requestProgress]=useState<{id:string; nonce:number}>();
  const progressTarget=leadHost && mode==='chat' && !files.length &&
    progressQuery(input)
    ? [...messages].reverse().find(m=>m.coordinationId)?.id : undefined;
  const firstTask = !messages.length && mode === 'chat' && !assistance ? starter : undefined;
  const localPreview=!!onPreview && mode==='chat' && !files.length && previewCommand(input);
  const disabled = sending || !!usage?.saving || (!progressTarget && !localPreview && (isThinking || isRunning || (mode === 'chat' && !leadReady)));
  const [choosing,setChoosing]=useState(false);
  useEffect(()=>setChoosing(false),[dir,conversation.id]);
  const canChoose=!!leadHost && !!usage?.report && !localOnly && config.workMode!=='local-first' &&
    config.workMode!=='quality' && mode==='chat' && !files.length && !meetingEnabled;
  const modeLabels={smart:tr("智能"),economy:tr("节省"),deep:tr("深度"),manual:tr("手动")};
  const originals=useMemo(()=>{
    const paired=new Map<string,string>();
    let user:ChatMessage|undefined;
    for(const m of messages){
      if(m.role==='user') user=m;
      if(user && m.demandId && m.demandId===user.demandId && !user.files?.length && !user.mediaMode && !user.direct &&
        (m.leadRoute||m.planningUsage))paired.set(m.id,user.content);
    }
    return paired;
  },[messages]);
  const restore=(message:ChatMessage)=>{
    const original=originals.get(message.id);
    if(!original || busy || mode!=='chat' || files.length)throw Error();
    if(input && input!==original){setError(tr("当前草稿非空，请先保留或清空。"));throw Error();}
    setInput(original);
    setChoosing(canChoose);
    composer.current?.focus();
  };
  const submitted = messages.at(-1)?.mediaMode;
  const showDirect = !progressTarget && !localOnly && onDirect && supportsRole(config.lead, 'worker') && !localPreview && mode === 'chat' && !files.length;
  const update = (next: MediaDraft) => {
    setError('');
    setMedia(next);
  };
  const inflight = useRef(false);
  const imageSource = enabled && !localOnly && !isRunning && !isThinking && !token
    ? imageDraftSource(messages, config.enabledAgents) : undefined;
  const restorable = imageSource && !disabledProviders.has(providerId(imageSource.member)) ? imageSource : undefined;
  const draftVersion = useRef<symbol | undefined>(undefined);
  const members = config.enabledAgents.join();
  // Reading a selected file is asynchronous. Invalidate the selection even
  // if the user switches away and comes back before that read completes.
  const version = useMemo(() => Symbol(),
    [dir, conversation.id, draftProjectKey, input, files, mode, agent, config.lead, members, draft.shareReferences, localOnly, token, restorable?.id]);
  useLayoutEffect(() => {
    draftVersion.current = version;
    return () => { draftVersion.current = undefined; };
  }, [version]);
  const add = (added: File[]) => {
    if (!enabled || sending || inflight.current || version !== draftVersion.current) return;
    try {
      const next = [...files, ...added];
      validateSelection(next, mode);
      update({ ...draft, files: next });
    } catch (err) {
      setError((err as Error).message);
    }
  };
  const reuse = (f: File) => add([f]);
  const restoreCreation = async () => {
    if (!restorable || sending || inflight.current || mode!=='chat' || input || files.length) return;
    const current = () => draftVersion.current===version;
    inflight.current = true;
    setSending(true);
    try {
      const next = await restoreImageDraft(restorable, f=>readAssetFile(dir,conversation.id,f), current);
      if (!next || !current()) return;
      update(next);
      setInput(restorable.text);
      composer.current?.focus();
    } catch {
      if (current()) setError(tr("参考素材已变化或无法读取，请重新选择。"));
    } finally {
      inflight.current = false;
      setSending(false);
    }
  };
  const submit = async () => {
    const trimmed = input.trim();
    if ((!trimmed && !files.length) || disabled || inflight.current) return;
    setPage(undefined);
    if(progressTarget && leadHost){setInput('');setError('');requestProgress(prev=>({id:progressTarget,nonce:(prev?.nonce??0)+1}));leadHost.locate(progressTarget);return;}
    if(localPreview){setInput('');setError('');onPreview?.();return;}
    if (mode === 'chat' && !files.length) return onSend(trimmed);
    inflight.current = true;
    const submittedVersion = version;
    setSending(true);
    setError('');
    try {
      validateSelection(files, mode);
      if (files.some(file=>inputKind(file.name)==='image') &&
        (mode==='chat' ? !agentMeta(config.lead).supportsImages : selectableAgent(mode) && !agentMeta(agent).supportsImages))
        throw new Error(tr("当前成员不支持图片，请切换到支持图片的成员，或移除图片。"));
      if (!trimmed && mode !== 'chat') throw new Error(tr("请描述想创作的内容。"));
      const uploads = await Promise.all(
        files.map(async (f) => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) })),
      );
      if (submittedVersion !== draftVersion.current) return;
      setToken('');
      await onSend(trimmed || tr("请分析这些附件并总结要点。"), {
        mode,
        agent,
        files: uploads,
        ...(mode === 'chat' && files.length > 0 && { expectedRecipients: chatRecipients(config.lead, config.enabledAgents, files) }),
        ...(mode === 'chat' && !localOnly && draft.shareReferences !== false && { shareReferences: true }),
        apiKey: token || undefined,
      });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      inflight.current = false;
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
          if (!assistance) add(Array.from(e.dataTransfer.files));
        }
      }}
    >
      <ConversationBar {...conversation} />
      {desk && <ModelPickerBar
            config={config}
            catalogs={catalogs}
            meetingEnabled={meetingEnabled}
            onToggleMeeting={onToggleMeeting}
            disabled={isRunning || isThinking || !!assistance}
            onUpdateAgent={onUpdateAgent}
          />}
      {/* Scrollable conversation */}
      <div ref={scroller} onScroll={e=>{
        const node=e.currentTarget;
        if (node.clientHeight) followDelivery.current=node.scrollHeight-node.scrollTop-node.clientHeight<40;
      }} className="flex-1 min-h-0 overflow-y-auto px-6 py-6 [overflow-anchor:none]">
        <div className="max-w-[780px] mx-auto space-y-6">
          {offset > 0 && (
            <div className="text-center">
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  paging.current='up';
                  setPage(Math.max(0,offset-pageSize));
                }}
              >
                {tr("显示更早的消息（还有 ")}{offset}{tr(" 条）")}
              </Button>
            </div>
          )}
          {firstTask ? null : !leadReady && mode === 'chat' && checkingTeam && !setupRequired && !leadDisabled ? (
            <p role="status" className="flex items-center gap-2 py-2 text-[13px] text-ink-secondary">
              <Loader2 size={14} className="motion-safe:animate-spin" />
              {tr("团队已保存，正在核对 ")}{agentMeta(config.lead).shortName}{tr(" 的连接…")}
            </p>
          ) : !leadReady && mode === 'chat' ? (
            <div
              className="rounded-xl px-4 py-3 flex flex-wrap items-start gap-3 text-[13px]"
              style={{ color: 'var(--status-warn)', backgroundColor: 'var(--status-warn-soft)' }}
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <div className="flex-1 min-w-48">
                <div className="font-medium mb-0.5">{setupRequired?tr("完成连接后即可开始对话"):<>Lead（{agentMeta(config.lead).name}{tr("）暂未就绪")}</>}</div>
                <p className="m-0 opacity-90">{setupRequired?tr("选择一个 Agent，完成安装、登录与测试。"):leadError ?? tr("请在项目团队切换负责人，或先安装并登录。")}</p>
              </div>
              <div className="flex flex-wrap gap-2">
                {!setupRequired && !localOnly && onOpenTeam && (
                  <Button type="button" variant="primary" size="sm" onClick={onOpenTeam}>
                    {tr("更换负责人")}
                  </Button>
                )}
                <Button variant="secondary" size="sm" onClick={onOpenAccounts}>
                  {tr("打开连接向导")}
                </Button>
              </div>
            </div>
          ) : null}

          {messages.length === 0 ? (
            <div className="pt-6 pb-4 text-center animate-fade-up">
              {mascotMode === 'always' && (!memberPage || !desk?.config) ? (
                <PixelWelcomeRow
                  agents={config.enabledAgents.filter(
                    (id) => config.enabledAgents.length <= 4 || id === config.lead || (config.review && id === config.reviewer),
                  )}
                />
              ) : null}
              {!desk && (() => {
                const visibleSummary = config.enabledAgents.filter(
                  (id) => config.enabledAgents.length <= 4 || id === config.lead || (config.review && id === config.reviewer),
                );
                const pillContent = (
                  <>
                    {visibleSummary.map((id) => (
                      <span key={id} className="flex items-center gap-1">
                        <AgentDot agent={id} size="xs" />
                        {agentMeta(id).shortName}
                        {id === config.lead ? tr(" 负责") : ''}
                        {config.review && id === config.reviewer ? tr(" 总结") : ''}
                      </span>
                    ))}
                    {config.enabledAgents.length > 4 && <span>{tr("共 ")}{config.enabledAgents.length}{tr(" 位成员")}</span>}
                  </>
                );
                const pillClass = `inline-flex flex-wrap max-w-full justify-center items-center gap-2 px-3 py-1 rounded-2xl bg-hover border border-line text-[11px] font-medium text-ink-secondary ${
                  showTeamHint && !setupRequired && !isRunning && !isThinking && onOpenTeam ? 'mb-2.5' : 'mb-5'
                }`;
                return onOpenTeam ? (
                  <button
                    type="button"
                    onClick={onOpenTeam}
                    onMouseEnter={() => onHighlightTeam?.(true)}
                    onMouseLeave={() => onHighlightTeam?.(false)}
                    onFocus={() => onHighlightTeam?.(true)}
                    onBlur={() => onHighlightTeam?.(false)}
                    title={tr("点击调整项目团队、Lead 与交付总结")}
                    className={`${pillClass} hover:bg-active hover:border-line-strong hover:text-ink transition-colors cursor-pointer`}
                  >
                    {pillContent}
                  </button>
                ) : (
                  <div className={pillClass}>{pillContent}</div>
                );
              })()}
              {!firstTask && showTeamHint && !setupRequired && !isRunning && !isThinking && onOpenTeam ? (
                <div
                  role="note"
                  className="mb-5 flex justify-center"
                >
                  <div className="inline-flex flex-wrap items-center justify-center gap-x-2 gap-y-1 max-w-[640px] px-3 py-1.5 rounded-xl bg-surface border border-line text-[11.5px] text-ink-secondary">
                    <UsersRound className="w-3.5 h-3.5 text-ink-muted shrink-0" />
                    <span>
                      {desk ? tr("负责人 · {0}", agentMeta(config.lead).shortName) : config.review
                        ? tr("执行前可在右上角的「团队」调整成员、Lead（{0}）和总结（{1}）", agentMeta(config.lead).shortName, agentMeta(config.reviewer).shortName)
                        : tr("执行前可在右上角的「团队」调整成员、Lead（{0}）或开启交付总结", agentMeta(config.lead).shortName)}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        onHighlightTeam?.(false);
                        onOpenTeam();
                      }}
                      onMouseEnter={() => onHighlightTeam?.(true)}
                      onMouseLeave={() => onHighlightTeam?.(false)}
                      onFocus={() => onHighlightTeam?.(true)}
                      onBlur={() => onHighlightTeam?.(false)}
                      className="font-medium text-ink underline-offset-2 hover:underline cursor-pointer whitespace-nowrap"
                    >
                      {tr("去设置")}
                    </button>
                    <button
                      type="button"
                      aria-label={tr("关闭团队提醒")}
                      title={tr("本项目中不再提醒")}
                      onClick={() => {
                        onHighlightTeam?.(false);
                        onDismissTeamHint?.();
                      }}
                      className="p-0.5 rounded-md text-ink-muted hover:text-ink hover:bg-hover transition-colors cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ) : null}
              {firstTask ? <FirstTask starter={localOnly ? {...firstTask,suggested:undefined} : firstTask}
                write={canExecute || !!setupRequired}
                connect={setupRequired ? onOpenAccounts : undefined}
                team={(!leadReady || !ready.has(config.lead)) && !setupRequired ? onOpenTeam : undefined}
                disabled={!!(isThinking || isRunning || sending || checkingTeam)}
                fill={prompt => {
                  if (!input.endsWith(prompt)) setInput(input.trim() ? input + '\n' + prompt : prompt);
                  composer.current?.focus();
                }}/> : <>
              <h2 className="text-[24px] font-semibold tracking-[-0.025em] text-ink mb-2">{tr("描述任务或提出问题")}</h2>
              <p className="text-[14px] text-ink-muted max-w-[460px] mx-auto leading-relaxed mb-5">
                {leadDisabled && !setupRequired && !localOnly
                  ? tr("选好负责人并保存团队后，再发送消息。")
                  : canExecute
                    ? <>{agentMeta(config.lead).shortName}{tr(" 将先制定计划，待你确认后执行。")}</>
                    : workers.length
                      ? tr("暂时没有可用的执行成员，可以先讨论方案或检查团队连接与额度。")
                      : tr("当前团队只读，可以分析资料、拟大纲和总结。")}
              </p>

              {mode === 'chat' && !assistance && (
                <div role="group" aria-label={tr("消息示例")} className="max-w-[700px] mx-auto">
                  <p className="mb-2 text-[11.5px] text-ink-muted">{tr("选择示例可填入草稿，编辑后发送")}</p>
                  <div className="grid grid-cols-[repeat(auto-fit,minmax(140px,1fr))] gap-2 text-left">
                    {(canExecute ? WRITE_EXAMPLES : READ_EXAMPLES).map(p => tr(p)).map((prompt) => (
                      <button
                        key={prompt}
                        type="button"
                        disabled={disabled}
                        onClick={() => {
                          if (!input.endsWith(prompt)) setInput(input.trim() ? input.trimEnd() + '\n' + prompt : prompt);
                          composer.current?.focus();
                        }}
                        className="surface-card rounded-xl p-3 text-left text-[12.5px] leading-relaxed text-ink-secondary hover:text-ink hover:bg-hover transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        {prompt}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              </>}
            </div>
          ) : (
            visible.map((msg) => {
              if (msg.role === 'user') {
                return (
                  <div key={msg.id} className="flex justify-end animate-fade-up">
                    <MemoryBookmark msg={msg} save={onRemember} />
                    <div className="max-w-[78%] rounded-2xl rounded-br-md bg-accent text-accent-ink px-4 py-2.5 text-[13.5px] leading-relaxed whitespace-pre-wrap">
                      {msg.direct && <div className="text-[11px] opacity-75 mb-1">{tr("直接执行 · 原目录")}</div>}
                      {msg.mediaMode && msg.mediaMode !== 'chat' && (
                        <div className="text-[11px] opacity-75 mb-1">{tr(MODES[msg.mediaMode]?.label ?? '')}</div>
                      )}
                      {msg.content}
                      {msg.files?.map((f) => (
                        <AssetCard key={f.id} dir={dir} cid={conversation.id} asset={f} again={reuse} />
                      ))}
                    </div>
                  </div>
                );
              }

              if (msg.artifact && !msg.plan && !msg.imageJob)
                return <div key={msg.id}>
                  <AssetCard dir={dir} cid={conversation.id} asset={msg.artifact} again={reuse} enlarge={onPreview} />
                  {msg.planningUsage && <RequestUsage usage={msg.planningUsage} directImage/>}
                </div>;
              if (msg.delivery) return <DeliveryReport inline key={msg.id} delivery={msg.delivery} runId={msg.runId}
                summary={pairs.get(msg.id)}
                onInspect={msg.runId && onInspect ? tab=>onInspect(msg.runId!,tab,msg.delivery?.comparison?.head) : undefined} />;
              const history = historyEntry(msg);
              if (history) return <AssistanceHistory key={msg.id} entry={history}/>;
              if (msg.role === 'system') {
                return (
                  <div key={msg.id} className="flex flex-col items-center animate-fade-up">
                    <div
                      className={`text-[12px] px-3 py-1.5 rounded-full ${
                        msg.isError ? 'text-err bg-err-soft' : 'text-ink-muted bg-hover'
                      }`}
                    >
                      {msg.isError ? planningError(msg.content) : msg.content}
                    </div>
                    {msg.planningUsage && isImageFailure(msg.content) && <div className="w-full min-w-0 max-w-lg">
                      <RequestUsage usage={msg.planningUsage} directImage/>
                    </div>}
                    {restorable?.id===msg.id && mode==='chat' && !files.length && !input &&
                      <button type="button" disabled={sending} onClick={restoreCreation}
                        className="mt-2 text-xs text-activity hover:underline disabled:opacity-50"
                        title={tr("仅恢复创作描述和参考图，不发送。")}>{tr("恢复生图草稿")}</button>}
                    {msg.isError && originals.has(msg.id) && <PlanningRecovery key={msg.id} usage={msg.planningUsage}
                      disabled={busy || !!files.length || mode!=='chat'} onRestore={()=>restore(msg)}/>}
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
                const who = msg.reviewer ?? DEFAULT_REVIEWER;
                return (
                  <div
                    key={msg.id}
                    className="surface-card rounded-2xl p-4 animate-fade-up border-l-2"
                    style={{ borderLeftColor: `var(--agent-${agentMeta(who).color})` }}
                  >
                    <div className="flex flex-wrap items-center gap-2 mb-2.5">
                      {mascotMode === 'always' ? (
                        <AgentSprite agent={who} state="done" size={28} />
                      ) : (
                        <ClipboardList className="w-4 h-4 text-ink-secondary" />
                      )}
                      <span className="text-[12px] font-semibold text-ink">
                        {agentMeta(who).shortName}{tr(" 工作总结")}
                      </span>
                      {msg.runId ? (
                        <span className="font-mono text-[10px] text-ink-muted bg-hover px-1.5 py-0.5 rounded">
                          {msg.runId}
                        </span>
                      ) : null}
                      <button
                        onClick={onOpenBoard}
                        className="ml-auto text-[11px] text-ink-muted hover:text-ink cursor-pointer"
                      >
                        {tr("打开看板 →")}
                      </button>
                    </div>
                    <WorkReply text={msg.content} alwaysShow={msg.id === located || msg.isError || !!msg.assistance} />
                  </div>
                );
              }

              const local=msg.leadRoute?.level==='local';
              const leadAgent = msg.agent ?? DEFAULT_LEAD;
              return (
                <div key={msg.id} className="animate-fade-up">
                  {!local && <div className="flex items-center gap-2 mb-2">
                    {mascotMode === 'always' ? (
                      <AgentSprite agent={leadAgent} state={msg.plan ? 'done' : 'idle'} size={28} />
                    ) : (
                      <AgentDot agent={leadAgent} size="sm" />
                    )}
                    <span className="text-[12px] font-semibold text-ink">
                      {agentMeta(leadAgent).shortName}
                    </span>
                    <span className="text-[11px] text-ink-muted">
                      {msg.handoff ? tr("接手 Lead（原 {0}）", agentMeta(msg.handoff.fromAgent).shortName) : 'Lead'}
                    </span>
                    {msg.costUsd !== undefined && !desk ? (
                      <span className="ml-auto text-[10px] text-ink-muted tabular-nums" title={tr("由 CLI 提供，实际费用以服务商账单为准")}>
                        {tr("费用估算 ")}{formatUsd(msg.costUsd)}
                      </span>
                    ) : null}
                    {msg.leadRoute?.level==='light' && <span className="text-[11px] text-ink-muted">{tr("轻量规划")}</span>}
                  </div>}
                  <div className={local?'':'pl-4'}>
                    {(!local||!msg.plan||!leadHost||(!msg.coordinationId && msg.planDecision!=='pending')) && <RichText text={msg.content} />}
                    {msg.imageJob && <ImageHandoffCard key={msg.id} message={msg} busy={busy}
                      onRecover={msg.pendingImage && window.agentHub?.recoverImagePlan ? async file => {
                        const apply=window.agentHub!.recoverImagePlan!;
                        const bytes=new Uint8Array(await file.arrayBuffer());
                        await apply(dir,conversation.id,msg.id,{name:file.name,bytes});
                      } : undefined} />}
                    {msg.artifact && <AssetCard dir={dir} cid={conversation.id} asset={msg.artifact} again={reuse} enlarge={onPreview} />}
                    {!!msg.references?.length && msg.plan && <div className="text-xs text-ink-muted mt-2 break-words">
                      {tr('分工素材')} · {msg.references.map(f=>f.name).join(' · ')}
                    </div>}
                    {!!msg.planErrors?.length && originals.has(msg.id) && <PlanningRecovery key={msg.id}
                      disabled={busy || !!files.length || mode!=='chat'} usage={msg.planningUsage} onRestore={()=>restore(msg)}/>}
                    {msg.planDecision==='pending' && !!usage?.settings.tokenAlert && msg.planningUsage &&
                      msg.planningUsage.tokens>=usage.settings.tokenAlert &&
                      <p role="status" className="text-xs text-warn">{msg.planningUsage.rows.some(r=>r.stage==="media") ? tr("规划和媒体用量已达到 Token 提醒值。执行用量另计。") : tr("本次规划已达到项目的 Token 提醒值。执行用量另计。")}</p>}
                    {msg.planningUsage && !msg.planErrors?.length && !msg.coordinationId &&
                      <RequestUsage usage={msg.planningUsage}/>}
                    {desk && msg.costUsd !== undefined && <details className="mt-2 text-[11px] text-ink-muted">
                      <summary className="cursor-pointer">{tr("用量详情")}</summary>{tr("费用估算 ")}{formatUsd(msg.costUsd)}{tr(" · 实际费用以服务商账单为准")}
                    </details>}
                    {onPreview && /预览|截图|界面效果/.test(msg.content)&&<Button size="sm" className="mt-2" onClick={()=>onPreview()}>{tr("在 Agent Hub 预览")}</Button>}

                    {msg.planErrors?.length ? (
                      <div
                        className="mt-3 rounded-xl px-3.5 py-2.5 text-[12px] flex items-start gap-2"
                        style={{ color: 'var(--status-err)', backgroundColor: 'var(--status-err-soft)' }}
                      >
                        <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                        <span>{tr("计划校验未通过：")}{msg.planErrors.join('；')}</span>
                      </div>
                    ) : null}

                    {msg.plan ? (
                      <div ref={msg === messages.at(-1) && (!msg.planDecision || msg.planDecision === 'pending') ? pendingPlan : undefined}>
                        <LeadPlan message={msg} refreshRequest={progressRequest?.id===msg.id?progressRequest.nonce:undefined}>{open=>{
                          const card=<PlanCard
                          onCoordinate={open}
                          busy={busy}
                          plan={msg.plan!}
                          decision={msg.planDecision ?? 'pending'}
                          config={config}
                          statuses={statuses}
                          signals={signals}
                          planIsolation={planIsolation}
                          fullAccess={!!onDirect}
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
                        />;
                          if(!open||!local||!msg.leadRoute)return card;
                          return <>
                            <RouteCard route={{...msg.leadRoute,request:msg.plan!.tasks[0]?.instructions??''}}
                              onOpen={open} disabled={busy}
                              onRestore={originals.has(msg.id)?()=>restore(msg):undefined}/>
                            <details className="mt-1 text-xs text-ink-secondary">
                              <summary className="cursor-pointer py-1">{tr("原计划选项")}</summary>
                              {card}
                            </details>
                          </>;
                        }}</LeadPlan>
                      </div>
                    ) : null}
                  </div>
                </div>
              );
            }).map((element, i) => {
              const msg = visible[i];
              const id = msg.id;
              return (
                <div key={id} ref={target?.messageId === id ? hitRef : undefined}
                  className={'relative group/message ' + (highlight === id ? 'rounded-xl ring-2 ring-gemini/40 ring-offset-4 ring-offset-canvas' : '')}>
                  {element}
                  {msg.role !== 'user' && <MemoryBookmark msg={pairs.get(msg.id) ?? msg} save={onRemember} />}
                </div>
              );
            })
          )}

          {remaining > 0 && <div className="flex gap-2 justify-center">
            <Button size="sm" variant="ghost" onClick={()=>{
              paging.current='down';
              setPage(remaining<=pageSize ? undefined : end);
            }}>{tr("显示后续消息（还有 ")}{remaining}{tr(" 条）")}</Button>
            <Button size="sm" onClick={()=>{paging.current='up';setPage(undefined);}}>{tr("回到最新")}</Button>
          </div>}
          {!remaining && !assistance && isThinking && !messages.some((m) => m.meetingLive) ? (
            <div className="flex items-center gap-2.5 text-[13px] text-ink-muted animate-fade-up">
              {shouldShowMascot(mascotMode, true) ? (
                <AgentSprite agent={activeCreator?.member ?? config.lead} state="thinking" size={38} shadow bubble="…" />
              ) : (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              )}
              <span>
                {activeCreator ? agentMeta(activeCreator.member).name + " · " + activeCreator.phase : messages.at(-1)?.direct ? tr("负责人正在直接操作本机…") : submitted && submitted !== 'chat'
                  ? tr("正在创作 · {0}…", tr(MODES[submitted].label))
                  : submitted
                    ? tr("正在分析附件…")
                    : tr("Lead 正在思考并查看项目…")}
                {Number.isFinite(submittedAt) && submittedAt > 0 && submittedAt <= Date.now() &&
                  <> · <ActivityClock started={submittedAt} label={tr("自提交起")}/></>}
              </span>
            </div>
          ) : null}

          {!remaining && !assistance && progress}
          <div ref={bottomRef} />
        </div>
      </div>

      {assistance ?? <div className="shrink-0 bg-canvas px-6 pt-2 pb-3">
        <div className="max-w-[780px] mx-auto">
          {draftProjectKey && <DraftAttachments key={draftProjectKey+conversation.id}
            scope={draftProjectKey+':lead:'+conversation.id} count={files.length}/>}
          {enabled && mode === 'chat' && !localOnly && imageIntent(input) &&
            <p className="text-xs text-ink-muted mb-1 px-1">{tr("Lead 可委派原生成员生图，使用该成员额度。")}</p>}
          {canChoose && choosing && usage && <div className="mb-2 rounded-2xl surface-card p-3">
            <LeadModePicker value={usage.settings.leadMode??'smart'} disabled={busy||usage.saving||usage.report?.settingsInvalid}
              onChange={v=>void usage.save({leadMode:v})}/>
            {usage.error && <p role="alert" className="text-err text-xs">{usage.error}</p>}
          </div>}
          <div className="relative surface-card rounded-2xl p-2 flex flex-wrap items-end gap-1.5 focus-within:ring-1 focus-within:ring-line-strong transition-shadow">
            {enabled && (
              <MediaControls
                lead={config.lead}
                localOnly={localOnly}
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
            {enabled && <ReferencePicker scope={conversation.id} projectKey={draftProjectKey} inputRef={composer}
              files={files} onAdd={add} disabled={sending} mode={mode} kinds={localOnly ? ['text'] : undefined}
              recipient={mode === 'chat' ? agentMeta(config.lead).name : tr(MODES[mode].label)} />}
            <textarea
              ref={composer}
              onPaste={(e) => {
                if (enabled && e.clipboardData.files.length) {
                  e.preventDefault();
                  add(Array.from(e.clipboardData.files));
                }
              }}
              rows={1}
              aria-label={tr("消息")}
              title={tr("Enter 发送，Shift + Enter 换行")}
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
                  ? tr("任务执行中，可先写草稿，结束后发送…")
                  : mode === 'chat'
                    ? tr("输入消息或任务要求…")
                    : tr("描述创作要求 · {0}", tr(MODES[mode].label))
              }
              className="min-w-0 flex-1 [field-sizing:content] min-h-8 max-h-[22vh] resize-none overflow-y-auto bg-transparent px-1.5 py-1.5 text-[14px] leading-5 text-ink placeholder:text-ink-muted focus:outline-none"
            />
            {canChoose && usage && <button type="button" aria-expanded={choosing}
              aria-label={tr("更改决策偏好")} title={tr("更改决策偏好")} disabled={busy||usage.saving}
              onClick={()=>setChoosing(v=>!v)}
              className="h-8 shrink-0 text-xs text-ink-secondary hover:text-ink hover:bg-hover rounded-lg px-2">
              {modeLabels[usage.settings.leadMode??'smart']} ▾
            </button>}
            {showDirect && onDirect && <DirectAction text={input} disabled={disabled}
              recipient={agentMeta(config.lead).shortName} run={onDirect}/>}
                <button
                  onClick={submit}
                  disabled={(!input.trim() && !files.length) || disabled}
                  aria-label={mode === 'chat' ? tr("发送") : tr("生成")}
                  className="w-8 h-8 shrink-0 rounded-full bg-accent text-accent-ink flex items-center justify-center hover:opacity-90 disabled:opacity-35 transition-opacity cursor-pointer disabled:cursor-not-allowed"
                >
                  <ArrowUp className="w-4 h-4" />
                </button>
          </div>
          {progressTarget&&<p className="text-xs text-ink-muted mt-2">{tr("定位本对话最近一次协调记录 · 不调用模型")}</p>}
          {localPreview&&<p className="text-xs text-ink-muted mt-2">{tr("本地预览 · 不发送给模型")}</p>}
          {!desk && <ModelPickerBar
            config={config}
            catalogs={catalogs}
            meetingEnabled={meetingEnabled}
            onToggleMeeting={onToggleMeeting}
            disabled={isRunning || isThinking}
            onUpdateAgent={onUpdateAgent}
          />}
        </div>
      </div>}
    </div>
  );
}
