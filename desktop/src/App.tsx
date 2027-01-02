import { leadLinkCurrent, requestMatchesTask, resultLinkCurrent } from './shared/notifications.js';
import { GoalInbox } from './components/goals';
import type { GoalNotice } from './shared/goals';
import { tr } from './i18n/index.js';
import { ActivityContext } from './components/workSessions/WorkScene';
import { useProjectPins } from './components/useProjectPins';
import { createOpeningInput } from './components/openingInput';
import { OpeningProject, useProjectStatus } from './components/ProjectStartup';
import { TeamStudio } from './components/workbench/TeamStudio';
import { WorkbenchProvider, type WorkbenchTarget } from './components/workbench';
import { saveNewLeadDrafts } from './components/DesktopPreferences';
import { SourceDraftProvider } from './components/inspection/SourceDraft';
import { Inspector } from './components/inspection/Inspector';
import { DraftContext } from './components/inspection/ContinueHere';
import { ActionContext } from './components/inspection/RoundActions';
import { useFilePanel } from './components/code/useFilePanel';
import { useInspector } from './components/inspection/useInspector';
import type { Section } from './components/inspection/model';
import { canApplyImportChoice, type ImportChoice } from './shared/importLead';
import type { HistoryRow } from './shared/history';
import { DeliverablesView, OpenDeliverables } from './components/deliverables';
import { CheckFeedback } from './components/DeliveryReport';
import { ResultReview } from './components/ResultReview';
import { feedbackText } from './shared/feedback';
import { InlineContext } from './components/deliverables/InlineResults';
import type { ArtifactRef, ArtifactFeedbackDraft } from './shared/artifacts';
import { TaskActions } from './components/TaskActions';
import { AssistancePanel } from './components/AssistancePanel';
import { useAssistance } from './components/assistance/useAssistance';
import { byTask, preferred, requestSummary, shortSummary, taskGroups, requestStatus, toneClass } from './components/assistance/displayState';
import {workspaceMode} from './workspaceMode';
import {progressBatch} from './components/workSessions/progressBatch';
import { useWorkspaceFeed } from './components/useWorkspaceFeed';
import { type DesktopStatus } from './shared/desktop';
import { useSyncExternalStore } from 'react';
import { language, subscribeLanguage } from './i18n';
import { DesktopBanner, DesktopProvider, NewTaskDialog } from './components/DesktopPreferences';
import { DEFAULT_REVIEWER, isProvider, isLocalAgent, memberStatuses, modelSettings, providerId, agentMeta, canWork, supportsRole } from './shared/types';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { updateBlocker } from './shared/updates';
import { HubLogo } from './components/ui/Icons';
import { connectedQuotaProviders, connectedQuotas } from './shared/activity';
import { MemoryButton, MemoryDialog } from './components/MemoryCenter';
import type {GlobalSearch,WorkspaceHit} from './shared/workspaceSearch';
import { useWorkbench } from './components/workbench';
import { useUsage, UsageButton, UsageProvider } from './components/UsageControls';
import { getHubClient, isElectronRuntime } from './services';
import { conversationTitle } from './shared/conversations';
import { emptyWorkspace, mergeWorkspace } from './shared/workspace';
import type {
  AgentId,
  AgentModelCatalog,
  AgentQuota,
  AgentSnapshot,
  ConfigSnapshot,
  DesktopMeta,
  NavTab,
  ProjectActivity,
  ProjectEntry,
  UpdateProjectInput,
  WorkspaceAction,
} from './shared/types';
import { OpenResultPage } from './components/ResultsGallery';
import { SetupGuide } from './components/SetupGuide';
import { FirstProject } from './components/gettingStarted/FirstProject';
import { SetupReadiness } from './components/gettingStarted/SetupReadiness';
import { initialIntro, initialSample, rememberIntro, rememberSample, setupDeadline, StarterError, type IntroState } from './components/gettingStarted/state';
import { nativeIds } from './components/accountControls/model';
import { needsSetup, QUOTA_PROVIDERS_KEY, readQuotaProviders } from './shared/setup';
import { AccountsView, type ConnectionTab } from './components/AccountsView';
import { BoardView } from './components/BoardView';
import type { RoutingSignals } from './shared/routing';
import { validateSelection } from '../../src/core/mediaTypes';
import { ReferenceProvider } from './components/references';
import { blankMedia, type MediaDraft } from './components/MediaControls';
import type { MediaRequest } from './shared/types';
import { CoordinationContext } from './components/LeadPlan';
import { ChatView } from './components/ChatView';
import { ConsultationWorkspace } from './components/consultations';
import { sameArtifact, scopedArtifacts } from './components/deliverables/highlights';
import { WorkScreenshot, confirmRecipient, recipients as screenshotTargets, type Evidence } from './components/WorkScreenshot';
import type { WorkClient, WorkSessionProps, WorkProgress } from './shared/workSessions';
import type { ConsultationClient } from './shared/consultations';
import { ConfigView } from './components/ConfigView';
import { NewProjectModal } from './components/NewProjectModal';
import { DeleteProjectModal, EditProjectModal } from './components/ProjectModals';
import { ProjectsView, type ProjectListPosition } from './components/ProjectsView';
import { Sidebar, type ProjectAnchor } from './components/Sidebar';
import { LiveActivity } from './components/LiveActivity';
import { TeamButton, TeamPicker, projectSettings } from './components/TeamPicker';
import {ProjectPreviewDialog} from './components/ProjectPreview';
import { TitleBar } from './components/TitleBar';
import {
  MASCOT_MODE_STORAGE_KEY,
  MascotModeContext,
  loadMascotMode,
  nextMascotMode,
  type MascotMode,
} from './components/pixel/registry';

const TEAM_HINT_STORAGE_KEY = 'agent-hub-team-hint-dismissed-v1';

function loadDismissedTeamHints(): Record<string, true> {
  try {
    const raw = localStorage.getItem(TEAM_HINT_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as Record<string, true>;
  } catch {
    return {};
  }
}

async function projectOverview(client: ReturnType<typeof getHubClient>) {
  if (client.projectOverview) return client.projectOverview();
  const [projects, runs] = await Promise.all([client.listProjects(), client.listRuns()]);
  return { projects, runs };
}

// Keep shortcuts on the same paths as the sidebar and the existing permission UI.
function SearchShortcuts({actions}:{actions:{current:Record<'newSession'|'usage',()=>void> | null}}) {
  const shell=useWorkbench();
  const usage=useUsage();
  useEffect(()=>{
    actions.current={newSession:()=>shell?.request('new'),usage:()=>usage?.show()};
    return ()=>{actions.current=null;};
  },[actions,shell?.request,usage?.show]);
  return null;
}

function GuidedSetup(props: React.ComponentProps<typeof SetupGuide>) {
  const usage=useUsage();
  const localOnly=usage?.settings.mode==='local-only' || props.config?.workMode==='local-only';
  return <SetupGuide {...props} localOnly={localOnly}/>;
}

function ChatWithMembers({client, ...props}: Omit<import('./shared/consultations').ConsultationProps,'client'> &
  {client?:ConsultationClient;work?:WorkSessionProps}) {
  return client ? <ConsultationWorkspace {...props} client={client} /> : <>{props.children}</>;
}

export function App({ desktopStatus }: { desktopStatus?: DesktopStatus } = {}) {
  useSyncExternalStore(subscribeLanguage, language);
  const client = useMemo(() => getHubClient(), []);
  const isElectron = isElectronRuntime();
  const consultationClient = useMemo<ConsultationClient|undefined>(() =>
    client.consultations && client.onConsultations
      ? { consultations:client.consultations, onConsultations:client.onConsultations } : undefined, [client]);
  const workClient=useMemo<WorkClient|undefined>(()=>client.workSessions && client.onWorkSessions ?
    {workSessions:client.workSessions,onWorkSessions:client.onWorkSessions,filePatch:client.filePatch}:undefined,[client]);
  const goalClient=useMemo(()=>client.goalInbox && client.onGoalInbox && client.onOpenGoal ?
    {goalInbox:client.goalInbox,onGoalInbox:client.onGoalInbox,onOpenGoal:client.onOpenGoal}:undefined,[client]);
  const coordinationClient=useMemo(()=>client.coordinate && client.onWorkSessions ?
    {coordinate:client.coordinate,onWorkSessions:client.onWorkSessions}:undefined,[client]);
  const [workProgress, setWorkProgress]=useState<Record<string,WorkProgress>>({});
  const [chatFocus, focusChat] = useState<{path:string;id:string;nonce:number;work?:boolean}>();
  const projectListPosition = useRef<ProjectListPosition>({query:'',pending:false,top:0});
  const chatNavigation = useRef(0);
  const showChat = useCallback((path:string,id='',work=false) => {
    focusChat({path,id,nonce:++chatNavigation.current,work});
  }, []);

  const [indexReady, setIndexReady] = useState(false);
  const [initialized,setInitialized]=useState(false);
  const [connectionTab, setConnectionTab] = useState<ConnectionTab>('cli');
  const [guide,setGuide]=useState(false);
  const guideVisible = useRef(guide);
  guideVisible.current = guide;
  const [setupRequired,setSetupRequired]=useState(false);
  const [verifiedAgent, setVerifiedAgent] = useState<AgentId>();
  const detection = useRef(0);
  const [intro, setIntro] = useState(initialIntro);
  const [sample, setSample] = useState(initialSample);
  const [scanning,setScanning] = useState(false);
  const [probeFailed,setProbeFailed] = useState(false);
  const starterBusy = useRef(false);
  const saveIntro = (next?:IntroState) => {
    setIntro(next ?? {});
    rememberIntro(next);
  };
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    const saved = localStorage.getItem('agent-hub-theme');
    if (saved === 'light' || saved === 'dark') return saved;
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  });
  const [mascotMode, setMascotMode] = useState<MascotMode>(() => loadMascotMode());
  const [dismissedTeamHints, setDismissedTeamHints] = useState<Record<string, true>>(loadDismissedTeamHints);
  const [teamOpenSignal, setTeamOpenSignal] = useState(0);
  const openTeam = () => setTeamOpenSignal((n) => n + 1);
  const [teamHighlighted, setTeamHighlighted] = useState(false);
  const [teamFreshProjectPath, setTeamFreshProjectPath] = useState<string | null>(null);

  const [sessionDock, setSessionDock] = useState<HTMLDivElement | null>(null);
  const [inlineTarget, setInlineTarget] = useState<{key: string; item: ArtifactRef}>();
  const [resultSelection, selectResult] = useState<Record<string, string | undefined>>({});
  const [report, showReport] = useState<{key:string;id:string}>();
  const [resultVersion, reloadResults] = useState(0);
  const [preview,setPreview]=useState<{key:string;first?:string;pendingId?:string;work?:boolean;recipient?:string;owner?:{id:string;head:string}}>();
  const [screenshot,chooseScreenshot]=useState<{file:File;targets:ReturnType<typeof screenshotTargets>;key:string}>();
  const [evidence,setEvidence]=useState<Evidence>();
  const [configScope,setConfigScope]=useState<'project'|'global'>('global');
  const [activeTab, setActiveTab] = useState<NavTab>('chat');
  const [meta, setMeta] = useState<DesktopMeta | null>(null);
  const projectAnchor = useRef<ProjectAnchor | null>(null);
  const [projectRows, setProjects] = useState<ProjectEntry[]>([]);
  const { projects, pins } = useProjectPins(projectRows);
  const [currentProject, setCurrentProject] = useState<ProjectEntry | null>(null);
  const [statuses, setStatuses] = useState<AgentSnapshot[]>([]);
  const [catalogs, setCatalogs] = useState<AgentModelCatalog[]>([]);
  const [quotaProviders, setQuotaProviders] = useState(() => readQuotaProviders(localStorage.getItem(QUOTA_PROVIDERS_KEY)));
  useEffect(() => {
    if (quotaProviders) localStorage.setItem(QUOTA_PROVIDERS_KEY, JSON.stringify(quotaProviders));
  }, [quotaProviders]);
  const [quotas, setQuotas] = useState<AgentQuota[]>([]);
  const [quotasLoading, setQuotasLoading] = useState(false);
  const [quotaRevision, setQuotaRevision] = useState(0);
  const [configSnap, setConfigSnap] = useState<ConfigSnapshot | null>(null);
  const [runs, setRuns] = useState<HistoryRow[]>([]);
  const [leadReady, setLeadReady] = useState(true);
  const [teamProbe, setTeamProbe] = useState<number>();
  const [leadError, setLeadError] = useState<string | undefined>();
  const [newTaskOpen, setNewTaskOpen] = useState(false);
  const [focusTask, setFocusTask] = useState<{path: string; runId?: string; taskId: string}>();
  const [newProjectOpen, setNewProjectOpen] = useState(false);
  const [projectGit, setProjectGit] = useState<boolean | 'checking'>('checking');
  const [newAccounts, setNewAccounts] = useState<AgentSnapshot[]>([]);
  useEffect(() => {
    if (!newProjectOpen) return;
    let active = true;
    setProjectGit('checking');
    setNewAccounts([]);
    void (client.gitAvailable?.() ?? Promise.resolve(true))
      .then(ok => { if (active) setProjectGit(ok); })
      .catch(() => { if (active) setProjectGit(false); });
    // Never copy the current project's named models into an unrelated new project.
    void client.detectAgents(false).then(accounts => {
      if (active) setNewAccounts(accounts.filter(s => isProvider(s.id)));
    }).catch(() => {});
    return () => { active = false; };
  }, [client,newProjectOpen]);
  const [editingProject, setEditingProject] = useState<ProjectEntry | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{ project: ProjectEntry; mode: 'remove' | 'trash' } | null>(null);
  const {sessions,setSessions,cache:sessionCache}=useWorkspaceFeed(client,({state,reason})=>{
    // Background changes update badges and clocks, never the user's location.
    if (reason === 'finished') {
      if (currentPath.current === state.path) status.refresh();
      void refreshProjectsAndRuns().catch(reportError);
      if (currentPath.current === state.path) void refreshQuotas();
    }
  });
  const [target, setTarget] = useState<{conversationId: string; messageId: string}>();
  const [mediaDrafts, setMediaDrafts] = useState<Record<string, MediaDraft>>({});
  const [configDirty, setConfigDirty] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [opening, setOpening] = useState('');
  const openingInput = useMemo(createOpeningInput, []);
  const currentPath = useRef<string | undefined>(undefined);
  const openSequence = useRef(0);
  const listSequence = useRef(0);
  const quotaSequence = useRef(0);
  const catalogSequence = useRef(0);
  const path = currentProject?.path;
  const status = useProjectStatus(client, currentProject, setCurrentProject);
  const [memory, setMemory] = useState<{ dir: string; text?: string }>();
  useEffect(() => setMemory(undefined), [path]);
  const active = (path && sessions[path]) || emptyWorkspace('');
  const draftKey = `${path}\0${active.conversationId}`;
  const inspector = useInspector(JSON.stringify([draftKey,currentProject?.projectKey,activeTab]),path);
  const inspection = inspector.selection;
  const attachmentTarget = useRef({ key: draftKey, draft: mediaDrafts[draftKey], preview });
  useEffect(() => {
    attachmentTarget.current = { key: draftKey, draft: mediaDrafts[draftKey], preview };
  }, [draftKey, mediaDrafts, preview]);
  useEffect(()=>{chooseScreenshot(undefined);setEvidence(undefined);},[draftKey]);
  const evidenceTarget = useRef({screenshot, evidence});
  evidenceTarget.current = {screenshot, evidence};
  const setScreenshot = async (item: Evidence) => {
    const original=screenshot;
    const sequence=openSequence.current;
    const nav=chatNavigation.current;
    if (!workClient || !original || !path || original.key!==draftKey || item.file!==original.file ||
        item.projectKey!==currentProject?.projectKey || !original.targets.some(t=>t.id===item.id && !t.reason))
      throw Error(tr('工作会话或版本已变化，请重新预览。'));
    const data=await workClient.workSessions(path,original.targets.length===1 ?
      {type:'pinReview',projectKey:item.projectKey,id:item.id,candidateId:item.runId,head:item.head} : {type:'list'});
    if (evidenceTarget.current.screenshot!==original || evidenceTarget.current.evidence ||
        sequence!==openSequence.current || currentPath.current!==path || nav!==chatNavigation.current ||
        latest.current.activeTab!==activeTab || sessionCache.current[path]?.conversationId!==active.conversationId)
      throw Error(tr('项目、版本或对话已切换，请重新选择成果。'));
    confirmRecipient(data,item,original.targets);
    setEvidence(item);
    chooseScreenshot(undefined);
    inspector.close();
    showChat(path,item.id,true);
    setActiveTab('chat');
  };
  const attachPreview = async (file: File, stillCurrent?:()=>boolean) => {
    const current = attachmentTarget.current;
    if (!preview || stillCurrent?.()===false || current.preview !== preview || draftKey !== current.key || currentPath.current !== path)
      throw new Error(tr("预览或当前对话已改变，请重新截图。"));
    if(preview.work){
      if(!path || !preview.pendingId || !workClient || file.type!=='image/png' || file.size>8*1024*1024)
        throw Error(tr("请选择不超过 8 MiB 的候选版本 PNG 截图。"));
      if(evidence)throw Error(tr("请先移除或提交已暂存的工作截图。"));
      const data=await workClient.workSessions(path,{type:'list'});
      if (!data.projectKey || data.projectKey!==currentProject?.projectKey || stillCurrent?.()===false)
        throw Error(tr('工作会话或版本已变化，请重新预览。'));
      const targets=screenshotTargets(data,preview.pendingId,preview.owner);
      if (preview.owner && (inspector.active.current?.kind!=='work' || inspector.active.current.id!==preview.owner.id ||
          inspector.active.current.head!==preview.owner.head || inspector.active.current.candidateId!==preview.pendingId))
        throw Error(tr("工作会话或版本已变化，请重新预览。"));
      if(attachmentTarget.current.preview!==preview || currentPath.current!==path)throw Error(tr("预览已切换。"));
      inspector.close();
      chooseScreenshot({file,targets,key:draftKey});
      return;
    }
    const draft = current.draft ?? blankMedia;
    const files = [...draft.files, file];
    validateSelection(files, draft.mode);
    // The preview temporarily unmounts the inspector. Once a screenshot goes
    // to the draft, don't reopen a modal inspector over the composer.
    inspector.close();
    setMediaDrafts(prev => ({ ...prev, [draftKey]: { ...draft, files } }));
    if (path) showChat(path);
    setActiveTab('chat');
  };
  const openPreview=client.projectPreviews?(first?:string)=>setPreview({key:draftKey,first,pendingId:delivery?.outcome==='pending'?runId??undefined:undefined}):undefined;
  const assistance = useAssistance(client, sessions, active);
  const firstRequest = preferred(assistance.cards);
  const helpTone = firstRequest && toneClass[requestStatus(firstRequest).tone];
  const openRequest = (id?:string) => {
    const card = id ? assistance.cards.find(c=>c.id===id) : firstRequest;
    if (!card) return setError(tr("这项请求已经处理或失效。"));
    setActiveTab('chat');
    if (path) showChat(path);
    assistance.select(active, card);
  };
  const locateDesk = async (target: { dir:string } & import('./components/pixel/teamDesks').StudioDestination) => {
    if (!path || target.dir !== path || currentPath.current !== path) return;
    const expired = () => setError(tr('提醒对应的工作已变化，请从项目记录查看。'));
    const { requestId, sessionId, taskId, runId } = target;
    const sequence = openSequence.current;
    const navigation = chatNavigation.current;
    const data = target.kind === 'work' ? await workClient?.workSessions(path,{type:'list'}) : undefined;
    if (sequence !== openSequence.current || navigation !== chatNavigation.current ||
        latest.current.activeTab !== activeTab || path !== currentPath.current) return;
    const ws = sessionCache.current[path];
    if (!ws || ws.conversationId !== active.conversationId) return expired();
    if (requestId) {
      const card = ws.requests?.find(c=>c.id === requestId && c.phase !== 'resuming');
      if (!card) return expired();
      if (target.kind === 'work') {
        const row = data?.sessions.find(s=>s.id===sessionId);
        if (!row || data?.projectKey !== currentProject?.projectKey || !runId ||
            row.rounds.at(-1)?.id !== runId || card.repairId !== runId ||
            !card.participants.some(p=>p.agent===row.member.id)) return expired();
      } else if (taskId ? runId !== ws.runId || !requestMatchesTask(ws,requestId,taskId) :
          sessionId !== ws.conversationId || card.repairId || (card.runId && card.runId !== ws.runId)) return expired();
      assistance.select(ws,card);
      inspector.close();
      showChat(path);
      setActiveTab('chat');
    } else {
      if (!taskId || runId!==ws.runId || !ws.liveTasks.some(t=>t.task.id===taskId)) return expired();
      setFocusTask({path,runId,taskId});
      setActiveTab('board');
    }
  };
  const listConversations = useCallback((query: string) => client.listConversations(path!, query), [client,path]);
  const {
    messages,
    meetingEnabled,
    liveTasks,
    delivery,
    runId,
    runMode,
    runTitle,
    runWarnings,
    lastReview,
    lastReviewer,
    totalCostUsd,
    phase,
    activity,
  } = active;
  const isThinking = activity === 'thinking' || activity === 'meeting';
  const isRunning = activity === 'running' || activity === 'reviewing';
  const single = path ? workProgress[path] : undefined;

  const inspectFromHeader = useCallback((next:WorkbenchTarget)=>{
    if(next.dir!==path || (next.kind==='lead' && next.id!==active.conversationId))return;
    if(!next.tab && inspection){inspector.close();return;}
    if(next.kind==='lead' && !next.runId && (isThinking||isRunning||single)) {
      inspector.open({...next,live:true});
    } else if(next.kind==='lead' && !next.runId && delivery && runId)
      inspector.open({...next,runId,head:delivery.comparison?.head});
    else inspector.open(next);
  },[inspection,inspector.open,inspector.close,path,delivery,runId,active.conversationId,isThinking,isRunning,single]);
  const inspectLead = (id:string,tab:Section,head?:string) => {
    if (path) inspector.open({dir:path,id:active.conversationId,kind:'lead',tab,runId:id,head});
  };
  const reportError = useCallback((err: unknown) => {
    setError(
      (err instanceof Error ? err.message : String(err)).replace(
        /^Error invoking remote method '[^']+': (?:Error: )?/,
        '',
      ),
    );
  }, []);
  const [routing, setRouting] = useState<{path: string; signals: RoutingSignals}>();
  const pending = messages.some(m => m.plan && (!m.planDecision || m.planDecision === 'pending'));
  // Only worker transitions and quota/config refreshes matter. Do not rescan history on log output.
  const workers = Object.values(sessions).flatMap(s => s.liveTasks.filter(t => t.status === 'running').map(t => t.agent)).sort().join(',');
  useEffect(() => {
    if (!path || !pending || !configSnap) {
      setRouting(undefined);
      return;
    }
    let current = true;
    client.getRouting(path).then(signals => {
      if (current) setRouting({ path, signals });
    }).catch(() => {
      if (current) setRouting(undefined);
    });
    return () => { current = false; };
  }, [client, path, pending, configSnap, quotas, workers]);

  const initDone = useRef(false);

  // Apply theme to <html>
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('agent-hub-theme', theme);
  }, [theme]);

  useEffect(() => {
    try {
      localStorage.setItem(MASCOT_MODE_STORAGE_KEY, mascotMode);
    } catch {
      // Ignore storage access errors.
    }
  }, [mascotMode]);

  useEffect(() => {
    try {
      localStorage.setItem(TEAM_HINT_STORAGE_KEY, JSON.stringify(dismissedTeamHints));
    } catch {
      // Ignore storage access errors.
    }
  }, [dismissedTeamHints]);

  useEffect(() => {
    setTeamHighlighted(false);
  }, [path, activeTab]);

  useEffect(() => {
    if (!teamFreshProjectPath) return;
    const timer = window.setTimeout(() => setTeamFreshProjectPath(null), 4500);
    return () => window.clearTimeout(timer);
  }, [teamFreshProjectPath]);

  const dismissTeamHint = useCallback((projectPath: string) => {
    setDismissedTeamHints((prev) => (prev[projectPath] ? prev : { ...prev, [projectPath]: true }));
    setTeamHighlighted(false);
    setTeamFreshProjectPath((prev) => (prev === projectPath ? null : prev));
  }, []);

  const resetTeamHint = useCallback((projectPath: string) => {
    setDismissedTeamHints((prev) => {
      if (!prev[projectPath]) return prev;
      const next = { ...prev };
      delete next[projectPath];
      return next;
    });
    setTeamFreshProjectPath(projectPath);
  }, []);

  // If a user changes pages while another project is opening, a late reply must
  // not switch the page or overwrite the project restored on the next launch.
  const selectPage = useCallback((tab: NavTab) => {
    if (opening && currentPath.current) {
      ++openSequence.current;
      setOpening('');
    }
    if (tab === 'config') setConfigScope('global');
    setActiveTab(tab);
  }, [opening]);

  // Keep existing shortcuts stable when adding a destination.
  useEffect(() => {
    const tabs: NavTab[] = ['chat', 'board', 'projects', 'accounts', 'config', 'deliverables'];
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector('dialog[open]')) return;
      if ((e.metaKey || e.ctrlKey) && e.key >= '1' && e.key <= '6') {
        const target = tabs[Number(e.key) - 1];
        if (target) {
          e.preventDefault();
          selectPage(target);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectPage]);

  const quotaTeam = path ? configSnap?.effective.enabledAgents : undefined;
  // A probe can replace every status object without changing which accounts are visible.
  const quotaScope = setupRequired ? '' : connectedQuotaProviders(statuses, quotaProviders, quotaTeam).join(',');
  const refreshQuotas = useCallback(
    async (force = false) => {
      if (path !== currentPath.current) return;
      const request = ++quotaSequence.current;
      if (!quotaScope) {
        setQuotas(prev => prev.length ? [] : prev);
        setQuotasLoading(false);
        return;
      }
      setQuotasLoading(true);
      try {
        const next = await client.getQuotas(force, path, quotaScope.split(',').filter(isProvider));
        if (request === quotaSequence.current && path === currentPath.current) setQuotas(next);
      } catch (err) {
        if (force && request === quotaSequence.current && path === currentPath.current) reportError(err);
      } finally {
        if (request === quotaSequence.current) setQuotasLoading(false);
      }
    },
    [client, reportError, path, quotaScope],
  );

  useEffect(() => client.onConnectionChange?.((id, disabled) => {
    // Do not let a slow refresh repopulate the sidebar or verify a previous login.
    ++detection.current;
    ++quotaSequence.current;
    setQuotas(prev => prev.filter(q => providerId(q.id) !== id));
    setQuotasLoading(false);
    setVerifiedAgent(prev => prev && providerId(prev) === id ? undefined : prev);
    if (disabled) {
      setStatuses(prev => prev.map(s => providerId(s.id) === id
        ? { ...s, installed:false, auth:'missing', disabled:true, pingPassed:false, pingTarget:undefined,
            detail:tr("已在「模型与连接」中关闭。") } : s));
    } else if (!agentMeta(id).connection && !setupRequired) {
      setQuotaProviders(ids => ids && [...new Set([...ids,id])]);
    }
    setQuotaRevision(n => n + 1);
  }), [client, setupRequired]);

  useEffect(() => {
    if (activeTab !== 'board') setFocusTask(undefined);
    if (activeTab !== 'accounts') setConnectionTab('cli');
  }, [activeTab]);

  // Also refresh on login, team changes, and switching projects.
  useEffect(() => {
    void refreshQuotas();
    if (!quotaScope) return;
    const timer = window.setInterval(() => {
      if (!document.hidden) void refreshQuotas();
    }, 60_000);
    const onFocus = () => void refreshQuotas();
    window.addEventListener('focus', onFocus);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [refreshQuotas, quotaScope, quotaRevision]);

  const refreshCatalogs = useCallback((dir?: string) => {
    const request = ++catalogSequence.current;
    const current = () => request === catalogSequence.current && dir === currentPath.current;
    void client.listModels(dir).then(models => {
      if (current()) setCatalogs(models);
    }).catch(err => {
      if (current()) reportError(err);
    });
  }, [client, reportError]);

  const refreshProjectsAndRuns = useCallback(async () => {
    const request = ++listSequence.current;
    const { projects: p, runs: r } = await projectOverview(client);
    if (request === listSequence.current) {
      setProjects(p);
      setRuns(r);
      setCurrentProject(prev => {
        const next = p.find(item=>item.path===prev?.path);
        if (!prev || !next || prev.projectKey !== next.projectKey) return prev;
        return {...next, isGit:prev.isGit, isClean:prev.isClean, gitState:prev.gitState};
      });
    }
    return p;
  }, [client]);

  const openProjectDir = useCallback(
    async (dir: string, tab?: NavTab, overview?: ProjectEntry, fallback?: ImportChoice, restoring = false, expectedKey?:string) => {
      const request = ++openSequence.current;
      setOpening(dir);
      setError('');
      try {
        expectedKey ??= overview?.projectKey;
        const previous=sessionCache.current[dir];
        const opened=!fallback && previous && previous.messages.length>=240 && overview?.projectKey && client.reopenProject
          ? await client.reopenProject(dir,true,expectedKey,{
              projectKey:overview.projectKey,revision:previous.revision,conversationId:previous.conversationId,
            })
          : !fallback && client.completeAccounts ? await client.openProject(dir, !!overview, expectedKey, true)
          : expectedKey ? await client.openProject(dir, !!overview, expectedKey) : await client.openProject(dir, !!overview);
        // The main process elides the snapshot only for an exact revision match.
        const res={...opened, workspace:opened.workspace ?? previous!};
        if(expectedKey && expectedKey!==res.project.projectKey) throw Error(tr("项目已更换，请重新搜索。"));
        if (request !== openSequence.current) return;
        const path = res.project.path;
        if (fallback && res.project.projectKey && res.workspace.activity === 'idle' && !res.workspace.requests?.length &&
            canApplyImportChoice(res.config, res.statuses, fallback)) {
          try {
            res.config = await client.saveTeam(path, { ...projectSettings(res.config), lead: fallback.lead },
              { key: res.project.projectKey, from: fallback.from });
            if (request !== openSequence.current) return;
            if (res.config.effective.lead === fallback.lead) {
              res.leadReady = true;
              res.leadError = undefined;
            }
          } catch {
            if (request !== openSequence.current) return;
            setError(tr("已导入项目，备用负责人未能保存。请在项目团队中确认。"));
          }
        }
        if (openingInput.pending) {
          await openingInput.pending;
          if (request !== openSequence.current) return;
        }
        if (currentPath.current !== path) setQuotas([]);
        else setQuotaRevision(n => n + 1);
        currentPath.current = path;
        ++detection.current;
        setScanning(false);
        setProbeFailed(false);
        setVerifiedAgent(undefined);
        // The workspace snapshot already records the selected conversation atomically.
        if (isElectron) {
          localStorage.setItem('agent-hub-last-project',path);
          if (res.project.projectKey) localStorage.setItem('agent-hub-last-key',res.project.projectKey);
          else localStorage.removeItem('agent-hub-last-key');
        }
        setFocusTask(undefined);
        setSessions((prev) => mergeWorkspace(prev, res.workspace));
        const reuse = overview?.path === path && overview.projectKey === res.project.projectKey &&
          (!isElectron || !!overview.projectKey);
        const project = reuse
          ? { ...res.project, runCount: overview.runCount, lastRunAt: overview.lastRunAt }
          : res.project;
        setCurrentProject(project);
        status.refresh();
        setStatuses(res.statuses);
        if (res.pendingAccounts && res.project.projectKey && client.completeAccounts) {
          const generation = detection.current;
          void client.completeAccounts(path, res.project.projectKey).then(rows => {
            if (rows.length && currentPath.current === path && detection.current === generation && request === openSequence.current)
              setStatuses(prev => [...prev,...rows.filter(row => !prev.some(s=>s.id===row.id))]);
          }).catch(()=>{ /* The explicit connection refresh still verifies every provider. */ });
        }
        setConfigSnap(res.config);
        setLeadReady(res.leadReady);
        setLeadError(res.leadError);
        setCatalogs([]);
        const home = tab ?? 'chat';
        // Don't pull the user out of Settings or Projects when startup finishes late.
        setActiveTab(previous=>restoring && previous!=='chat' ? previous : home);
        if (reuse) {
          setProjects(previous => {
            // History may have arrived while we were checking the selected member.
            return previous.map(row => row.path === path && row.projectKey === project.projectKey
              ? { ...project, runCount: row.runCount, lastRunAt: row.lastRunAt } : row);
          });
        } else {
          if (overview?.path === path && overview.projectKey !== project.projectKey)
            setRuns(previous => previous.filter(row => row.cwd !== path));
          void refreshProjectsAndRuns().catch(reportError);
        }
        if (!isElectron || localStorage.getItem('agent-hub-setup') !== 'pending') refreshCatalogs(path);
        return res.workspace;
      } catch (err) {
        if (request === openSequence.current) reportError(err);
      } finally {
        if (request === openSequence.current) setOpening('');
      }
    },
    [client, isElectron, openingInput, refreshProjectsAndRuns, refreshCatalogs, reportError, status.refresh],
  );

  // Member replies can arrive without a full project/history refresh.
  useEffect(() => client.onProjectReply?.(dir => {
    setProjects(previous => {
      const row = previous.find(item => item.path === dir);
      return !row || row === previous[0] ? previous : [row, ...previous.filter(item => item !== row)];
    });
  }), [client]);

  useEffect(() => {
    if (initDone.current) return;
    initDone.current = true;
    void (async () => {
      // Render the project switcher before runtime setup or the first CLI probe.
      // A slow account check in one directory must not serialize every project.
      const fast = isElectron && !!client.projectIndex;
      const metaPromise = client.getMeta().then(value => { setMeta(value); return value; }).catch(reportError);
      const [index, cfg, open] = await Promise.all([
        fast ? client.projectIndex!().then(projects=>({projects,runs:[]})) : projectOverview(client),
        client.getConfig(),
        client.getOpenWorkspaces(),
      ]);
      const {projects:projs, runs:rns} = index;
      setProjects(projs);
      setRuns(rns);
      setConfigSnap(cfg);
      setSessions((prev) => open.reduce(mergeWorkspace, prev));
      const first=isElectron&&!!client.testAgent&&needsSetup(localStorage.getItem('agent-hub-setup'),projs.length>0);
      const deferred = first && localStorage.getItem('agent-hub-setup')==='pending' && initialIntro().deferred;
      if (first) {
        localStorage.setItem('agent-hub-setup','pending');
        setSetupRequired(true);
        if (!projs.length) {
          setScanning(true);
          if (!deferred) setGuide(true);
        }
      }
      setIndexReady(true);
      const recent = isElectron && localStorage.getItem('agent-hub-last-project');
      if (projs.length > 0) {
        const selected = recent ? projs.find(p => p.path === recent) : projs[0];
        const lastKey = recent && localStorage.getItem('agent-hub-last-key');
        const replaced = lastKey && selected?.projectKey && selected.projectKey !== lastKey;
        if (!selected || replaced) {
          setActiveTab(tab => tab === 'chat' ? 'projects' : tab);
          setError(tr('上次的项目已移动或更换。请从项目列表重新选择。'));
          if (first && !deferred) setGuide(true);
          if (fast) void refreshProjectsAndRuns().catch(reportError);
          return;
        }
        const opening = openProjectDir(selected.path, undefined, selected, undefined, true, lastKey || selected.projectKey);
        if (fast) {
          // Read history once, after the sidebar has had a chance to paint.
          requestAnimationFrame(() => {
            if (!listSequence.current) void refreshProjectsAndRuns().catch(reportError);
          });
        }
        const restored = await opening;
        if (first && !deferred && (restored || !currentPath.current)) setGuide(true);
      } else {
        if (fast) void refreshProjectsAndRuns().catch(reportError);
        const generation = ++detection.current;
        if (!first) refreshCatalogs();
        try {
          const detected = await setupDeadline(client.detectAgents(false));
          if (!currentPath.current && generation===detection.current) {
            setStatuses(detected);
            if (!first) {
              const m = await metaPromise;
              if (!currentPath.current && generation===detection.current && m?.nodeRuntime &&
                  (m.nodeRuntime.source==='unavailable' || !detected.some(s=>s.installed && s.auth!=='missing')))
                setActiveTab(tab=>tab==='chat'?'accounts':tab);
            }
          }
        } catch (err) {
          if (!currentPath.current && generation===detection.current) {
            if (first) setProbeFailed(true);
            else reportError(err);
          }
        } finally { setScanning(false); }
      }
    })().catch(reportError).finally(()=>setInitialized(true));
  }, [client, isElectron, openProjectDir, refreshCatalogs, refreshProjectsAndRuns, reportError]);

  // Native clicks are explicit navigation. Passive assistance events never switch tabs.
  const latest = useRef({ sessions, drafts, mediaDrafts, currentProject, activeTab, configDirty });
  latest.current = { sessions, drafts, mediaDrafts, currentProject, activeTab, configDirty };
  const transferredDraft=useRef<{key:string;text:string}|null>(null);
  const pendingLead=useRef<{key:string;flush:()=>void}|null>(null);
  const shortcuts=useRef<Record<'newSession'|'usage',()=>void>|null>(null);
  const openSearchHit=async (hit:WorkspaceHit,goal?:GoalNotice)=>{
    const expired=()=>Error(tr("项目或会话已变化，请重新搜索。"));
    if(configDirty && activeTab==='config')throw Error(tr("请先保存当前设置。"));
    const intent=hit.attention;
    if (intent && !intent.requestId) {
      const before=openSequence.current;
      const nav=chatNavigation.current;
      const fresh=await client.workspaceSearch?.({query:'',attention:true,projectKey:hit.projectKey});
      const same=fresh?.rows.find(h=>h.kind===hit.kind && h.id===hit.id && h.dir===hit.dir &&
        h.projectKey===hit.projectKey)?.attention;
      if (!same || same.type!==intent.type || same.roundId!==intent.roundId || same.head!==intent.head ||
          before!==openSequence.current || nav!==chatNavigation.current || latest.current.activeTab!==activeTab) throw expired();
    }
    const here=path===hit.dir && currentProject?.projectKey===hit.projectKey;
    const navigation=chatNavigation.current;
    const sequence=openSequence.current+(here?0:1);
    const ws=here?latest.current.sessions[hit.dir]:await openProjectDir(hit.dir,'chat',
      projects.find(p=>p.path===hit.dir),undefined,false,hit.projectKey);
    const navigated=()=>currentPath.current!==hit.dir || sequence!==openSequence.current ||
      navigation!==chatNavigation.current || (here ? activeTab!==latest.current.activeTab :
        latest.current.activeTab!==activeTab && latest.current.activeTab!=='chat');
    if(!ws||navigated())throw expired();
    if (intent?.requestId) {
      const current=sessionCache.current[hit.dir] ?? ws;
      const card=current.requests?.find(c=>c.id===intent.requestId && c.phase!=='resuming');
      if (!card || current.conversationId!==hit.id) throw expired();
      assistance.select(current,card);
    }
    if(hit.kind==='lead' && ws.conversationId!==hit.id){
      if(ws.activity!=='idle')throw Error(tr("当前主线仍在工作，请稍后切换。"));
      const oldKey=hit.dir+'\0'+ws.conversationId;
      if(pendingLead.current?.key===oldKey)pendingLead.current.flush();
      await client.workspaceAction(hit.dir,{type:'switch-conversation',from:ws.conversationId,id:hit.id,
        hasDraft:!!latest.current.drafts[oldKey]||!!latest.current.mediaDrafts[oldKey]?.files.length});
      const selected=(await client.getOpenWorkspaces()).find(s=>s.path===hit.dir);
      if(navigated()||selected?.conversationId!==hit.id)throw expired();
      setSessions(prev=>mergeWorkspace(prev,selected));
    } else if(hit.kind==='consult'||hit.kind==='work'){
      const data=hit.kind==='work'?await client.workSessions?.(hit.dir,{type:'list'}):await client.consultations?.(hit.dir,{type:'list'});
      if(!data||navigated()||data.projectKey!==hit.projectKey||
         !('sessions' in data?data.sessions:data.topics).some(t=>t.id===hit.id))throw expired();
      if (intent && 'sessions' in data) {
        const last=data.sessions.find(s=>s.id===hit.id)?.rounds.at(-1);
        if (!last || (intent.roundId && last.id!==intent.roundId) || (intent.head && last.head!==intent.head) ||
            ((intent.type==='review' || intent.type==='failed-check') && last.phase!=='pending') ||
            (intent.type==='waiting' && !!last.ended) ||
            (intent.type==='interrupted' && last.phase!=='interrupted')) throw expired();
      } else if (intent && 'topics' in data) {
        const topic=data.topics.find(t=>t.id===hit.id);
        if (topic?.phase!=='interrupted' || topic.messages.at(-1)?.id!==intent.roundId) throw expired();
      }
    }
    if (goal?.kind==='assistance') {
      const state=(await client.getOpenWorkspaces()).find(s=>s.path===goal.dir);
      const card=state?.requests?.find(c=>c.repairId===goal.runId && c.phase==='waiting');
      if(navigated() || !state || state.conversationId!==goal.conversationId || !card)
        throw Error(tr("这项请求已经处理或失效。"));
      setSessions(prev=>mergeWorkspace(prev,state));
      assistance.select(state,card);
    }
    setTarget(hit.kind==='lead'&&hit.matchId?{conversationId:hit.id,messageId:hit.matchId}:undefined);
    if(hit.kind!=='project')showChat(hit.dir,hit.kind==='lead'?'':hit.id,hit.kind==='work');
    inspector.close();
    setActiveTab('chat');
  };
  const openGoal = (n:GoalNotice) => {
    const work=n.sessionId && (n.kind==='approval'||n.kind==='quiet');
    void openSearchHit({dir:n.dir, projectKey:n.projectKey, projectName:n.title, title:n.title,
      kind:work?'work':'lead', id:work?n.sessionId!:n.conversationId, matchId:work?undefined:n.messageId,
      updatedAt:n.at,status:'waiting'},n).catch(reportError);
  };
  const navigateGoal=useRef(openGoal);
  navigateGoal.current=openGoal;
  useEffect(()=>goalClient?.onOpenGoal(n=>navigateGoal.current(n)),[goalClient]);
  const globalSearch:GlobalSearch|undefined=client.workspaceSearch && !setupRequired ? {
    search:client.workspaceSearch,open:openSearchHit,
    action(command){
      if(command==='newProject')setNewProjectOpen(true);
      else if(command==='settings'){setConfigScope('global');setActiveTab('config');}
      else if(!path||!configSnap)setError(tr("请先打开项目。"));
      else if(command==='team')openTeam();
      else {
        if(command==='newSession')setActiveTab('chat');
        shortcuts.current?.[command]();
      }
    }
  }:undefined;
  const selectRequest = assistance.select;
  const transfers = useRef(new Set<string>());
  const cid = active.conversationId;
  const draftText = drafts[draftKey];
  // Consume notification navigation once so remounting chat cannot reopen an old topic.
  useEffect(() => {
    if (chatFocus?.work && path===chatFocus.path && activeTab==='chat')return;
    if (chatFocus?.work || (path && chatFocus?.path===path && activeTab==='chat' && configSnap))
      focusChat(current=>current===chatFocus ? undefined : current);
  },[activeTab, chatFocus, configSnap, path]);
  useEffect(() => {
    if (!path || !sessions[path] || !client.leadDraft || draftText!==undefined) return;
    let alive = true;
    void client.leadDraft(path,cid).then(value=>{
      if (!alive || !value || currentPath.current!==path || latest.current.sessions[path]?.conversationId!==cid) return;
      transfers.current.add(draftKey);
      setDrafts(prev => prev[draftKey]===undefined ? {...prev,[draftKey]:value} : prev);
    }).catch(err=>{ if (alive) reportError(err); });
    return () => { alive=false; };
  }, [client, path, cid, draftKey, draftText, reportError]);
  useEffect(() => {
    if (!path || !client.leadDraft || draftText===undefined || !transfers.current.has(draftKey)) return;
    const transferred=transferredDraft.current;
    transferredDraft.current=null;
    // The initial transfer is already written synchronously through the IPC.
    // A second autosave could collide with a review that just began.
    if (transferred?.key===draftKey && transferred.text===draftText)return;
    const save = () => void client.leadDraft!(path,cid,draftText).catch(reportError);
    if (!draftText) {
      transfers.current.delete(draftKey);
      save();
      return;
    }
    const flush=()=>{
      if(pendingLead.current?.flush!==flush)return;
      pendingLead.current=null;
      if(latest.current.drafts[draftKey]===draftText && latest.current.sessions[path]?.conversationId===cid)save();
    };
    pendingLead.current={key:draftKey,flush};
    const timer = setTimeout(flush,250);
    window.addEventListener('pagehide',flush);
    window.addEventListener('blur',flush);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('pagehide',flush);
      window.removeEventListener('blur',flush);
      flush();
    };
  },[draftKey,client,cid,path,draftText,reportError]);
  const reviewDraft = async (member:AgentId,text:string,fingerprint?:string,expectedKey?:string,reviewSource?:import('./shared/consultations').ReviewSource) => {
    if(!path || !client.consultations || !fingerprint || !text.trim() || text.length>16000)
      throw Error(tr("评审成员不可用或内容超出 16000 字。"));
    const source=inspector.active.current;
    const view=chatNavigation.current;
    const check=()=>{
      const now=inspector.active.current;
      if(currentPath.current!==path || latest.current.sessions[path]?.conversationId!==cid ||
        latest.current.activeTab!==activeTab || latest.current.currentProject?.projectKey!==currentProject?.projectKey ||
        chatNavigation.current!==view || source?.id!==now?.id || source?.kind!==now?.kind ||
        source?.candidateId!==now?.candidateId || source?.head!==now?.head)
        throw Error(tr("项目或主对话已更换，请回到原项目查看。"));
    };
    check();
    const roster=await client.consultations(path,{type:'list'});
    if((expectedKey && expectedKey!==roster.projectKey) || (currentProject?.projectKey && currentProject.projectKey!==roster.projectKey)) throw Error(tr("项目已改变，请重新选择复核材料。"));
    if(!roster.members.some(m=>m.id===member && m.fingerprint===fingerprint && !m.blocked))
      throw Error(tr("评审成员或模型已改变，请重新选择。"));
    check();
    const projectKey=roster.projectKey;
    const created=await client.consultations(path,{type:'create',member,projectKey,fingerprint,...(reviewSource && { reviewSource })});
    const topic=created.topics[0];
    check();
    if(!topic || (reviewSource && (topic.reviewSource?.sessionId!==reviewSource.sessionId ||
        topic.reviewSource.candidateId!==reviewSource.candidateId || topic.reviewSource.head!==reviewSource.head ||
        topic.reviewSource.fingerprint!==reviewSource.fingerprint || topic.reviewSource.projectKey!==projectKey ||
        topic.reviewSource.member!==reviewSource.member)) || topic.member.id!==member || topic.member.fingerprint!==fingerprint || topic.draft || topic.messages.length)
      throw Error(tr("无法确认新话题，未写入评审资料。"));
    const saved=await client.consultations(path,{type:'draft',id:topic.id,projectKey,text});
    check();
    const destination=saved.topics.find(t=>t.id===topic.id);
    if(saved.projectKey!==projectKey || destination?.member.id!==member ||
       destination.member.fingerprint!==fingerprint || destination.draft!==text)
      throw Error(tr("无法核对已保存的草稿，请查看讨论记录。"));
    showChat(path,topic.id);
  };
  const bringBack = (quote:string) => {
    if (!path || currentPath.current!==path || latest.current.sessions[path]?.conversationId!==cid)
      throw Error(tr("当前项目或主对话已改变，请重新选择。"));
    if ((latest.current.mediaDrafts[draftKey] ?? blankMedia).mode!=='chat')
      throw Error(tr("请先切回文字对话，再带回给 Lead。"));
    const text = [latest.current.drafts[draftKey],quote].filter(Boolean).join('\n\n');
    if (text.length>500_000) throw Error(tr("草稿过长，请缩短选段后再试。"));
    latest.current.drafts={ ...latest.current.drafts,[draftKey]:text };
    transfers.current.add(draftKey);
    setDrafts(prev=>({...prev,[draftKey]:text}));
    transferredDraft.current={key:draftKey,text};
    void client.leadDraft?.(path,cid,text).catch(reportError);
    showChat(path);
  };
  const files = useFilePanel({
    client, project:currentProject, chat:activeTab === 'chat' && !opening, inspecting:!!inspection,
    closeInspector:inspector.close, leadId:cid, delivery, runId, saved:status.refresh, leadDraft:text=>{
      if ((latest.current.drafts[draftKey]?.length ?? 0) + text.length + 2 > 16000)
        throw Error(tr("草稿过长，请缩短选段后再试。"));
      bringBack(text);
    },
  });
  useEffect(() => {
    if (!initialized || !client.takeNotification) return;
    let alive = true;
    let navigating = false;
    let again = false;
    async function navigate() {
      if (navigating) { again = true; return; }
      navigating = true;
      try {
        do {
          again = false;
          const before = openSequence.current;
          const previousTab = latest.current.activeTab;
          const click = chatNavigation.current;
          const dest = await client.takeNotification!();
          if (!alive || !dest || before !== openSequence.current || previousTab !== latest.current.activeTab ||
              click !== chatNavigation.current) continue;
          const expired = () => setError(tr('提醒对应的工作已变化，请从项目记录查看。'));
          if ('action' in dest) {
            if (dest.action === 'expired') expired();
            else setNewTaskOpen(true);
            continue;
          }
          if (latest.current.configDirty && previousTab === 'config') {
            setError(tr("请先保存当前设置。"));
            continue;
          }
          const here = currentPath.current === dest.path;
          if (here && dest.projectKey && latest.current.currentProject?.projectKey !== dest.projectKey) {
            expired();
            continue;
          }
          const sequence = before + (here ? 0 : 1);
          const cancelled = () => !alive || sequence !== openSequence.current || currentPath.current !== dest.path ||
            click !== chatNavigation.current || (here && previousTab !== latest.current.activeTab);
          if (!here && !await openProjectDir(dest.path, dest.tab, undefined, undefined, false, dest.projectKey)) continue;
          if (cancelled()) continue;
          const snap = (await client.getOpenWorkspaces(dest.path)).find(s => s.path === dest.path);
          if (cancelled()) continue;
          if (!snap) { expired(); continue; }
          const current = sessionCache.current[dest.path];
          const ws = current && current.revision > snap.revision ? current : snap;
          if (dest.workSessionId || dest.consultationId) {
            const data = dest.workSessionId ? await client.workSessions?.(dest.path,{type:'list'})
              : await client.consultations?.(dest.path,{type:'list'});
            if (cancelled()) continue;
            if (!data || !resultLinkCurrent(dest, data)) { expired(); continue; }
          } else if (!leadLinkCurrent(dest,ws)) {
            expired();
            continue;
          }
          setMemory(undefined);
          setSessions(prev => mergeWorkspace(prev, ws));
          setError('');
          setTarget(undefined);
          setFocusTask(undefined);
          const request = dest.requestId ? ws.requests?.find(c => c.id === dest.requestId) :
            dest.taskId ? byTask(ws.requests, ws.runId, ws.liveTasks).get(dest.taskId) : undefined;
          if (request) selectRequest(ws,request);
          else if (dest.taskId) setFocusTask({path:ws.path,runId:ws.runId ?? undefined,taskId:dest.taskId});
          inspector.close();
          showChat(dest.path,dest.workSessionId??dest.consultationId,!!dest.workSessionId);
          setActiveTab(request ? 'chat' : dest.tab);
        } while (alive && again);
      } catch (err) {
        if (alive) reportError(err);
      } finally { navigating = false; }
    }
    const off = client.onNotification?.(navigate);
    void navigate();
    return () => { alive = false; off?.(); };
  }, [client, initialized, openProjectDir, reportError, selectRequest, showChat]);

  useEffect(() => {
    if (guide || !path || !active.notice || (activeTab !== 'chat' && activeTab !== 'board')) return;
    if (activeTab === 'board' && (active.notice === '待确认' || active.notice === '新回复')) return;
    const read = () => {
      if (!document.hidden && document.hasFocus())
        void client.workspaceAction(path, { type: 'read', revision: active.revision }).catch(reportError);
    };
    read();
    document.addEventListener('visibilitychange', read);
    window.addEventListener('focus', read);
    return () => {
      document.removeEventListener('visibilitychange', read);
      window.removeEventListener('focus',read);
    };
  }, [client, guide, path, active.notice, active.revision, activeTab, reportError]);

  const act = (action: WorkspaceAction) => {
    if (action.type==='switch-conversation'||action.type==='reset')pendingLead.current?.flush();
    if (path) void client.workspaceAction(path, action).catch(reportError);
  };

  const handleSend = async (text: string, reviseId?: string, media?: MediaRequest, direct = false) => {
    if (!path || single || isRunning || isThinking || ((setupRequired||!leadReady) && (!media || media.mode === 'chat'))) return;
    const draft = drafts[draftKey];
    const restoringQuote = transfers.current.has(draftKey);
    if (!reviseId && text === draft?.trim()) setDrafts((prev) => ({ ...prev, [draftKey]: '' }));
    const prior = mediaDrafts[draftKey];
    if (media) setMediaDrafts((prev) => ({ ...prev, [draftKey]: blankMedia }));
    setError('');
    try {
      if (direct) await client.direct(path, text, active.conversationId);
      else await client.chat(path, text, reviseId, active.conversationId, media);
    } catch (err) {
      if (draft && !reviseId && !latest.current.drafts[draftKey]) {
        if (restoringQuote) transfers.current.add(draftKey);
        setDrafts((prev) => ({ ...prev, [draftKey]: prev[draftKey] || draft }));
      }
      if (media && prior) setMediaDrafts((prev) => prev[draftKey] === blankMedia ? { ...prev, [draftKey]: prior } : prev);
      reportError(err);
    }
  };

  const handleExecutePlan = (messageId: string, resumeId?: string) => {
    if (path && !isRunning && !isThinking) void client.executePlan(path, messageId, resumeId).catch(reportError);
  };

  const handleRetry = (id: string) => {
    if (!path || isRunning || isThinking) return;
    setError('');
    void client.executePlan(path, '', undefined, id).catch(reportError);
  };

  const saveTeam = async (team: import('./shared/types').TeamSettings | null) => {
    if (!path) return;
    const openingAtSave = openSequence.current;
    const next = await client.saveTeam(path, team);
    if (currentPath.current !== path || openSequence.current !== openingAtSave) return;
    setConfigSnap(next);
    const request = ++detection.current;
    setVerifiedAgent(undefined);
    const { enabledAgents, lead } = next.effective;
    // Apply the saved roster immediately. A new local model needs its own probe.
    const accounts = statuses.map(({pingTarget, pingPassed, pingModel, ...account}) =>
      pingTarget || pingPassed || pingModel ? { ...account, detail: undefined } : account);
    const known = memberStatuses(accounts, enabledAgents).filter(s =>
      !isLocalAgent(s.id) || (configSnap && statuses.some(old => old.id === s.id) &&
        modelSettings(configSnap.effective.agents, s.id).model === modelSettings(next.effective.agents, s.id).model));
    setStatuses(known);
    setTeamProbe(request);
    const readyOwner = known.find(s => s.id === lead);
    setLeadReady(!!readyOwner?.installed && !readyOwner.disabled && readyOwner.auth === 'ok');
    setLeadError(undefined);
    // A slow or unreachable CLI must not hold the saved dialog open.
    void client.detectAgents(false, path).then(members => {
      if (request !== detection.current || currentPath.current !== path) return;
      setStatuses(members);
      const owner = members.find(s => s.id === lead);
      setLeadReady(members.some(s => enabledAgents.includes(s.id) && s.installed && s.auth !== 'missing'));
      setLeadError(!owner?.installed ? tr("负责人未安装。") : owner.auth === 'missing' ? tr("负责人未登录。") : undefined);
    }).catch(err => {
      if (request === detection.current && currentPath.current === path)
        reportError(new Error(tr("团队已保存，连接状态刷新失败。") + (err instanceof Error ? err.message : String(err))));
    }).finally(() => {
      setTeamProbe(current => current === request ? undefined : current);
    });
  };

  const handleUpdateAgentModel = async (agent: AgentId, patch:{model?:string;effort?:string}) => {
    if (!configSnap) return;
    const settings = projectSettings(configSnap);
    settings.agents = {...settings.agents, [agent]:{model: patch.model || '',effort:patch.effort || ''}};
    try {await saveTeam(settings);} catch (err) {reportError(err);}
  };

  const finishSetup = useCallback((agent: AgentId) => {
    setVerifiedAgent(agent);
    const cli = !agentMeta(agent).connection;
    if (setupRequired) setQuotaProviders(cli ? [providerId(agent)] : []);
    else if (cli) setQuotaProviders((ids) => ids && [...new Set([...ids, providerId(agent)])]);
    localStorage.setItem('agent-hub-setup', 'done');
    saveIntro();
    setSetupRequired(false);
    if (setupRequired && currentPath.current) refreshCatalogs(currentPath.current);
  }, [setupRequired,refreshCatalogs]);

  const handleDetectAgents = useCallback(
    async (ping: boolean, login?: AgentId) => {
      const dir = currentPath.current;
      const request = ++detection.current;
      if (ping) setVerifiedAgent(undefined);
      setProbeFailed(false);
      // Passive refreshes never verify a member. Only the selected account's
      // explicit test callback may complete setup.
      const next = await (ping ? client.detectAgents(true,dir) : setupDeadline(client.detectAgents(false,dir)))
        .catch(err=>{
          if (request===detection.current && currentPath.current===dir) setProbeFailed(true);
          throw err;
        });
      if (currentPath.current !== dir || request !== detection.current) return;
      setVerifiedAgent(id => next.some(s => s.id === id && s.installed && s.auth !== 'missing') ? id : undefined);
      // Refreshing all accounts must not bind an unrelated CLI already logged in on this machine.
      if (login && !setupRequired && next.some((s) => s.id === providerId(login) && s.installed && s.auth === 'ok')) {
        setQuotaProviders((ids) => ids && [...new Set([...ids, providerId(login)])]);
      }
      setStatuses(next);
      // Logging into a different account can leave the same set of providers visible.
      setQuotaRevision(n => n + 1);
      if (!setupRequired) refreshCatalogs(dir);
      const lead = next.find(s => s.id === configSnap?.effective.lead);
      setLeadReady(next.some(s=>configSnap?.effective.enabledAgents.includes(s.id) && s.installed && s.auth!=='missing'));
      setLeadError(!lead?.installed?tr("请先安装所选负责人，或切换项目团队。"):lead.auth==='missing'?tr("负责人尚未登录，请前往账号页登录或切换项目团队。"):undefined);
    },
    [client, configSnap, setupRequired, refreshCatalogs],
  );

  const retryRuntime = async () => {
    if (!client.retryNode) return;
    const next=await client.retryNode();
    setMeta(next);
    await handleDetectAgents(false);
  };
  const deferSetup = () => {
    setGuide(false);
    if (setupRequired) saveIntro({...intro,deferred:true});
  };
  const setupSnapshot = useRef({statuses,configSnap});
  setupSnapshot.current = {statuses,configSnap};
  const openSample = async (verified?:AgentId) => {
    if (!client.createStarter || starterBusy.current) return;
    const request=openSequence.current;
    const generation=detection.current;
    starterBusy.current=true;
    try {
      const result=await client.createStarter();
      if (!result.ok) {
        if (result.reason==='cancelled') return;
        throw new StarterError(result.reason);
      }
      const {path:dir,projectKey}=result.project;
      if (!projectKey) throw new StarterError('register');
      if (request!==openSequence.current || path!==currentPath.current) {
        await refreshProjectsAndRuns();
        return;
      }
      const starter={projectKey,isGit:result.isGit,gitTimedOut:result.gitTimedOut};
      setSample(starter);
      rememberSample(starter);
      // An external sign-in or a project change while the directory picker is
      // open invalidates the previous test. Never infer a test from detection.
      const tested=verified && generation===detection.current && statuses===setupSnapshot.current.statuses &&
          configSnap===setupSnapshot.current.configSnap ? verified : undefined;
      if (tested && (setupRequired || guide)) {
        finishSetup(tested);
        setGuide(false);
      } else deferSetup();
      setNewProjectOpen(false);
      const opened=await openProjectDir(dir,'chat',undefined,undefined,false,projectKey);
      if (opened && tested && request+1===openSequence.current && detection.current===generation+1) {
        setVerifiedAgent(tested);
      }
      if (!opened && request+1===openSequence.current) {
        await refreshProjectsAndRuns();
        setError(new StarterError('register').message);
      }
    } finally { starterBusy.current=false; }
  };

  const handleSaveConfig = useCallback(
    async (scope: 'global' | 'project', data: Record<string, unknown>) => {
      const next = await client.saveConfig(scope, data, currentProject?.path);
      if (currentPath.current === currentProject?.path) {
        setConfigSnap(next);
        if (currentProject && (next.effective.lead !== configSnap?.effective.lead || JSON.stringify(next.effective.agents)!==JSON.stringify(configSnap?.effective.agents) || JSON.stringify(next.effective.enabledAgents)!==JSON.stringify(configSnap?.effective.enabledAgents))) {
          await openProjectDir(currentProject.path, 'config');
        }
      }
      await refreshProjectsAndRuns();
    },
    [client, currentProject?.path, refreshProjectsAndRuns, configSnap?.effective, openProjectDir],
  );

  const handleEditProjectSave = useCallback(
    async (input: UpdateProjectInput) => {
      const updated = await client.updateProject(input);
      setProjects((prev) => prev.map((p) => (p.path === updated.path ? updated : p)));
      setCurrentProject(prev => prev?.path === updated.path && prev.projectKey === updated.projectKey ? updated : prev);
      if (currentPath.current===updated.path) status.refresh();
    },
    [client, status.refresh],
  );

  const handleDeleteProjectConfirm = useCallback(
    async (project: ProjectEntry, moveToTrash: boolean) => {
      if (files.hasChanges(project.path)) throw Error(tr("请先保存或关闭编辑器中未保存的文件。"));
      await client.deleteProject(project.path, moveToTrash);
      pins.remove(project);
      setSessions((prev) => {
        const next = { ...prev };
        delete next[project.path];
        return next;
      });
      setDrafts((prev) => Object.fromEntries(Object.entries(prev).filter(([key]) => !key.startsWith(project.path + '\0'))));
      setMediaDrafts((prev) =>
        Object.fromEntries(Object.entries(prev).filter(([key]) => !key.startsWith(project.path + '\0'))),
      );
      const remaining = await refreshProjectsAndRuns();
      if (currentPath.current === project.path) {
        currentPath.current = undefined;
        localStorage.removeItem('agent-hub-last-project');
        localStorage.removeItem('agent-hub-last-key');
        setCurrentProject(null);
        setActiveTab('projects');
        if (remaining.length) await openProjectDir(remaining[0]!.path, undefined, remaining[0]);
        else {
          setCatalogs([]);
          refreshCatalogs();
          const config = await client.getConfig();
          if (!currentPath.current) setConfigSnap(config);
        }
      }
    },
    [client, openProjectDir, refreshProjectsAndRuns, refreshCatalogs, pins],
  );

  const handleOpenProjectConfig = (project: ProjectEntry) => {
    setConfigScope('project');
    if (path !== project.path) void openProjectDir(project.path, 'config', project);
    else setActiveTab('config');
  };

  useEffect(()=>{
    if(!client.onWorkSessions)return;
    const touched=new Set<string>();
    let alive=true;
    const live=new Set<string>();
    const labels=progressBatch((dir,current)=>{
      setWorkProgress(prev=>{
        if(!current && !prev[dir])return prev;
        const next={...prev};
        if(current)next[dir]=current;
        else delete next[dir];
        return next;
      });
    },workspaceMode);
    const off=client.onWorkSessions((dir,current)=>{
      touched.add(dir);
      if(current)live.add(dir);
      else if(live.delete(dir))void refreshProjectsAndRuns().catch(reportError);
      labels.next(dir,current);
    });
    void client.currentWork?.().then(snapshot=>{
      if(!alive)return;
      for(const key of touched)delete snapshot[key];
      for(const key of Object.keys(snapshot))live.add(key);
      setWorkProgress(prev=>({...snapshot,...prev}));
    }).catch(reportError);
    return ()=>{alive=false;off();labels.dispose();};
  },[client,refreshProjectsAndRuns,reportError]);
  const projectActivities = useMemo<Record<string, ProjectActivity>>(
    () => Object.fromEntries(Object.values(sessions).map((s) => [s.path, workProgress[s.path]?'running':s.activity])),
    [sessions,workProgress],
  );
  const renderTaskControls = (id: string, extrasOnly = false) => {
    const task = liveTasks.find(t => t.task.id === id);
    const control = task?.control;
    if (!path || activity !== 'running' || !client.controlTask || !task || !control?.actions.length ||
        control.runId !== runId || control.taskId !== id) return null;
    return <TaskActions key={control.token} control={control} title={task.task.title} extrasOnly={extrasOnly}
      dispatch={command => client.controlTask!(path, active.conversationId, command)}
      accounts={() => {
        const connection = agentMeta(control.agent).connection;
        setConnectionTab(connection === 'api' && providerId(control.agent) !== 'compatible' ? 'cloud' : connection ?? 'cli');
        setActiveTab('accounts');
      }} />;
  };
  const cardTaskId = assistance.card?.participants[0]?.taskId;
  const cardControl = assistance.card?.runId === runId && assistance.card?.phase === 'waiting' &&
    assistance.card.query.kind === 'manual' ? liveTasks.find(t => t.task.id === cardTaskId)?.control : undefined;
  const taskDecision = cardTaskId && (cardControl?.phase === 'paused' || cardControl?.phase === 'blocked')
    ? { label: cardControl.phase === 'paused' ? tr("继续此项") : tr("重试此项"), extras: renderTaskControls(cardTaskId, true) }
    : undefined;
  const projectRuns = useMemo(
    () => runs.filter((r) => r.cwd === path && !r.previousProject && !r.unreadable && r.outcome),
    [runs, path],
  );
  const selectedResult = Object.hasOwn(resultSelection, draftKey) ? resultSelection[draftKey] : projectRuns[0]?.runId;
  const selectRun = (id?: string) => selectResult((prev) => ({ ...prev, [draftKey]: id }));
  const openResults = (id: string, item?: ArtifactRef) => {
    setInlineTarget(item ? { key: draftKey, item } : undefined);
    showReport(undefined);
    // The history drawer can show a run belonging to another project.
    const row = runs.find((r) => r.runId === id);
    if (activeTab === 'projects' && row?.cwd !== path) {
      if (!row || row.previousProject || row.unreadable || !projects.some((p) => p.path === row.cwd)) {
        reportError(Error(tr("请先打开这次交付所属的项目。")));
        return;
      }
      void openProjectDir(row.cwd, 'deliverables').then((workspace) => {
        if (!workspace || currentPath.current !== workspace.path) return;
        const key = workspace.path + '\0' + workspace.conversationId;
        selectResult((prev) => ({ ...prev, [key]: id }));
      });
      return;
    }
    selectRun(id);
    setActiveTab('deliverables');
  };
  const availableAgents = (configSnap?.effective.enabledAgents ?? []).filter(
    (a) => canWork(configSnap!.effective, a) && statuses.some((s) => s.id === a && s.installed && s.auth !== 'missing'),
  );
  const resultTarget = useRef({ draftKey, activeTab, selectedResult, preview, report });
  resultTarget.current = { draftKey, activeTab, selectedResult, preview, report };
  const feedback = async (draft: ArtifactFeedbackDraft, checkOnly = false, inlineRun?: string) => {
    const { item, attachment } = draft;
    const check = () => {
      const dest = resultTarget.current;
      if (
        !path ||
        currentPath.current !== path ||
        dest.draftKey !== draftKey ||
        (checkOnly ? !!item || !!draft.attachItem || dest.activeTab !== activeTab ||
          dest.preview !== preview || dest.report !== report : inlineRun ? dest.activeTab !== 'chat' || item?.runId !== inlineRun || !['candidate','snapshot'].includes(item.source) : dest.activeTab !== 'deliverables') ||
        dest.selectedResult !== selectedResult ||
        (item &&
          (item.dir !== path ||
            (item.runId && item.runId !== (inlineRun ?? selectedResult)) ||
            (item.source === 'generated' && item.conversationId !== active.conversationId)))
      )
        throw Error(tr("项目、版本或对话已切换，请重新选择成果。"));
    };
    check();
    if (item && client.listArtifacts && (item.source==='candidate' || item.source==='snapshot' || item.source==='before')) {
      const query={dir:item.dir,runId:item.runId,conversationId:item.conversationId};
      const index=await client.listArtifacts(query);
      check();
      if (!scopedArtifacts(index,query).some(row=>sameArtifact(item,row) && (!draft.attachItem || row.availability==='available')))
        throw Error(tr('工作版本已变更，请重新打开对应候选。'));
    }
    const files = attachment ? [attachment] : [];
    if (draft.attachItem && item) {
      if (!client.artifactAttachment) throw Error(tr("当前环境无法附带文件。"));
      const bytes = await client.artifactAttachment(item);
      files.push(new File([new Uint8Array(bytes)], item.name.split('/').at(-1)!));
    }
    check();
    const media = latest.current.mediaDrafts[draftKey] ?? blankMedia;
    if (media.mode !== 'chat') throw Error(tr("当前草稿处于媒体创作模式，请先保存内容或切回对话。"));
    const combined = [...media.files, ...files];
    if (files.length) validateSelection(combined, media.mode);
    const addition = feedbackText(draft, availableAgents, !!draft.attachItem && !!item);
    bringBack(addition);
    if (files.length) setMediaDrafts((prev) => ({ ...prev, [draftKey]: { ...media, files: combined } }));
    if (checkOnly) {
      inspector.close();
      setPreview(undefined);
      showReport(undefined);
    }
    setActiveTab('chat');
  };
  const checkFeedback = async (draft: ArtifactFeedbackDraft) => {
    if (preview?.work && !window.confirm(tr("这份验收反馈将附到主线草稿，不会发送给工作成员。继续吗？")))
      throw new Error(tr("已取消，反馈未写入。"));
    await feedback(draft, true);
  };
  const groups = taskGroups(liveTasks, byTask(active.requests, runId, liveTasks));
  const runningCount = activity === 'running' ? groups.running.length + groups.merging.length : 0;

  if (isElectron && !indexReady && error) return (
    <main className="app-drag h-screen flex flex-col items-center justify-center bg-canvas text-ink gap-3">
      <HubLogo className="w-12 h-12" />
      <h1 className="text-lg font-semibold">{tr("暂时无法载入工作台")}</h1>
      <p className="text-[13px] text-ink-secondary">{tr("请检查本机数据目录的权限和可用空间，然后重试。")}</p>
      <button type="button" className="app-no-drag px-4 py-2 bg-accent text-accent-ink rounded-xl cursor-pointer"
        onClick={()=>window.location.reload()}>{tr("重试")}</button>
      <details className="app-no-drag max-w-md text-xs text-ink-secondary break-all"><summary>{tr("查看详情")}</summary>{error}</details>
    </main>
  );
  if (isElectron && !indexReady) return (
    <main className="app-drag h-screen flex flex-col items-center justify-center bg-canvas text-ink gap-3" role="status">
      <HubLogo className="w-12 h-12" />
      <h1 className="text-lg font-semibold">{tr("正在准备 Agent Hub")}</h1>
      <p className="text-[13px] text-ink-secondary">{tr("正在读取项目列表…")}</p>
      <div className="h-1 w-32 rounded-full bg-hover overflow-hidden"><div className="h-full rounded-full bg-accent animate-pulse" /></div>
    </main>
  );

  return (
    <DesktopProvider client={client} initial={desktopStatus}>
    <MascotModeContext.Provider value={mascotMode}>
    <div className="h-screen w-screen overflow-hidden flex bg-canvas text-ink">
      <SourceDraftProvider>
      <ReferenceProvider dir={path} projectKey={currentProject?.projectKey} client={client}>
      <WorkbenchProvider editor={files.controls} globalSearch={globalSearch} onStudioTask={target=>{ void locateDesk(target).catch(reportError); }} dir={path} config={configSnap?.effective} leadReady={leadReady && !setupRequired} onInspect={inspectFromHeader} onTargetChange={inspector.follow} inspectOpen={!!inspection}>
      <DraftContext.Provider value={inspector.draftSlot}>
      <ActivityContext.Provider value={inspector.progress}>
      <ActionContext.Provider value={inspector.slot}>
      <UsageProvider
        key={path ?? (opening || undefined)}
        dir={path}
        name={currentProject?.name}
        busy={isRunning || isThinking}
        revision={active.revision}
        config={configSnap?.effective}
        client={client}
      >
      <SearchShortcuts actions={shortcuts}/>
      <Sidebar
        hasFileChanges={files.hasChanges}
        goalInbox={goalClient && <GoalInbox client={goalClient} onOpen={openGoal}/>}
        projectAnchor={projectAnchor}
        pins={pins}
        projectTools={configSnap && path ?
            <><MemoryButton open={() => setMemory({ dir: path })} /><UsageButton /><TeamPicker
              key={path}
              snapshot={configSnap}
              engines={configSnap.engines}
              onHubEngine={client.setHubEngine ? async (agent, enabled) => {
                const updated = await client.setHubEngine!(path, agent, enabled);
                if (currentPath.current !== path) return;
                setConfigSnap(updated);
                const request = ++detection.current;
                const members = await client.detectAgents(false, path);
                if (request === detection.current && currentPath.current === path) setStatuses(members);
              } : undefined}
              statuses={statuses}
              busy={isRunning || isThinking}
              openSignal={teamOpenSignal}
              onOpen={() => {
                setTeamHighlighted(false);
                setTeamFreshProjectPath(null);
              }}
              save={async (team) => {
                await saveTeam(team);
                dismissTeamHint(path);
              }}
            /></> : undefined}
        onSessionDock={setSessionDock}
        onPermissionChange={async (mode) => {
          if (path) await client.setPermissionMode(path, mode).catch(reportError);
        }}
        updateBlocker={files.dirty ? tr("请先保存或关闭编辑器中未保存的文件。") : updateBlocker(!!Object.keys(workProgress).length || Object.values(sessions).some(s => s.activity !== 'idle'),drafts,mediaDrafts,configDirty)
          || (assistance.dirty ? tr("还有未提交的协助回答，请先处理。") : '')}
        activeTab={activeTab}
        onSelectTab={selectPage}
        projects={projects}
        currentProject={currentProject}
        sessions={sessions}
        opening={opening}
        projectActivities={projectActivities}
        onSelectProject={(dir) => {
          if (dir === opening) return;
          if (opening && dir===path) { ++openSequence.current; setOpening(''); }
          if (dir === path) { setActiveTab('chat'); return; }
          void openProjectDir(dir, undefined, projects.find(p => p.path === dir));
        }}
        onNewProject={() => setNewProjectOpen(true)}
        onEditProject={setEditingProject}
        onOpenProjectConfig={(p) => void handleOpenProjectConfig(p)}
        onOpenProjectFinder={(p) => void client.openPath(p.path).catch(reportError)}
        onRemoveProjectRequest={(project, mode) => setDeleteTarget({ project, mode })}
        quotas={setupRequired ? [] : connectedQuotas(statuses, quotas, quotaProviders, quotaTeam)}
        quotasLoading={quotasLoading}
        onRefreshQuotas={() => void refreshQuotas(true)}
        runningCount={runningCount}
        totalCostUsd={totalCostUsd}
        theme={theme}
        onToggleTheme={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
        mascotMode={mascotMode}
        onCycleMascotMode={() => setMascotMode((m) => nextMascotMode(m))}
        isElectron={isElectron}
      />

      <div className="flex-1 min-w-0 flex flex-col h-full">
        {screenshot?.key===draftKey && path &&
          <WorkScreenshot file={screenshot.file} targets={screenshot.targets} close={()=>chooseScreenshot(undefined)}
            choose={setScreenshot}/>}
        {preview?.key===draftKey && path && currentProject &&
          <ProjectPreviewDialog key={draftKey} dir={path} title={currentProject.name} cid={active.conversationId}
            first={preview.first} pendingId={preview.pendingId} expectedHead={preview.owner?.head} candidateAttachmentsOnly={preview.work} recipient={preview.recipient} onAttach={attachPreview} onFeedback={checkFeedback}
            artifacts={messages.flatMap(m=>m.artifact?[m.artifact]:[])} close={()=>setPreview(undefined)}/>}
        {path && memory?.dir === path && currentProject &&
          <MemoryDialog dir={path} client={client} name={currentProject.name} seed={memory.text}
            busy={isRunning || isThinking} close={() => setMemory(undefined)} />}
        <TitleBar hasResult={!!(runId && delivery)}
          team={configSnap && path && (activeTab === 'chat' || activeTab === 'board') ?
            <TeamButton lead={configSnap.effective.lead} highlighted={teamHighlighted || teamFreshProjectPath === path}
              onClick={openTeam} /> : undefined}
          onPreview={path && openPreview && (activeTab==='chat'||activeTab==='board')?()=>openPreview():undefined}
          activeTab={activeTab}
          project={currentProject}
          helpLabel={shortSummary(assistance.cards)}
          helpTone={helpTone}
          onRequest={() => openRequest()}
          projectActivity={currentProject ? (projectActivities[currentProject.path] ?? 'idle') : 'idle'}
          isMock={meta?.mode === 'mock'}
          isRunning={isRunning || isThinking}
          onStopRun={() => {
            if (active.jobId) act({ type: 'stop', jobId: active.jobId });
          }}
          onOpenProjects={() => setActiveTab('projects')}
        />

        {status.notice}
        {meta?.nodeRuntime?.source === 'unavailable' && activeTab !== 'accounts' &&
          <button className="px-5 py-2 text-xs text-warn bg-warn-soft text-left cursor-pointer" onClick={()=>setActiveTab('accounts')}>
            {tr("Node.js 和 npm 未就绪，点此前往「账号」重试。已安装的独立 CLI 仍可使用。")}
          </button>}
        {single && path && activeTab==='board' &&
          <div className="app-no-drag flex shrink-0 bg-surface border-b border-line divide-x divide-line">
            {[single,...(single.others??[])].map(job=>
              <button key={job.requestId} className="flex flex-1 min-w-0 items-center gap-2 px-4 py-2 text-xs text-ink-secondary hover:bg-hover"
                title={job.title+' · '+job.message+' · '+job.requestId}
                onClick={()=>{showChat(path,job.id,true);setActiveTab('chat');}}>
                <span className="shrink-0 h-2 w-2 rounded-full bg-activity animate-pulse"/>
                <strong className="shrink-0">{agentMeta(job.member).shortName}</strong>
                <span className="truncate">{job.title} · {job.message}</span>
                <span className="ml-auto shrink-0">{single.others?.length?tr("打开"):tr("打开工作会话")} →</span>
              </button>)}
          </div>}
        {activeTab!=='chat' && firstRequest &&
          <button className={'shrink-0 mx-4 my-2 px-4 py-2.5 flex gap-2 items-center rounded-xl text-xs cursor-pointer '+helpTone}
            onClick={()=>openRequest()}>
            <span className="font-medium truncate max-w-[45%]">{requestSummary(assistance.cards)}</span>
            <span className="min-w-0 truncate opacity-80">{firstRequest.query.question}</span>
            <span className="ml-auto shrink-0">{firstRequest.phase==='interrupted'?tr("查看恢复"):tr("查看请求")} →</span>
          </button>}
        <DesktopBanner active={active} inspect={target => {
          if (target.taskId) {
            setFocusTask({path:target.path, runId:target.runId, taskId:target.taskId});
            setActiveTab('board');
          } else setActiveTab(active.activity === 'reviewing' ? 'board' : 'chat');
        }}/>
        {(error || active.saveError) && (
          <div role="alert" className="flex items-center justify-between gap-3 px-5 py-2 text-xs text-err bg-err-soft">
            <span className="break-all">{error || active.saveError}</span>
            {error && (
              <button className="shrink-0 cursor-pointer" onClick={() => setError('')}>
                {tr("关闭")}
              </button>
            )}
          </div>
        )}
        <CheckFeedback.Provider value={path ? {dir:path, client, onFeedback:checkFeedback} : undefined}>
        {path && (activeTab==='deliverables'||activeTab==='chat'||activeTab==='board') && report?.key===draftKey &&
          <ResultReview client={client} id={report.id} dir={path} close={()=>showReport(undefined)}
            changed={()=>{showReport(undefined);reloadResults(n=>n+1);status.refresh();void refreshProjectsAndRuns().catch(reportError);}}/>}
        <OpenDeliverables.Provider value={client.listArtifacts ? openResults : undefined}>
        <OpenResultPage.Provider value={path && openPreview && (activeTab==='chat'||activeTab==='board')
          ?(name,pendingId)=>setPreview({key:draftKey,first:'project/'+name,pendingId}):undefined}>
        <div className="flex-1 min-h-0 flex overflow-hidden relative" data-content-lane="">
        <main className="flex-1 min-w-0 min-h-0 overflow-hidden bg-canvas">
          {activeTab==='chat' && !path && opening && <OpeningProject key={opening} dir={opening} openingInput={openingInput}
            project={projects.find(p=>p.path===opening)} client={client} runtimeReady={!!meta}
            cancel={()=>{++openSequence.current;setOpening('');setInitialized(true);}}
            value={cid=>drafts[opening+'\0'+cid]}
            update={(cid,text)=>{
              const key=opening+'\0'+cid;
              if (!transfers.current.has(key)) showChat(opening);
              transfers.current.add(key);
              setDrafts(prev=>({...prev,[key]:text}));
            }}/> }
          {activeTab === 'chat' && configSnap && !path && !opening && (
            <FirstProject agents={configSnap.effective.enabledAgents} create={()=>setNewProjectOpen(true)}
              connect={setupRequired ? ()=>setGuide(true) : undefined}
              sample={client.createStarter && !guide && !newProjectOpen ? ()=>openSample() : undefined}/>
          )}
          {activeTab === 'chat' && configSnap && path ? (
            <InlineContext.Provider value={{dir:path, inspecting:inspection?.target.runId, conversationId:active.conversationId, client, agents:availableAgents,
              open:openResults, feedback:(id,draft)=>feedback(draft,false,id)}}>
            <ChatWithMembers sessionDock={sessionDock} key={draftKey} client={consultationClient} dir={path} workspace={active}
              statuses={statuses} onBringBack={bringBack} onBoard={()=>setActiveTab('board')}
              work={workClient?{dir:path,client:workClient,workspace:active,statuses,
                focus:chatFocus?.path===path && chatFocus.work?chatFocus:undefined,
                onReview:id=>showReport({key:draftKey,id}),
                onPreview:client.projectPreviews?id=>setPreview({key:draftKey,pendingId:id,work:true}):undefined,
                evidence,onClearEvidence:file=>setEvidence(previous=>previous?.file===file?undefined:previous),
                onConsultDraft:consultationClient?reviewDraft:undefined,onLeadDraft:bringBack,
                onAssistance:requestId=>{
                  if(!requestId)return setError(tr('该成员的协助请求已结束或尚未就绪。'));
                  const card=assistance.cards.find(c=>c.repairId===requestId);
                  if(!card)return setError(tr("该成员的协助请求已结束或尚未就绪。"));
                  openRequest(card.id);
                }}:undefined}
              focus={chatFocus?.path===path&&!chatFocus.work?chatFocus:undefined}>
            <CoordinationContext.Provider value={coordinationClient?{
              client:coordinationClient,roster:consultationClient,resultVersion,dir:path,conversationId:active.conversationId,
              onLeadDraft:bringBack,
              locate:messageId=>setTarget({conversationId:active.conversationId,messageId}),
              onOpenWork:id=>{showChat(path,id,true);setActiveTab('chat');},
              onConsultDraft:reviewDraft,
              onReview:id=>showReport({key:draftKey,id}),
              onPreview:id=>setPreview({key:draftKey,pendingId:id,work:true}),
              onAssistance:requestId=>{
                const card=assistance.cards.find(c=>c.repairId===requestId);
                if(!card)return setError('该成员的协助请求已结束或尚未就绪。');
                openRequest(card.id);
              }
            }:undefined}>
            <ChatView draftProjectKey={currentProject?.projectKey} openingInput={openingInput}
              starter={sample && currentProject?.projectKey===sample.projectKey ? {
                isGit:currentProject.gitState ? sample.isGit : currentProject.isGit,
                gitTimedOut:sample.gitTimedOut,
                suggested:!setupRequired && verifiedAgent && configSnap.effective.lead!==verifiedAgent &&
                  supportsRole(verifiedAgent,'lead') && !configSnap.team && !configSnap.projectRaw &&
                  configSnap.effective.enabledAgents.includes(verifiedAgent) &&
                  statuses.some(s=>s.id===verifiedAgent && !s.disabled && s.installed && s.auth!=='missing') ?
                  {name:agentMeta(verifiedAgent).shortName,choose:async()=>{
                    try { await saveTeam({...projectSettings(configSnap),lead:verifiedAgent}); }
                    catch(err){reportError(err);}
                  }} : undefined,
                preview:client.projectPreviews ? ()=>setPreview({key:draftKey,first:'project/index.html'}) : undefined,
                edit:files.controls ? ()=>files.controls?.open({path:'styles.css'}) : undefined,
                dismiss:()=>{setSample(undefined);rememberSample();},
              } : undefined}
              activeCreator={active.activity === 'thinking' && active.activeAgent && active.phase && !active.messages.at(-1)?.direct
                ? { member: active.activeAgent, phase: active.phase } : undefined}
              onInspect={client.listArtifacts ? inspectLead : undefined}
              progress={active.jobId && (activity==='running'||activity==='reviewing') ?
                <LiveActivity renderTaskControls={renderTaskControls} onRequest={openRequest} key={active.jobId} state={active} config={configSnap.effective}
                  openBoard={()=>setActiveTab('board')}/> : undefined}
              onRemember={(text) => setMemory({ dir: path, text })}
              assistance={assistance.card ? <AssistancePanel ui={assistance} taskDecision={taskDecision}
                full={active.permissionMode==='full'} recoverable={!!active.runMode}/> : undefined}
              onPreview={openPreview}
              key={draftKey}
              dir={path}
              draft={mediaDrafts[draftKey] ?? blankMedia}
              setMedia={(value) => setMediaDrafts((prev) => ({ ...prev, [draftKey]: value }))}
              input={drafts[draftKey] ?? ''}
              setInput={(value) => {
                if(value && saveNewLeadDrafts())transfers.current.add(draftKey);
                setDrafts((prev) => ({ ...prev, [draftKey]: value }));
              }}
              conversation={{
                id: active.conversationId,
                title: conversationTitle(active),
                busy: isThinking || isRunning || !!single,
                canCreate: !!(messages.length || active.conversationTitle || runId),
                list: listConversations,
                select: (row) => {
                  setTarget(row.matchId ? { conversationId: row.id, messageId: row.matchId } : undefined);
                  if (row.id !== active.conversationId)
                    act({
                      type: 'switch-conversation',
                      from: active.conversationId,
                      id: row.id,
                      hasDraft: !!drafts[draftKey] || !!mediaDrafts[draftKey]?.files.length,
                    });
                },
                create: () => act({ type: 'reset', from: active.conversationId }),
                rename: (title) => act({ type: 'rename-conversation', from: active.conversationId, title }),
              }}
              target={target?.conversationId === active.conversationId ? target : undefined}
              onLocated={() => setTarget(undefined)}
              messages={messages}
              config={configSnap.effective}
              catalogs={catalogs}
              statuses={statuses}
              leadReady={leadReady&&!setupRequired}
              checkingTeam={teamProbe !== undefined && teamProbe === detection.current}
              setupRequired={setupRequired}
              leadError={leadError}
              isThinking={isThinking}
              isRunning={isRunning||!!single}
              meetingEnabled={meetingEnabled}
              onToggleMeeting={() => act({ type: 'toggle-meeting' })}
              onUpdateAgent={handleUpdateAgentModel}
              onSend={(text, media) => handleSend(text, undefined, media)}
              onDirect={active.permissionMode === 'full' ? (text) => handleSend(text, undefined, undefined, true) : undefined}
              signals={routing?.path === path ? routing?.signals : undefined}
              planIsolation={routing?.path === path ? routing?.signals.isolation : undefined}
              liveTasks={liveTasks}
              onAdaptive={
                isElectron ? (messageId, enabled) => act({ type: 'adaptive', messageId, enabled }) : undefined
              }
              onAssign={(messageId, taskId, agent) => act({ type: 'assign', messageId, taskId, agent })}
              onExecutePlan={(id) => handleExecutePlan(id)}
              onRevisePlan={(id, fb) => handleSend(tr("请根据我的意见修改计划：{0}", fb), id)}
              onCancelPlan={(id) => act({ type: 'cancel-plan', messageId: id })}
              onOpenBoard={() => setActiveTab('board')}
              onOpenAccounts={() => client.testAgent ? setGuide(true) : setActiveTab('accounts')}
              onOpenTeam={openTeam}
              showTeamHint={!dismissedTeamHints[path]}
              onDismissTeamHint={() => dismissTeamHint(path)}
              onHighlightTeam={setTeamHighlighted}
            />
            </CoordinationContext.Provider>
            </ChatWithMembers>
            </InlineContext.Provider>
          ) : null}

          {activeTab === 'board' ? (
            <div className="h-full flex flex-col min-h-0">
            <div className="flex flex-wrap gap-2 empty:hidden shrink-0 p-3 max-h-[25vh] overflow-auto" aria-label={tr("其他项目动态")}>
              {projects.map(project=>{
                const ws=sessions[project.path];
                const work=workProgress[project.path];
                if(project.path===path || (!work && (!ws || (ws.activity==='idle' && !ws.requests?.length))))return null;
                return <button key={project.path} type="button" className="inline-flex gap-2 px-3 py-1.5 rounded-lg bg-hover text-xs cursor-pointer hover:bg-active min-w-0"
                  onClick={()=>void openProjectDir(project.path,ws?.requests?.length||work?'chat':'board',project).then(opened=>{
                    if(work && opened && !ws?.requests?.length && currentPath.current===project.path)showChat(project.path,work.id,true);
                  })}>
                  <span className="font-medium truncate">{project.name}</span>
                  <span className={ws?.requests?.length?'text-warn':'text-activity truncate'}>{ws?.requests?.length ? ws.requests.length+tr(" 项待处理"):work?.title||ws?.phase||tr("正在工作")}</span>
                </button>;
              })}
            </div>
            <div className="flex-1 min-h-0">
            <BoardView
              emptyStudio={path && <TeamStudio workspace={active} progress={single} onOpen={target=>{
                if (target.kind==='work') showChat(path,target.id,true);
                setActiveTab('chat');
              }}/>}
              onInspect={runId && delivery && client.listArtifacts ? tab=>inspectLead(runId,tab,delivery.comparison?.head) : undefined}
              renderTaskControls={renderTaskControls}
              focusTask={focusTask?.path === path && focusTask?.runId === (runId ?? undefined) ? focusTask : undefined}
              requests={active.requests}
              onRequest={openRequest}
              key={draftKey+'-'+runId}
              runId={runId}
              mode={runMode}
              planTitle={runTitle}
              planReviews={active.planReviews}
              warnings={runWarnings}
              phase={phase}
              delivery={delivery}
              tasks={liveTasks}
              isRunning={isRunning}
              review={lastReview}
              reviewer={lastReviewer ?? configSnap?.effective.reviewer ?? DEFAULT_REVIEWER}
              onRetry={isElectron && !isThinking ? handleRetry : undefined}
              onGoChat={() => setActiveTab('chat')}
            />
            </div></div>
          ) : null}

          {activeTab==='deliverables' && (path && client.listArtifacts ? (
            <DeliverablesView key={draftKey+'-'+resultVersion} dir={path} conversationId={active.conversationId}
              runs={projectRuns} initialRunId={selectedResult} onSelectRun={id=>{setInlineTarget(undefined);selectRun(id);}}
              initialArtifact={inlineTarget?.key===draftKey && inlineTarget.item.runId===selectedResult ? inlineTarget.item : undefined}
              assets={messages.flatMap(m=>m.artifact?[m.artifact]:[])}
              client={client} agents={availableAgents} onFeedback={feedback}
              onPreview={item=>{
                if(item && !['current','candidate','generated'].includes(item.source))return;
                setPreview({key:draftKey,first:item?.source==='generated'?item.assetId:item?'project/'+item.name:undefined,
                  pendingId:item?.source==='candidate'?item.runId:undefined});
              }}
              onReview={id=>showReport({key:draftKey,id})}/>
          ) : <div className="grid place-content-center h-full gap-3 text-sm text-ink-muted text-center">
            {client.listArtifacts?tr("选择项目，查看交付成果。"):tr("请在桌面版查看本地交付成果。")}
            <button className="text-ink hover:underline cursor-pointer" onClick={()=>setActiveTab('projects')}>{tr("打开项目")}</button>
          </div>)}

          {activeTab === 'projects' ? (
            <ProjectsView client={client} globalSearch={client.workspaceSearch ? {open:openSearchHit} : undefined}
              position={projectListPosition}
              pins={pins}
              projects={projects}
              currentProject={currentProject}
              projectActivities={projectActivities}
              sessions={sessions}
              runs={runs}
              opening={opening}
              onRefresh={async () => { status.refresh(); await refreshProjectsAndRuns(); }}
              onOpenProject={async (dir) => { await openProjectDir(dir, undefined, projects.find(p => p.path === dir)); }}
              onPickFolder={async () => {
                const dir = await client.pickFolder();
                if (dir) await openProjectDir(dir);
              }}
              onOpenNewProject={() => setNewProjectOpen(true)}
              onEditProject={setEditingProject}
              onOpenProjectConfig={(p) => void handleOpenProjectConfig(p)}
              onRemoveProjectRequest={(project, mode) => setDeleteTarget({ project, mode })}
              onRetry={handleRetry}
              onRecover={(detail) => {
                if (detail.meta.cwd !== path) return;
                const request = active.requests?.find(c=>c.phase==='interrupted' && c.runId===detail.meta.runId);
                if (request) openRequest(request.id);
                else handleExecutePlan('', detail.meta.runId);
              }}
              readRunLog={client.readRunLog}
              onLoadRunDetail={(id) => client.getRunDetail(id)}
              onOpenPath={(target) => void client.openPath(target).catch(reportError)}
              isElectron={isElectron}
            />
          ) : null}

          {activeTab === 'accounts' ? (
            <AccountsView
              config={configSnap?.effective}
              dir={path}
              client={client}
              tab={connectionTab}
              choose={setConnectionTab}
              onInvalidate={(agent) => {
                if (currentPath.current !== path) return;
                ++detection.current;
                setStatuses(prev => {
                  const match = (s: AgentSnapshot) => providerId(s.id) === providerId(agent) &&
                    (s.pingPassed !== undefined || !!s.pingTarget || !!s.pingModel);
                  return prev.some(match) ? prev.map(s => match(s)
                    ? { ...s, pingPassed: undefined, pingTarget: undefined, pingModel: undefined } : s) : prev;
                });
                setVerifiedAgent(prev => prev && providerId(prev) === providerId(agent) ? undefined : prev);
              }}
              onVerified={(agent) => {
                if (currentPath.current !== path) return;
                finishSetup(agent);
                if (setupRequired && !path) setNewProjectOpen(true);
              }}
              key={path}
              statuses={statuses}
              meta={meta}
              onGuide={client.testAgent?()=>setGuide(true):undefined}
              onDetect={handleDetectAgents}
              onRetryNode={retryRuntime}
              onInstall={(a: AgentId) => client.launchInstall(a, path)}
              onLogin={(a: AgentId) => client.launchLogin(a, path)}
            />
          ) : null}

          {activeTab === 'config' && configSnap ? (
            <ConfigView onDirty={setConfigDirty} key={path+'-'+configScope} initialScope={configScope}
              reviewTrust={path && client.reviewConfig ? async(fingerprint)=>{
                const next=await client.reviewConfig!(path,fingerprint);
                if(currentPath.current!==path)return;
                setConfigSnap(next);
                await openProjectDir(path,'config');
              }:undefined} snapshot={configSnap} currentProject={currentProject} onSave={handleSaveConfig} />
          ) : null}
        </main>
        {files.pane}
        {path && inspection && preview?.key!==draftKey && report?.key!==draftKey &&
          <Inspector projectKey={currentProject?.projectKey} progressDock={inspector.progressDock}
            leadProgress={inspection.target.kind==='lead' && (
              <div className="p-4 space-y-3">
                <strong>{isThinking?tr("负责人正在思考"):isRunning?tr("正在执行任务"):single?tr("成员正在工作"):tr("本次工作已结束")}</strong>
                {active.phase && <p>{active.phase}</p>}
                {active.liveTasks.filter(t=>t.status==="running").map(t=><p key={t.task.id}>{t.task.title}{tr(" · 执行中")}</p>)}
                {single && [single,...(single.others??[])].map(job=>
                  <button type="button" className="block text-left underline cursor-pointer" key={job.id}
                    onClick={()=>{inspector.close();showChat(path,job.id,true);}}>{job.title} · {job.message}</button>)}
                <button className="block underline cursor-pointer" onClick={()=>{inspector.close();setActiveTab('board');}}>{tr("打开总览")}</button>
              </div>
            )}
            projectStatus={status.changes} refreshStatus={status.refresh} key={inspection.number} client={client} target={inspection.target} close={inspector.close} dock={inspector.dock} draftDock={inspector.draftDock} leadDraft={text=>{bringBack(text);setActiveTab('chat');}}
            review={id=>showReport({key:draftKey,id})}
            changed={()=>{inspector.close();reloadResults(n=>n+1);status.refresh();void refreshProjectsAndRuns().catch(reportError);}}
            history={(id,item)=>{
              if(id)openResults(id,item);
              else {
                setInlineTarget(undefined);
                selectRun(undefined);
                setActiveTab('deliverables');
              }
            }}
            preview={(id,item)=>setPreview({key:draftKey,pendingId:id,first:item?'project/'+item.name:undefined,
              work:inspection.target.kind==='work',
              recipient:inspection.target.kind==='work' && !inspection.target.group && inspection.target.candidateId===id &&
                inspector.active.current?.id===inspection.target.id && inspector.active.current?.head===inspection.target.head ?
                  (inspector.active.current as WorkbenchTarget).recipient : undefined,
              owner:inspection.target.kind==='work' && inspection.target.head && inspection.target.candidateId===id &&
                !inspection.target.group ? {id:inspection.target.id,head:inspection.target.head}:undefined})}/>}
        </div>
        </OpenResultPage.Provider>
        </OpenDeliverables.Provider>
        </CheckFeedback.Provider>
      </div>
      {guide && configSnap && <GuidedSetup key={path} client={client} meta={meta ?? undefined} dir={path}
        firstRun={setupRequired} scanning={scanning} config={configSnap.effective}
        environment={revision=><SetupReadiness revision={revision} client={client} node={meta?.nodeRuntime} scanning={scanning}
          probeFailed={probeFailed} retry={retryRuntime}/>}
        initialAgent={setupRequired ? intro.selection : undefined}
        onSelectAgent={id=>{if(setupRequired && isProvider(id)) saveIntro({...intro,selection:id});}}
        onSample={!path && client.createStarter ? openSample : undefined}
        onOpenExisting={setupRequired && !path ? async () => {
          const request = openSequence.current;
          const dir = await client.pickFolder();
          if (!dir || !guideVisible.current || currentPath.current || request !== openSequence.current) return;
          const opened = await openProjectDir(dir, 'chat');
          if (!guideVisible.current || request + 1 !== openSequence.current) return;
          if (!opened) throw new Error('open');
          if (opened.path === currentPath.current) deferSetup();
        } : undefined}
        connections={(tab) => {
          deferSetup();
          setConnectionTab(tab);
          setActiveTab('accounts');
        }}
        enabled={path && sample?.projectKey!==currentProject?.projectKey
          ? configSnap.effective.enabledAgents.filter(id=>!agentMeta(id).connection)
          : [...new Set<AgentId>([...configSnap.effective.enabledAgents.filter(id=>!agentMeta(id).connection),...nativeIds])]}
        preferred={verifiedAgent ?? configSnap.effective.lead} statuses={statuses}
        refresh={handleDetectAgents}
        dismiss={()=>{deferSetup(); if(setupRequired)setActiveTab('accounts');}}
        finish={(agent) => {
          finishSetup(agent);
          setGuide(false);
          if(path)setActiveTab('chat');
          else{setActiveTab('projects');setNewProjectOpen(true);}
        }}
      />}
      </UsageProvider>
      </ActionContext.Provider>
      </ActivityContext.Provider>
      </DraftContext.Provider>
      </WorkbenchProvider>
      </ReferenceProvider>
      </SourceDraftProvider>
      {newTaskOpen && <NewTaskDialog projects={projects} sessions={sessions} close={()=>setNewTaskOpen(false)}
        create={()=>{setNewTaskOpen(false);setNewProjectOpen(true);}}
        pick={async dir=>{
          setNewTaskOpen(false);
          const ws=await openProjectDir(dir,'chat');
          if (!ws || currentPath.current!==ws.path) return;
          if (ws.activity!=='idle'||ws.requests?.length) return setError(tr("请先处理当前项目中的任务。"));
          if (ws.messages.length || ws.conversationTitle || ws.runId)
            await client.workspaceAction(ws.path,{type:'reset',from:ws.conversationId}).catch(reportError);
        }}/>}
      <NewProjectModal
        open={newProjectOpen}
        statuses={newAccounts}
        defaults={configSnap?.globalEffective}
        verifiedAgent={verifiedAgent}
        firstProject={!path && !projects.length}
        onSample={client.createStarter ? openSample : undefined}
        gitAvailable={projectGit}
        onManageAgents={() => { setNewProjectOpen(false); setActiveTab('accounts'); }}
        defaultProjectsDir={meta?.projectsDir}
        onClose={() => setNewProjectOpen(false)}
        onPickFolder={() => client.pickFolder()}
        onSubmit={async (input, team, fallback) => {
          const created = await client.createProject(input, team);
          if (created.setupError) return { createdDir: created.path, message: created.setupError };
          resetTeamHint(created.path);
          await openProjectDir(created.path, undefined, undefined, fallback);
        }}
      />

      <EditProjectModal
        project={editingProject}
        onClose={() => setEditingProject(null)}
        onSave={handleEditProjectSave}
      />

      <DeleteProjectModal
        target={deleteTarget}
        isWorking={!!deleteTarget && (projectActivities[deleteTarget.project.path] ?? 'idle') !== 'idle'}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleDeleteProjectConfirm}
      />
    </div>
    </MascotModeContext.Provider>
    </DesktopProvider>
  );
}
