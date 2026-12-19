import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getHubClient, isElectronRuntime } from './services';
import { assignAgentPreview, availableAgentSet, groupPlanWaves } from './shared/routing';
import type {
  AgentId,
  AgentModelCatalog,
  AgentQuota,
  AgentSnapshot,
  ChatMessage,
  ConfigSnapshot,
  DesktopMeta,
  Delivery,
  HistoricalRun,
  HubEvent,
  IsolationMode,
  LiveTaskRecord,
  MeetingEvent,
  NavTab,
  PersistedWorkspace,
  Plan,
  ProjectActivity,
  ProjectEntry,
  UpdateProjectInput,
} from './shared/types';
import { AccountsView } from './components/AccountsView';
import { BoardView } from './components/BoardView';
import { ChatView } from './components/ChatView';
import { ConfigView } from './components/ConfigView';
import { NewProjectModal } from './components/NewProjectModal';
import { DeleteProjectModal, EditProjectModal } from './components/ProjectModals';
import { ProjectsView } from './components/ProjectsView';
import { Sidebar } from './components/Sidebar';
import { TitleBar } from './components/TitleBar';

interface WorkspaceSnapshot {
  messages: ChatMessage[];
  meetingEnabled: boolean;
  runId: string | null;
  runMode: IsolationMode | null;
  runStartSha?: string;
  runTitle?: string;
  runWarnings: string[];
  liveTasks: LiveTaskRecord[];
  delivery?: Delivery;
  lastReview?: string;
  lastReviewer?: AgentId;
}

function uid(prefix: string) {
  return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2, 7)}`;
}

export function App() {
  const client = useMemo(() => getHubClient(), []);
  const isElectron = isElectronRuntime();

  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    const saved = localStorage.getItem('agent-hub-theme');
    if (saved === 'light' || saved === 'dark') return saved;
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  });

  const [activeTab, setActiveTab] = useState<NavTab>('chat');
  const [meta, setMeta] = useState<DesktopMeta | null>(null);
  const [projects, setProjects] = useState<ProjectEntry[]>([]);
  const [currentProject, setCurrentProject] = useState<ProjectEntry | null>(null);
  const [statuses, setStatuses] = useState<AgentSnapshot[]>([]);
  const [catalogs, setCatalogs] = useState<AgentModelCatalog[]>([]);
  const [quotas, setQuotas] = useState<AgentQuota[]>([]);
  const [quotasLoading, setQuotasLoading] = useState(false);
  const [configSnap, setConfigSnap] = useState<ConfigSnapshot | null>(null);
  const [runs, setRuns] = useState<HistoricalRun[]>([]);
  const [leadReady, setLeadReady] = useState(true);
  const [leadError, setLeadError] = useState<string | undefined>();
  const [totalCostUsd, setTotalCostUsd] = useState(0);

  // Conversation & per-project workspace state
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [isThinking, setIsThinking] = useState(false);
  const [meetingEnabled, setMeetingEnabled] = useState(true);
  const [newProjectOpen, setNewProjectOpen] = useState(false);
  const [editingProject, setEditingProject] = useState<ProjectEntry | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{ project: ProjectEntry; mode: 'remove' | 'trash' } | null>(null);
  const [activeJobPath, setActiveJobPath] = useState<string | null>(null);
  const [activeJobKind, setActiveJobKind] = useState<ProjectActivity>('idle');
  const activeMeetingIdRef = useRef<string | null>(null);
  const workspaceMapRef = useRef<Record<string, WorkspaceSnapshot>>({});
  const currentProjectPathRef = useRef<string | null>(null);
  const loadedWorkspacePathRef = useRef<string | null>(null);

  // Live board state
  const [isRunning, setIsRunning] = useState(false);
  const [delivery, setDelivery] = useState<Delivery>();
  const [phase, setPhase] = useState('');
  const [runId, setRunId] = useState<string | null>(null);
  const [runMode, setRunMode] = useState<IsolationMode | null>(null);
  const [runStartSha, setRunStartSha] = useState<string | undefined>();
  const [runTitle, setRunTitle] = useState<string | undefined>();
  const [runWarnings, setRunWarnings] = useState<string[]>([]);
  const [liveTasks, setLiveTasks] = useState<LiveTaskRecord[]>([]);
  const [lastReview, setLastReview] = useState<string | undefined>();
  const [lastReviewer, setLastReviewer] = useState<AgentId | undefined>();

  const pendingBoard = useRef<{ tasks: LiveTaskRecord[]; title: string } | null>(null);
  const initDone = useRef(false);

  // Apply theme to <html>
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('agent-hub-theme', theme);
  }, [theme]);

  // Keyboard shortcuts Cmd+1..5
  useEffect(() => {
    const tabs: NavTab[] = ['chat', 'board', 'projects', 'accounts', 'config'];
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key >= '1' && e.key <= '5') {
        const target = tabs[Number(e.key) - 1];
        if (target) {
          e.preventDefault();
          setActiveTab(target);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const refreshQuotas = useCallback(
    async (force = false) => {
      setQuotasLoading(true);
      try {
        const next = await client.getQuotas(force);
        setQuotas(next);
      } finally {
        setQuotasLoading(false);
      }
    },
    [client],
  );

  // Keep the usage panel live: poll every 60s when visible and whenever the window regains focus.
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (!document.hidden) void refreshQuotas();
    }, 60_000);
    const onFocus = () => void refreshQuotas();
    window.addEventListener('focus', onFocus);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [refreshQuotas]);

  const refreshProjectsAndRuns = useCallback(async () => {
    const [p, r] = await Promise.all([client.listProjects(), client.listRuns()]);
    setProjects(p);
    setRuns(r);
    return p;
  }, [client]);

  const openProjectDir = useCallback(
    async (dir: string, switchToChat = false) => {
      if (isRunning || isThinking) {
        window.alert('当前任务尚未结束，请在完成或停止后切换项目。');
        return;
      }
      // Save outgoing project's conversation & board state so switching left sidebar projects never loses context.
      const prevPath = currentProjectPathRef.current;
      if (prevPath && prevPath !== dir) {
        workspaceMapRef.current[prevPath] = {
          messages,
          meetingEnabled,
          runId,
          runMode,
          runStartSha,
          runTitle,
          runWarnings,
          liveTasks,
          delivery,
          lastReview,
          lastReviewer,
        };
      }

      const res = await client.openProject(dir);
      currentProjectPathRef.current = res.project.path;
      setCurrentProject(res.project);
      setStatuses(res.statuses);
      setConfigSnap(res.config);
      setLeadReady(res.leadReady);
      setLeadError(res.leadError);
      setTotalCostUsd(res.totalCostUsd);

      if (prevPath !== res.project.path) {
        let saved: WorkspaceSnapshot | PersistedWorkspace | null | undefined =
          workspaceMapRef.current[res.project.path];
        if (!saved) {
          saved = await client.loadWorkspace(res.project.path);
          if (saved) workspaceMapRef.current[res.project.path] = saved;
        }
        setMessages(saved?.messages ?? []);
        setMeetingEnabled(saved?.meetingEnabled ?? true);
        setRunId(saved?.runId ?? null);
        setRunMode(saved?.runMode ?? null);
        setRunStartSha(saved?.runStartSha);
        setRunTitle(saved?.runTitle);
        setRunWarnings(saved?.runWarnings ?? []);
        setLiveTasks(saved?.liveTasks ?? []);
        setDelivery(saved?.delivery);
        setLastReview(saved?.lastReview);
        setLastReviewer(saved?.lastReviewer);
        activeMeetingIdRef.current = null;
        loadedWorkspacePathRef.current = res.project.path;
      }

      await refreshProjectsAndRuns();
      if (switchToChat) setActiveTab('chat');
    },
    [
      client,
      delivery,
      isRunning,
      isThinking,
      lastReview,
      lastReviewer,
      liveTasks,
      meetingEnabled,
      messages,
      refreshProjectsAndRuns,
      runId,
      runMode,
      runStartSha,
      runTitle,
      runWarnings,
    ],
  );

  // Initial load
  useEffect(() => {
    if (initDone.current) return;
    initDone.current = true;
    void (async () => {
      const [m, projs, rns, cfg, models] = await Promise.all([
        client.getMeta(),
        client.listProjects(),
        client.listRuns(),
        client.getConfig(),
        client.listModels(),
      ]);
      setMeta(m);
      setProjects(projs);
      setRuns(rns);
      setConfigSnap(cfg);
      setCatalogs(models);
      void refreshQuotas();

      if (projs.length > 0) {
        try {
          await openProjectDir(projs[0]!.path, false);
        } catch {
          const detected = await client.detectAgents(false);
          setStatuses(detected);
        }
      } else {
        const detected = await client.detectAgents(false);
        setStatuses(detected);
      }
    })();
  }, [client, openProjectDir, refreshQuotas]);

  // Subscribe to HubEvent stream
  useEffect(() => {
    const unsubscribe = client.onHubEvent((event: HubEvent) => {
      switch (event.type) {
        case 'run-start':
          if (pendingBoard.current) {
            setLiveTasks(pendingBoard.current.tasks);
            setRunTitle(pendingBoard.current.title);
            pendingBoard.current = null;
          }
          setDelivery(undefined);
          setPhase('检查工作区');
          setLastReview(undefined);
          setLastReviewer(undefined);
          setActiveTab('board');
          setRunId(event.runId);
          setRunMode(event.mode);
          setRunStartSha(event.startSha);
          setRunWarnings([]);
          break;
        case 'progress':
          setPhase(event.message);
          break;
        case 'warn':
          setRunWarnings((prev) => [...prev, event.message]);
          break;
        case 'task-start':
          setLiveTasks((prev) =>
            prev.map((rec) =>
              rec.task.id === event.taskId
                ? {
                    ...rec,
                    agent: event.agent,
                    reason: event.reason,
                    status: 'running',
                    startedAt: Date.now(),
                  }
                : rec,
            ),
          );
          break;
        case 'task-output':
          setLiveTasks((prev) =>
            prev.map((rec) =>
              rec.task.id === event.taskId
                ? { ...rec, output: rec.output + event.chunk }
                : rec,
            ),
          );
          break;
        case 'task-handoff':
          setLiveTasks((prev) =>
            prev.map((rec) =>
              rec.task.id === event.taskId
                ? {
                    ...rec,
                    agent: event.toAgent,
                    reason: `${event.fromAgent} → ${event.toAgent}（额度交接）`,
                    handoffHistory: [
                      ...(rec.handoffHistory ?? []),
                      {
                        fromAgent: event.fromAgent,
                        toAgent: event.toAgent,
                        reason: event.reason,
                        partialFiles: event.partialFiles,
                      },
                    ],
                    output:
                      rec.output +
                      `\n[handoff] ${event.fromAgent} 额度不足，已自动交接给 ${event.toAgent} 继续（保留已改动文件：${
                        event.partialFiles.join(', ') || '无'
                      }）\n`,
                  }
                : rec,
            ),
          );
          setMessages((prev) => [
            ...prev,
            {
              id: uid('handoff'),
              role: 'system',
              content: `任务 ${event.taskId}：${event.fromAgent} 额度不足，已交接给 ${event.toAgent} 接力继续`,
              timestamp: new Date().toISOString(),
            },
          ]);
          break;
        case 'task-done':
          setLiveTasks((prev) =>
            prev.map((rec) =>
              rec.task.id === event.result.task.id
                ? {
                    ...rec,
                    agent: event.result.agent,
                    status: event.result.status,
                    durationMs: event.result.durationMs,
                    filesChanged: event.result.filesChanged,
                    error: event.result.error,
                    text: event.result.text,
                    keptBranch: event.result.keptBranch,
                    keptWorktree: event.result.keptWorktree,
                    check: event.result.check,
                    handoffHistory: event.result.handoffHistory ?? rec.handoffHistory,
                  }
                : rec,
            ),
          );
          break;
        case 'merge':
          setLiveTasks((prev) =>
            prev.map((rec) =>
              rec.task.id === event.taskId
                ? { ...rec, mergeOk: event.ok, mergeDetail: event.detail }
                : rec,
            ),
          );
          break;
        case 'run-done':
          setDelivery(event.result.delivery);
          setPhase('正在整理总结');
          setActiveJobKind('reviewing');
          setLiveTasks(prev => prev.map(rec => {
            const r = event.result.results.find(t => t.task.id === rec.task.id);
            return r ? { ...rec, ...r } : rec;
          }));
          break;
        default:
          break;
      }
    });
    return unsubscribe;
  }, [client]);

  // Subscribe to kickoff meeting stream
  useEffect(() => {
    const unsubscribe = client.onMeetingEvent((event: MeetingEvent) => {
      switch (event.type) {
        case 'meeting-start': {
          const id = uid('meeting');
          activeMeetingIdRef.current = id;
          setActiveJobKind('meeting');
          setMessages((prev) => [
            ...prev,
            {
              id,
              role: 'meeting',
              content: '',
              timestamp: new Date().toISOString(),
              meetingLive: {
                goal: event.goal,
                participants: event.participants,
                speaking: [],
                synthesizing: false,
                entries: [],
              },
            },
          ]);
          break;
        }
        case 'meeting-speaker-start': {
          const mid = activeMeetingIdRef.current;
          if (!mid) break;
          setMessages((prev) =>
            prev.map((m) =>
              m.id === mid && m.meetingLive
                ? {
                    ...m,
                    meetingLive: {
                      ...m.meetingLive,
                      speaking: [...new Set([...m.meetingLive.speaking, event.agent])],
                    },
                  }
                : m,
            ),
          );
          break;
        }
        case 'meeting-speaker-done': {
          const mid = activeMeetingIdRef.current;
          if (!mid) break;
          setMessages((prev) =>
            prev.map((m) =>
              m.id === mid && m.meetingLive
                ? {
                    ...m,
                    meetingLive: {
                      ...m.meetingLive,
                      speaking: m.meetingLive.speaking.filter((a) => a !== event.entry.agent),
                      entries: [
                        ...m.meetingLive.entries.filter((e) => e.agent !== event.entry.agent),
                        event.entry,
                      ],
                    },
                  }
                : m,
            ),
          );
          break;
        }
        case 'meeting-synthesizing': {
          const mid = activeMeetingIdRef.current;
          if (!mid) break;
          setMessages((prev) =>
            prev.map((m) =>
              m.id === mid && m.meetingLive
                ? { ...m, meetingLive: { ...m.meetingLive, synthesizing: true } }
                : m,
            ),
          );
          break;
        }
        case 'meeting-done': {
          const mid = activeMeetingIdRef.current;
          activeMeetingIdRef.current = null;
          if (!mid) break;
          setMessages((prev) =>
            prev.map((m) =>
              m.id === mid
                ? { ...m, meeting: event.result, meetingLive: undefined }
                : m,
            ),
          );
          break;
        }
      }
    });
    return unsubscribe;
  }, [client]);

  const handleSend = useCallback(
    async (text: string, opts?: { forceSkipMeeting?: boolean }) => {
      const userMsg: ChatMessage = {
        id: uid('user'),
        role: 'user',
        content: text,
        timestamp: new Date().toISOString(),
      };
      setMessages((prev) => [...prev, userMsg]);
      setIsThinking(true);
      setActiveJobPath(currentProjectPathRef.current);
      setActiveJobKind('thinking');
      const shouldMeet = meetingEnabled && !opts?.forceSkipMeeting;
      try {
        const turn = await client.chat(text, { meeting: shouldMeet });
        setTotalCostUsd(turn.totalCostUsd);
        // After the kickoff meeting completes once, turn auto-meeting off so minor follow-ups stay fast.
        if (turn.meeting) {
          setMeetingEnabled(false);
        }
        setMessages((prev) => {
          const next = [...prev];
          if (turn.handoff) {
            next.push({
              id: uid('lead-handoff'),
              role: 'system',
              content: `负责人 ${turn.handoff.fromAgent} 额度不足，已自动交接给 ${turn.handoff.toAgent}（已同步先前对话上下文）`,
              timestamp: new Date().toISOString(),
            });
          }
          next.push({
            id: uid('lead'),
            role: 'lead',
            content: turn.reply,
            timestamp: new Date().toISOString(),
            plan: turn.plan ?? undefined,
            planErrors: turn.planErrors.length ? turn.planErrors : undefined,
            planDecision: turn.plan ? 'pending' : undefined,
            costUsd: turn.costUsd,
            agent: turn.agent,
            handoff: turn.handoff,
          });
          return next;
        });
      } catch (e) {
        activeMeetingIdRef.current = null;
        setMessages((prev) => [
          ...prev,
          {
            id: uid('err'),
            role: 'system',
            content: (e as Error).message,
            timestamp: new Date().toISOString(),
            isError: true,
          },
        ]);
      } finally {
        setIsThinking(false);
        setActiveJobKind('idle');
        setActiveJobPath(null);
      }
    },
    [client, meetingEnabled],
  );

  const handleExecutePlan = useCallback(
    async (msgId: string, plan: Plan, resumeRunId?: string) => {
      if (!configSnap || isRunning || isThinking) return;
      const waves = groupPlanWaves(plan);
      const avail = availableAgentSet(statuses);
      const initialTasks: LiveTaskRecord[] = waves.flatMap((wave, waveIndex) =>
        wave.map((task) => {
          const assign = assignAgentPreview(task, configSnap.effective, avail);
          return {
            task,
            waveIndex,
            agent: assign.agent,
            reason: assign.reason,
            status: 'queued',
            output: '',
            filesChanged: [],
          };
        }),
      );

      pendingBoard.current = { tasks: initialTasks, title: plan.summary || plan.goal };
      setIsRunning(true);
      setActiveJobPath(currentProjectPathRef.current);
      setActiveJobKind('running');
      setMessages((prev) =>
        prev.map((m) => (m.id === msgId ? { ...m, planDecision: 'running' } : m)),
      );
      try {
        const res = await client.executePlan(plan, { resumeRunId });
        setDelivery(res.run.delivery);
        setTotalCostUsd(res.totalCostUsd);
        const reviewerAgent = res.reviewer ?? configSnap.effective.reviewer ?? 'gemini';
        if (res.review) {
          setLastReview(res.review);
          setLastReviewer(reviewerAgent);
        }
        setMessages((prev) => {
          const updated = prev.map((m) =>
            m.id === msgId ? { ...m, planDecision: 'executed' as const } : m,
          );
          if (res.run.delivery) updated.push({
            id: uid('verification'), role: 'system', content: '验收报告', timestamp: new Date().toISOString(),
            runId: res.run.runId, delivery: res.run.delivery,
          });
          if (res.review) {
            updated.push({
              id: uid('review'),
              role: 'review',
              content: res.review,
              timestamp: new Date().toISOString(),
              runId: res.run.runId,
              reviewer: reviewerAgent,
            });
          }
          return updated;
        });
        void refreshProjectsAndRuns().catch(() => setRunWarnings(prev => [...prev, '未能刷新项目列表']));
        void refreshQuotas();
      } catch (e) {
        pendingBoard.current = null;
        setActiveTab('chat');
        const message = (e as Error).message;
        setMessages((prev) => {
          const updated = prev.map((m) => (m.id === msgId ? { ...m, planDecision: 'pending' as const } : m));
          if (!message.includes('已返回计划，未运行任务')) updated.push({
            id: uid('err'), role: 'system', content: `执行失败：${message}`,
            timestamp: new Date().toISOString(), isError: true,
          });
          return updated;
        });
      } finally {
        setIsRunning(false);
        setActiveJobKind('idle');
        setActiveJobPath(null);
      }
    },
    [client, configSnap, isRunning, isThinking, refreshProjectsAndRuns, refreshQuotas, statuses],
  );

  const handleRevisePlan = useCallback(
    async (msgId: string, feedback: string) => {
      setMessages((prev) =>
        prev.map((m) => (m.id === msgId ? { ...m, planDecision: 'revised' } : m)),
      );
      await handleSend(`请根据我的意见修改计划：${feedback}`, { forceSkipMeeting: true });
    },
    [handleSend],
  );

  const handleCancelPlan = useCallback((msgId: string) => {
    setMessages((prev) =>
      prev.map((m) => (m.id === msgId ? { ...m, planDecision: 'cancelled' } : m)),
    );
  }, []);

  // Persist active project's chat & board state to disk so reopening the app restores memory.
  useEffect(() => {
    const path = currentProject?.path;
    if (!path || loadedWorkspacePathRef.current !== path) return;
    const snap: PersistedWorkspace = {
      messages,
      meetingEnabled,
      runId,
      runMode,
      runStartSha,
      runTitle,
      runWarnings,
      liveTasks,
      delivery,
      lastReview,
      lastReviewer,
    };
    workspaceMapRef.current[path] = snap;
    const timer = window.setTimeout(() => {
      void client.saveWorkspace(path, snap);
    }, 300);
    const onUnload = () => {
      void client.saveWorkspace(path, snap);
    };
    window.addEventListener('beforeunload', onUnload);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('beforeunload', onUnload);
    };
  }, [
    client,
    currentProject?.path,
    delivery,
    lastReview,
    lastReviewer,
    liveTasks,
    meetingEnabled,
    messages,
    runId,
    runMode,
    runStartSha,
    runTitle,
    runWarnings,
  ]);

  const handleResetSession = useCallback(async () => {
    await client.resetSession();
    if (currentProject?.path) {
      delete workspaceMapRef.current[currentProject.path];
    }
    setMessages([]);
    setMeetingEnabled(true);
    activeMeetingIdRef.current = null;
  }, [client, currentProject?.path]);

  const handleUpdateAgentModel = useCallback(
    async (agent: AgentId, patch: { model?: string; effort?: string }) => {
      if (!configSnap) return;
      const projAgents = (configSnap.projectRaw?.agents as Record<string, Record<string, unknown>> | undefined)?.[agent];
      const useProject = !!(configSnap.projectRaw && projAgents && ('model' in projAgents || 'effort' in projAgents));
      const baseRaw = JSON.parse(
        JSON.stringify(useProject ? configSnap.projectRaw : configSnap.globalRaw),
      ) as Record<string, unknown>;
      const agentsObj = ((baseRaw.agents as Record<string, Record<string, unknown>> | undefined) ?? {});
      const prevAgent = agentsObj[agent] ?? {};
      const nextAgent: Record<string, unknown> = { ...prevAgent };
      if (patch.model) nextAgent.model = patch.model;
      else delete nextAgent.model;
      if (patch.effort) nextAgent.effort = patch.effort;
      else delete nextAgent.effort;
      agentsObj[agent] = nextAgent;
      baseRaw.agents = agentsObj;

      const next = await client.saveConfig(useProject ? 'project' : 'global', baseRaw, currentProject?.path);
      setConfigSnap(next);
    },
    [client, configSnap, currentProject?.path],
  );

  const handleDetectAgents = useCallback(
    async (ping: boolean) => {
      const next = await client.detectAgents(ping);
      setStatuses(next);
      const claude = next.find((s) => s.id === 'claude');
      if (claude && claude.installed) {
        setLeadReady(true);
        setLeadError(undefined);
      }
      void refreshQuotas();
    },
    [client, refreshQuotas],
  );

  const handleSaveConfig = useCallback(
    async (scope: 'global' | 'project', data: Record<string, unknown>) => {
      const next = await client.saveConfig(scope, data, currentProject?.path);
      setConfigSnap(next);
      await refreshProjectsAndRuns();
    },
    [client, currentProject?.path, refreshProjectsAndRuns],
  );

  const handleEditProjectSave = useCallback(
    async (input: UpdateProjectInput) => {
      const updated = await client.updateProject(input);
      setProjects((prev) => prev.map((p) => (p.path === updated.path ? updated : p)));
      setCurrentProject((prev) => (prev?.path === updated.path ? updated : prev));
    },
    [client],
  );

  const handleDeleteProjectConfirm = useCallback(
    async (project: ProjectEntry, moveToTrash: boolean) => {
      await client.deleteProject(project.path, moveToTrash);
      delete workspaceMapRef.current[project.path];
      const remaining = await refreshProjectsAndRuns();
      if (currentProject?.path === project.path) {
        currentProjectPathRef.current = null;
        setCurrentProject(null);
        setMessages([]);
        setLiveTasks([]);
        setRunId(null);
        setDelivery(undefined);
        setRunMode(null);
        setRunStartSha(undefined);
        setRunTitle(undefined);
        setRunWarnings([]);
        setLastReview(undefined);
        setLastReviewer(undefined);
        if (remaining.length > 0) {
          await openProjectDir(remaining[0]!.path, false);
        }
      }
    },
    [client, currentProject?.path, openProjectDir, refreshProjectsAndRuns],
  );

  const handleOpenProjectConfig = useCallback(
    async (project: ProjectEntry) => {
      if (currentProject?.path !== project.path) {
        await openProjectDir(project.path, false);
      }
      setActiveTab('config');
    },
    [currentProject?.path, openProjectDir],
  );

  const projectActivities = useMemo<Record<string, ProjectActivity>>(() => {
    if (!activeJobPath || activeJobKind === 'idle') return {};
    return { [activeJobPath]: activeJobKind };
  }, [activeJobKind, activeJobPath]);

  const runningCount = liveTasks.filter((t) => t.status === 'running').length;

  return (
    <div className="h-screen w-screen overflow-hidden flex bg-canvas text-ink">
      <Sidebar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        projects={projects}
        currentProject={currentProject}
        projectActivities={projectActivities}
        onSelectProject={(dir) => void openProjectDir(dir, true)}
        onNewProject={() => setNewProjectOpen(true)}
        onEditProject={setEditingProject}
        onOpenProjectConfig={(p) => void handleOpenProjectConfig(p)}
        onOpenProjectFinder={(p) => void client.openPath(p.path)}
        onRemoveProjectRequest={(project, mode) => setDeleteTarget({ project, mode })}
        statuses={statuses}
        quotas={quotas}
        quotasLoading={quotasLoading}
        onRefreshQuotas={() => void refreshQuotas(true)}
        runningCount={runningCount}
        totalCostUsd={totalCostUsd}
        theme={theme}
        onToggleTheme={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
        isElectron={isElectron}
      />

      <div className="flex-1 min-w-0 flex flex-col h-full">
        <TitleBar
          activeTab={activeTab}
          project={currentProject}
          projectActivity={currentProject ? (projectActivities[currentProject.path] ?? 'idle') : 'idle'}
          isMock={meta?.mode === 'mock'}
          isRunning={isRunning}
          onStopRun={() => void client.abortExecution()}
          onOpenProjects={() => setActiveTab('projects')}
        />

        <main className="flex-1 min-h-0 overflow-hidden bg-canvas">
          {activeTab === 'chat' && configSnap ? (
            <ChatView
              messages={messages}
              config={configSnap.effective}
              catalogs={catalogs}
              statuses={statuses}
              leadReady={leadReady}
              leadError={leadError}
              isThinking={isThinking}
              isRunning={isRunning}
              meetingEnabled={meetingEnabled}
              onToggleMeeting={() => setMeetingEnabled((v) => !v)}
              onUpdateAgent={handleUpdateAgentModel}
              onSend={(t) => void handleSend(t)}
              onExecutePlan={(id, p) => void handleExecutePlan(id, p)}
              onRevisePlan={(id, fb) => void handleRevisePlan(id, fb)}
              onCancelPlan={handleCancelPlan}
              onResetSession={() => void handleResetSession()}
              onOpenBoard={() => setActiveTab('board')}
              onOpenAccounts={() => setActiveTab('accounts')}
            />
          ) : null}

          {activeTab === 'board' ? (
            <BoardView
              runId={runId}
              mode={runMode}
              startSha={runStartSha}
              planTitle={runTitle}
              warnings={runWarnings}
              phase={phase}
              delivery={delivery}
              tasks={liveTasks}
              isRunning={isRunning}
              review={lastReview}
              reviewer={lastReviewer ?? configSnap?.effective.reviewer ?? 'gemini'}
              onGoChat={() => setActiveTab('chat')}
            />
          ) : null}

          {activeTab === 'projects' ? (
            <ProjectsView
              projects={projects}
              currentProject={currentProject}
              projectActivities={projectActivities}
              runs={runs}
              onRefresh={() => void refreshProjectsAndRuns()}
              onOpenProject={(dir) => openProjectDir(dir, true)}
              onPickFolder={async () => {
                const dir = await client.pickFolder();
                if (dir) await openProjectDir(dir, true);
              }}
              onOpenNewProject={() => setNewProjectOpen(true)}
              onEditProject={setEditingProject}
              onOpenProjectConfig={(p) => void handleOpenProjectConfig(p)}
              onRemoveProjectRequest={(project, mode) => setDeleteTarget({ project, mode })}
              onRecover={detail => void handleExecutePlan('', detail.plan, detail.meta.runId)}
              onLoadRunDetail={(id) => client.getRunDetail(id)}
              onOpenPath={(target) => void client.openPath(target)}
              isElectron={isElectron}
            />
          ) : null}

          {activeTab === 'accounts' ? (
            <AccountsView
              statuses={statuses}
              meta={meta}
              onDetect={handleDetectAgents}
              onInstall={(a: AgentId) => client.launchInstall(a)}
              onLogin={(a: AgentId) => client.launchLogin(a)}
            />
          ) : null}

          {activeTab === 'config' && configSnap ? (
            <ConfigView
              snapshot={configSnap}
              currentProject={currentProject}
              onSave={handleSaveConfig}
            />
          ) : null}
        </main>
      </div>
      <NewProjectModal
        open={newProjectOpen}
        defaultProjectsDir={meta?.projectsDir}
        onClose={() => setNewProjectOpen(false)}
        onPickFolder={() => client.pickFolder()}
        onSubmit={async (input) => {
          const created = await client.createProject(input);
          await openProjectDir(created.path, true);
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
  );
}
