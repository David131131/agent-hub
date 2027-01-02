import { language, tr } from '../src/i18n/index.js';
import { gitHelpURL, passiveGit, setupInspector } from './setupCheck.js';
import { createStarter, StarterError } from './starter/index.js';
import type { StarterReply } from '../src/shared/gettingStarted.js';
import { hasNewReply } from '../src/shared/workspace.js';
import { inventory } from './communityInventory.js';
import { trialResidue } from './trialResidue.js';
import { createCommunity } from './community/index.js';
import { communityURL, saveFeedback } from './communityActions.js';
import type { CommunityLink, CommunityStorageAction } from '../src/shared/community.js';
import { createGoalInbox } from './goalNotifications/index.js';
import type { GoalInboxAction } from '../src/shared/goals.js';
import { LeadCoordinator } from './coordination.js';
import { checkLocalPage } from './batch914/index.js';
import { projectEnvironment } from './development/environment.js';
import { projectRepository } from './development/repository.js';
import { ProjectTerminals } from './development/terminal.js';
import { EditorContinuity } from './editor/continuity.js';
import { EditorIndex } from './editor/background.js';
import { editorCommand } from './editorCommands.js';
import type { EditorCommand } from '../src/shared/editor.js';
import { ProjectStatus } from './projectStatus.js';
import { projectKey } from '../../src/core/projectIdentity.js';
import { WorkspaceIndex } from './workspaceSearch.js';
import { WorkCenter } from './workSessions/center.js';
import { desktopCases } from './desktopChecks/cases.js';
import { RepairCenter } from './desktopChecks/repairCenter.js';
import { DesktopCheckCenter } from './desktopChecks/center.js';
import type { DesktopCase, DesktopCheckRequest } from '../src/shared/desktopChecks.js';
import { revokeEngine } from '../../src/core/engine/grants.js';
import { verifyEngine } from '../../src/core/engine/verification.js';
import { createTurn } from '../../src/core/engine/dispatch.js';
import { cancelConnections, changeApi, localAction, useSystemVault } from './connections.js';
import { connectionSummary } from '../../src/core/connections.js';
import { ProjectSetupError } from '../../src/core/projectSetup.js';
import { KimiAdapter } from '../../src/core/adapters/kimi.js';
import { supportsRole, isProvider, HUB_TURN_LIMIT, canHostHub, isApiProvider, isLocalAgent } from '../../src/core/registry.js';
import { CompatibleAdapter } from '../../src/core/adapters/compatible.js';
import type { ApiForm, LocalAction } from '../src/shared/connections.js';
import { cleanStorage, projectStorage } from './storage.js';
import { readMemory, updateMemory } from '../../src/core/memoryStore.js';
import type { MemoryChange } from '../../src/core/memory.js';
import { fileSize, type Retention } from '../src/shared/storage.js';
import { DesktopShell, type DesktopTarget } from './desktopShell.js';
import { onScreen } from './windowPlacement.js';
import { ConnectionControls } from './connectionControls.js';
import { runNativeSetup } from './nativeConnect/index.js';
import { providerPaused, requireConnection, setProviderPolicy } from '../../src/core/providerAccess.js';
import { cachedNodeArchive, runtimeSetup } from './nodeRuntime.js';
import desktopPackage from '../package.json' with {type:'json'};
import { AppUpdates } from './updates.js';
import { releases } from './release.js';
import type { UpdateAction } from '../src/shared/updates.js';
import { ArtifactActions, readConversationAsset } from './artifactActions.js';
import { artifacts } from './artifacts/index.js';
import { BrowserCenter } from './checks/center.js';
import { deliveryBrowser } from './checks/delivery.js';
import type { CheckRequest, CheckCommand } from '../src/shared/checks.js';
import { TrialSessions } from './trialSessions.js';
import { PageView } from './pageView.js';
import { scheme, projectPreviews, projectMedia, resolvePreviewRoot } from './projectPreview.js';
import type { DevPageRequest, PageRequest, PreviewBounds, PreviewSource } from '../src/shared/previews.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { previewType } from '../src/shared/previews.js';
import { deliveryRecord, reviewRecord, reviewRecovery, type ReviewAction } from '../../src/core/review.js';
import { changeList, filePatch } from './diff.js';
import { stopHubCommands } from '../../src/core/exec.js';
import { stopQuotaServers } from './codexUsage.js';
import { validateIpc } from './ipcValidation.js';
import { openDirectory } from './safePaths.js';
import { decideProjectConfig, projectConfig } from '../../src/core/config.js';
import { deliveryFile, previewFile } from './preview.js';
import { canSnapshot } from '../../src/core/snapshotRun.js';
import { existsSync, statSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { referenceLibrary } from './referenceLibrary/index.js';
import { referenceCommand } from './referenceCommands.js';
import { MODES, provider, type MediaRequest } from '../../src/core/mediaTypes.js';
import { leadLinkCurrent, notificationIsCurrent, notificationKey, resultLinkCurrent, taskNotice, type NotificationTarget } from '../src/shared/notifications.js';
import { resolveCommand, system32, windows } from '../../src/core/commands.js';
import { skillSettings, saveSkills, type SkillPreferences } from '../../src/core/leadSkills/index.js';
import { onUsageChanged, usageReport, saveUsageSettings, usageSettings, usageModelKeys } from '../../src/core/usageStore.js';
import type { UsagePeriod, UsageSettings } from '../../src/core/usage.js';
import { app, Menu, Tray, Notification, BrowserWindow, dialog, ipcMain, shell, protocol } from 'electron';
import {
  DshAdapter, isAgentId, providerId, agentMeta, Hub, AGENT_IDS,
  createAdapters,
  createProject as coreCreateProject,
  expandHome,
  discoverChecks,
  pickMode,
  hubHome,
  loadConfig,
  saveTeam,
  type AgentId,
  type ProviderId,
} from '../../src/core/index.js';
import type {
  ConnectionAction,
  AgentSnapshot,
  CreateProjectInput,
  InitialTeam,
  DesktopMeta,
  WorkspaceAction,
  UpdateProjectInput,
} from '../src/shared/types.js';
import { buildAgentSnapshots } from './accountSnapshots.js';
import { enrichProcessPath, openInTerminal, loginCommandText as formatLogin } from './env.js';
import { listModelCatalogs } from './models.js';
import {
  knownProjectPaths,
  inspectProject,
  listProjects,
  recordRecentProject,
  registerProject,
  removeProjectEntry,
  updateProjectMeta,
} from './projects.js';
import { fetchAllQuotas, resetProviderQuota } from './quota.js';
import { getHistoricalRunDetail, listHistoricalRuns, readRunLog } from './runs.js';
import { getConfigSnapshot, saveConfigLayer } from './settings.js';
import { offerMigration, openWithRecovery } from './projectDialogs.js';
import { prepareArtifactTrash, prepareMemoryTrash, prepareWorkspaceTrash } from './workspaces.js';
import type { PermissionMode } from '../../src/core/permissions.js';
import {sameSnapshot, type ReopenedProject, type KnownWorkspace} from '../src/shared/transcript.js';
import { ProjectSessions, type PermissionDialog, type Preflight } from './sessions.js';

protocol.registerSchemesAsPrivileged([{ scheme, privileges: { standard: true, secure: true, corsEnabled: true } }]);
const pageView = new PageView();
if (windows) app.setAppUserModelId('com.agenthub.desktop');
let tray: Tray | undefined;

const runtime = runtimeSetup({
  path: enrichProcessPath(),
  userData: app.getPath('userData'),
  archive:
    app.isPackaged ? join(process.resourcesPath, process.platform === 'win32' ? 'node-runtime.zip' : 'node-runtime.tar.gz') : cachedNodeArchive(),
  arch: process.arch,
});

DshAdapter.runtimePath = async () => (await runtime.forDsh()).path;
KimiAdapter.runtimePath = DshAdapter.runtimePath;
useSystemVault();

let mainWindow: BrowserWindow | null = null;
// Electron can invalidate the native window before its 'closed' callbacks run.
// Reading webContents on that object throws, even with optional chaining.
function attachedWindow() {
  return mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
}
function activeView() {
  const view = attachedWindow()?.webContents;
  return view && !view.isDestroyed() && !view.isCrashed() ? view : undefined;
}
let cancelSetup: (() => void) | undefined;
let desktop: DesktopShell | undefined;
let menuTarget: DesktopTarget | {action:'expired'} | undefined;
function openFromMenu(target: DesktopTarget) {
  if (quitting) return;
  try {
    menuTarget = 'action' in target ? target : { ...target, projectKey: projectKey(sessions.previewRoot(target.path)) };
  } catch { menuTarget = {action:'expired'}; }
  notificationTarget = undefined;
  focusWindow();
  activeView()?.send('hub:notification');
}
let quitting = false;
let notificationTarget: NotificationTarget | undefined;
const unread = new Set<string>();
const alerts = new Map<string, { target: NotificationTarget; notification?: Notification }>();
function focusWindow() {
  if (quitting || !app.isReady()) return;
  if (!mainWindow) createWindow();
  const win = attachedWindow();
  if (!win || win.webContents.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  if (win.webContents.isCrashed()) win.reload();
  win.show();
  win.focus();
}
function markRead(path: string) {
  if (unread.delete(path)) app.dock?.setBadge(unread.size ? String(unread.size) : '');
}
function removeAlert(key: string) {
  const old = alerts.get(key);
  if (!old) return;
  alerts.delete(key);
  if (notificationTarget === old.target) {
    notificationTarget = undefined;
    menuTarget = { action: 'expired' };
  }
  try {
    old.notification?.close();
  } catch {
    /* system notifications are optional */
  }
  if (!Array.from(alerts.values()).some((a) => a.target.path === old.target.path)) markRead(old.target.path);
}
function clearAlert(path: string) {
  for (const [key, entry] of alerts) if (entry.target.path === path) removeAlert(key);
}
function notifyTask(update: import('../src/shared/types.js').WorkspaceUpdate) {
  const { path, notice } = update.state;
  const alert = taskNotice(update);
  for (const [key, entry] of alerts) {
    if (entry.target.path !== path || entry.target.workSessionId || entry.target.consultationId) continue;
    if (
      !notificationIsCurrent(entry.target, update.state) ||
      (!entry.target.requestId && (alert || update.reason === 'finished'))
    )
      removeAlert(key);
    else if (!notice && !entry.target.requestId) markRead(path);
  }
  if (!alert || quitting) return;
  // The round enters "waiting" before its question exists. Re-read it at
  // the workspace event so a native slot is never mistaken for a question.
  if (update.reason==='assistance' && work.isCoordinating(path)) {
    const current=work.activeGoal(path);
    if (current) {
      if (current.entry) inbox().upsert(current.entry);
      else goalInbox?.remove(current.id);
      if (current.entry?.kind==='assistance' && update.state.requests?.some(r=>
        r.id===alert.target.requestId && r.repairId===current.entry?.runId)) return;
    }
  }
  showAlert({ ...alert.target, ...(!alert.target.requestId && {resultId: update.state.messages.at(-1)?.id}) },alert.title);
}
function showAlert(target:NotificationTarget, title:string) {
  const {path} = target;
  try { target = { ...target, projectKey: projectKey(sessions.previewRoot(path)) }; }
  catch { return; }
  const key = notificationKey(target);
  if (alerts.has(key)) return;
  const entry: { target: NotificationTarget; notification?: Notification } = { target };
  alerts.set(key, entry);
  unread.add(path);
  app.dock?.setBadge(String(unread.size));
  if (!Notification.isSupported()) return;
  const notification = (entry.notification = new Notification({
    title: tr(title),
    body: basename(path) + ' · ' + (target.tab === 'board' ? tr("打开任务看板") : tr("返回对话")),
  }));
  notification.on('click', () => {
    if (quitting) return;
    const current = alerts.get(key) === entry;
    menuTarget = current ? undefined : { action: 'expired' };
    notificationTarget = current ? target : undefined;
    focusWindow();
    activeView()?.send('hub:notification');
  });
  notification.on('close', () => {
    if (alerts.get(key) === entry) entry.notification = undefined;
  });
  notification.show();
}
// On macOS a visible window covered by another app can have its timers
// reduced to one tick per minute. Keep active work and the final IPC flush
// responsive. Return hidden, minimized and idle windows to normal throttling.
let refreshWorkClock = () => {};
function attachWorkClock(win: BrowserWindow) {
  let check: NodeJS.Timeout | undefined;
  function sync() {
    clearTimeout(check);
    if (win.isDestroyed() || win.webContents.isDestroyed()) return;
    const active = !quitting && win.isVisible() && !win.isMinimized() && sessions.busy;
    const view = win.webContents;
    if (view.getBackgroundThrottling() === active) view.setBackgroundThrottling(!active);
    // A lock can be released just after its final status notification.
    if (active) check = setTimeout(sync, 2500).unref();
  }
  const schedule = () => {
    clearTimeout(check);
    check = setTimeout(sync, 0).unref();
  };
  refreshWorkClock = schedule;
  win.on('show', schedule);
  win.on('restore', schedule);
  win.on('focus', schedule);
  win.on('minimize', schedule);
  win.on('hide', schedule);
  win.once('closed', () => {
    clearTimeout(check);
    if (refreshWorkClock === schedule) refreshWorkClock = () => {};
  });
  sync();
}

function taskbarProgress() {
  if (!windows || !mainWindow || mainWindow.isDestroyed()) return;
  const active = sessions.states.filter(s => s.activity !== 'idle');
  const tasks = active.flatMap(s => s.activity === 'running' ? s.liveTasks : []);
  const done = tasks.filter(t => !['queued', 'running', 'merging'].includes(t.status)).length;
  mainWindow.setProgressBar(!active.length ? -1 : done ? done / tasks.length : 2);
  tray?.setToolTip(active.length ? 'Agent Hub · ' + active.length + tr(" 个项目工作中") : 'Agent Hub');
}

// Concurrent tasks share a window. Show only one permission sheet at a time,
// and re-check cancellation when a queued task reaches the front.
let permissionQueue = Promise.resolve();
const confirmPermission: PermissionDialog = (project, request, signal) => {
  const result = permissionQueue.then(async () => {
    if (quitting || signal?.aborted || !mainWindow || mainWindow.isDestroyed()) return false;
    const separate = request.kind === 'check' && request.askSeparately;
    const full = request.kind === 'full';
    const material = request.kind === 'worker' && request.material;
    const recipient = request.kind === 'worker' ? agentMeta(request.agent).name : '';
    const message = full
      ? tr("为这个项目开启完全访问权限？")
      : material === 'image' ? tr("允许 {0} 生成一张图片？", recipient)
      : material === 'music' ? tr("允许 {0} 分析音乐参考？", recipient)
      : material === 'reference' ? tr("允许向 {0} 发送所列参考素材？", recipient)
      : request.kind === 'tool'
        ? tr("允许 ") + agentMeta(request.agent).name + tr(" 使用这项 Hub 工具？")
      : request.kind === 'check'
        ? separate ? tr("允许本阶段的这些检查？") : tr("允许在本机运行这项检查？")
        : tr("允许 ") + agentMeta(request.agent).name + tr(" 执行这次任务？");
    const detail = full
      ? [
          project,
          tr("执行成员可以运行命令、联网、读写项目外的文件，可能接触隐私数据。只对可信项目开启。"),
          tr("「直接执行」会立即操作原目录，不经过计划或审阅。项目外的操作和直接执行无法通过交付报告撤销。"),
          tr("仅对本项目生效，直到你切换权限或退出应用。操作系统和组织限制仍然有效。"),
        ]
      : [
          project,
          material ? tr("仅限本次请求，所列资料可能发送至该成员的服务。")
          : request.kind === 'tool'
            ? tr("仅允许这一次。运行检查会以当前用户权限执行项目代码，可能读写本机文件或联网。")
          : request.kind === 'check'
            ? separate ? tr("仅限下列检查本次执行。项目代码可能读写本机文件或联网。可以逐项决定。") : tr("检查会在本机执行项目代码。拒绝将跳过这项检查。")
            : canHostHub(request.agent)
              ? tr("本次仅授权启动隔离任务。每项 Hub 工具会再次请求确认。")
              : tr("仅授权本次调用，使用「自动批准」的工具权限。原生 Agent 内部的命令不会逐条询问。"),
          tr("工作目录  ") + request.cwd,
          request.title.slice(0, 150),
          !material && request.detail.length > 600 ? request.detail.slice(0, 600) + '…' : request.detail,
        ];
    if (!mainWindow.isVisible() || mainWindow.isMinimized()) focusWindow();
    const answer = await dialog.showMessageBox(mainWindow, {
      type: full ? 'warning' : 'question',
      message,
      detail: detail.join('\n\n'),
      buttons: full ? [tr("取消"), tr("开启完全访问权限")] : separate
        ? [tr("跳过本组"), tr("本次全部允许"), tr("逐项确认")] : [tr("拒绝"), tr("允许这一次")],
      defaultId: 0, cancelId: 0, signal,
    });
    if (separate && answer.response === 2 && !quitting && !signal?.aborted) separate();
    return !quitting && !signal?.aborted && answer.response === 1;
  });
  permissionQueue = result.then(() => {}, () => {});
  desktop?.approval(project, true);
  return result.finally(() => desktop?.approval(project, false));
};

function projectReplied(dir: string) {
  // A sidebar preference must never turn a successful reply into a failed job.
  try {
    recordRecentProject(dir);
    if (!quitting) activeView()?.send('hub:projectReply', dir);
  } catch {
    console.warn('未能更新项目最近回复顺序。');
  }
}

const sessions: ProjectSessions = new ProjectSessions((update) => {
  if(update.reason!=='change'||update.state.activity==='idle') library.invalidate(update.state.path);
  if (hasNewReply(update)) projectReplied(update.state.path);
  refreshWorkClock();
  taskbarProgress();
  desktop?.changed();
  if(update.reason==='finished')work.notify(update.state.path);
  if (!quitting)
    try {
      notifyTask(update);
    } catch {
      /* Do not interrupt a job if macOS declines notifications. */
    }
  const view = activeView();
  if (view) desktop?.send(view, update);
  if (quitting && !sessions.busy) setImmediate(() => app.quit());
}, dir => Hub.open(dir, {teamFirst:true}), confirmPermission, {
  login: async change => {
    const args=change?['auth','switch','--hostname','github.com']:['auth','login','--hostname','github.com','--web'];
    return openInTerminal(formatLogin({cmd:'gh',args}));
  },
  elevate: async (dir,card,signal)=>{
    if(quitting||!mainWindow||mainWindow.isDestroyed()||signal.aborted)return false;
    if (!mainWindow.isVisible() || mainWindow.isMinimized()) focusWindow();
    const result=await dialog.showMessageBox(mainWindow,{
      type:'warning',message:tr("允许该成员下一次调用完全访问本机？"),
      detail:[dir,card.participants.map(p=>agentMeta(p.agent).name+' · '+p.title).join('、'),
        tr("这会放开整次调用的工具权限，可联网、执行命令、读写项目外文件。项目权限设置不变。"),card.query.question].join('\n\n'),
      buttons:[tr("取消"),tr("仅允许下一次调用")],cancelId:0,defaultId:0,signal,
    });
    return !quitting&&!signal.aborted&&result.response===1;
  }
},async (dir,runId,conversationId)=>{
  try {
    await artifacts.capture({dir,runId,conversationId});
  } catch {
    // An optional archive must never change the review decision or lose a delivery.
    console.warn('成果快照未保存，原有交付与撤销记录已保留。');
  }
}, project => deliveryBrowser(project, browserCenter, () => quitting ? null : attachedWindow()));
const work=new WorkCenter(sessions,async(dir,detail,signal)=>{
  if(quitting || signal.aborted || !mainWindow || mainWindow.isDestroyed() || !mainWindow.isVisible())return false;
  const result=await dialog.showMessageBox(mainWindow,{
    type:'question',message:detail.startsWith(tr("实时补充 · ")) ? tr("发送到正在执行的这一轮？") : tr("确认让这位成员独立工作？"),detail:dir+'\n\n'+detail,
    buttons:[tr("取消"),tr("确认执行")],defaultId:0,cancelId:0,signal
  });
  return !quitting && !signal.aborted && result.response===1;
});
let goalInbox:ReturnType<typeof createGoalInbox>|undefined;
function inbox() {
  return goalInbox??=createGoalInbox({
    visible:()=>!!attachedWindow()?.isFocused(),
    open:notice=>{
      if(quitting)return;
      focusWindow();
      activeView()?.send('hub:openGoal',notice);
    },
    changed:state=>{
      if (!quitting) activeView()?.send('hub:goalInboxChanged', state);
    }
  });
}
const coordinator=new LeadCoordinator(sessions,work,async (detail,signal,continuous)=>{
  const alert=!!signal;
  if(signal?.aborted)return false;
  // The inbox has already notified the user. A hidden window must not
  // take focus or implicitly decline a pending per-call budget decision.
  if(continuous && signal && !quitting && mainWindow && !mainWindow.isDestroyed() &&
      (!mainWindow.isVisible()||mainWindow.isMinimized())) {
    const window=mainWindow;
    await new Promise<void>(resolve=>{
      function done(){
        signal!.removeEventListener('abort',done);
        window.off('focus',done);
        window.off('closed',done);
        resolve();
      }
      signal.addEventListener('abort',done,{once:true});
      window.once('focus',done);
      window.once('closed',done);
    });
    if(signal.aborted || mainWindow!==window)return false;
  }
  if(quitting || !mainWindow || mainWindow.isDestroyed() || !mainWindow.isVisible())return false;
  const result=await dialog.showMessageBox(mainWindow,{
    type:'question',message:alert?tr("已达到用量提醒值，继续下一次调用？"):tr("按这份分工授权 Lead 协调？"),detail,signal,
    buttons:alert?[tr("取消本次派发"),tr("仅继续一次")]:[tr("取消"),tr("授权并开始")],defaultId:0,cancelId:0,
  });
  return !quitting && result.response===1;
});
const fileIndex=new EditorIndex(app.getPath('userData'));
const continuity=new EditorContinuity(app.getPath('userData'),fileIndex,dir=>sessions.previewRoot(dir));
const library=new WorkspaceIndex((dir,item)=>{
  if(item.kind==='work') return work.searchStatus(dir,item.id);
  if(item.kind==='consult') return item.request && sessions.consultations.hasRequest(item.request) ? 'running' : undefined;
  const state=sessions.searchLead(dir,item.id);
  const requests=state?.requests?.filter(r=>!r.repairId);
  if(requests?.some(r=>r.phase==='waiting'))return 'waiting';
  if(requests?.some(r=>r.phase==='interrupted'))return 'interrupted';
  if(state && state.activity!=='idle')return 'running';
});
sessions.coordinating=dir=>work.isCoordinating(dir);
coordinator.batchPage=checkLocalPage;
sessions.proposeHandoff = request => coordinator.proposeImage(request, (message,detail,signal) => {
  const result = permissionQueue.then(async () => {
    if (signal.aborted || quitting || !mainWindow || mainWindow.isDestroyed() || !mainWindow.isVisible())
      return 'cancel' as const;
    const answer=await dialog.showMessageBox(mainWindow,{
      type:'question', message, detail, buttons:[tr('取消'),tr('仅生成图片'),tr('生成并继续开发')],
      defaultId:0,cancelId:0,signal,
    });
    if (quitting || signal.aborted) return 'cancel' as const;
    return answer.response===2 ? 'develop' as const : answer.response===1 ? 'image' as const : 'cancel' as const;
  });
  permissionQueue=result.then(()=>{},()=>{});
  return result;
});
onUsageChanged(dir => {
  if (!quitting) activeView()?.send('hub:usageChanged', dir);
});
work.onChange=(dir,completed)=>{
  refreshWorkClock();
  library.invalidate(dir);
  if (completed?.rounds.at(-1)?.phase === 'pending') projectReplied(dir);
  if(quitting){if(!sessions.busy)setImmediate(()=>app.quit());return;}
  activeView()?.send('hub:workChanged', dir, work.progress()[dir]);
  const goal=work.activeGoal(dir);
  if(goal) {
    if(goal.entry) inbox().upsert(goal.entry);
    else goalInbox?.remove(goal.id);
    return;
  }
  if(!completed || attachedWindow()?.isFocused())return;
  const state=sessions.states.find(s=>s.path===dir);
  if(!state || completed.rounds.at(-1)?.phase==='stopped')return;
  const last = completed.rounds.at(-1);
  if (!last) return;
  const target:NotificationTarget={path:dir,conversationId:state.conversationId,tab:'chat',workSessionId:completed.id,
    resultId:last.id, resultPhase:last.phase, head:last.head};
  removeAlert(notificationKey(target));
  showAlert(target,completed.rounds.at(-1)?.phase==='pending'?tr("成员工作已完成，请审阅改动"):tr("成员工作需要检查"));
};
sessions.consultations.onChange = (dir, topic) => {
  library.invalidate(dir);
  if (topic?.phase === 'idle' && topic.messages.at(-1)?.role === 'assistant') projectReplied(dir);
  work.notify(dir);
  if (quitting) {
    if (!sessions.busy) setImmediate(() => app.quit());
    return;
  }
  activeView()?.send('hub:consultationsChanged', dir);
  if (!topic || topic.phase==='stopped' || attachedWindow()?.isFocused()) return;
  const state = sessions.states.find(s=>s.path===dir);
  if (!state) return;
  try {
    sessions.previewRoot(dir);
    const target:NotificationTarget = {path:dir,conversationId:state.conversationId,tab:'chat',consultationId:topic.id,
      resultId:topic.messages.at(-1)?.id,resultPhase:topic.phase};
    removeAlert(notificationKey(target));
    showAlert(target,topic.phase==='idle' ? tr("成员咨询有新回复") : tr("成员咨询需要检查"));
  } catch { /* A notification is optional, including after a project move. */ }
};

const browserCenter = new BrowserCenter(sessions, pageView, () => quitting ? null : attachedWindow());
const endedTrials = trialResidue({
  busy: () => quitting || updates.installing || protectedWork() || fileIndex.size > 0,
  projects: () => [...knownProjectPaths(), ...sessions.states.map(s => s.path)],
  trash: folder => shell.trashItem(folder),
});
const trials:TrialSessions = new TrialSessions(sessions, pageView, () => (quitting ? null : attachedWindow()), undefined,
  source=>repairs.origin(source), endedTrials.remember);
const desktopChecks = new DesktopCheckCenter(sessions, trials, () => quitting ? null : attachedWindow());
const repairs:RepairCenter = new RepairCenter(sessions, trials, desktopChecks, () => quitting ? null : attachedWindow());
const results = new ArtifactActions(sessions, () => {
  if (quitting || !mainWindow || mainWindow.isDestroyed()) throw Error('请重新打开应用。');
  return mainWindow;
});

const terminals = new ProjectTerminals({
  root:dir => sessions.previewRoot(dir),
  focused:()=>!!attachedWindow()?.isFocused() && !quitting && !updates.installing,
  confirm:async root=>{
    const win = mainWindow;
    if (!win || win.isDestroyed() || !win.isVisible() || quitting) return false;
    const {response} = await dialog.showMessageBox(win, {
      type:'warning', message:tr("在此项目中打开本地终端？"),
      detail:root + '\n\n' + tr("仅在信任此项目时继续。你输入的命令将以当前用户的权限运行，可以访问本机文件和网络。终端与 Agent 独立，内容不会自动发给成员。"),
      buttons:[tr("取消"), tr("打开终端")], defaultId:0, cancelId:0,
    });
    return response===1 && mainWindow===win && !win.isDestroyed() && win.isVisible() && !quitting;
  },
  emit:event=>{
    activeView()?.send('hub:terminalOutput', event);
  },
});

let pendingWrites = 0;
let editorDirty = false;
let savingFiles = 0;
let communityDialog = false;
function protectedWork() {
  return !!(pendingWrites || sessions.busy || sessions.applyingReview || pendingReviews.size ||
    repairs.busy || trials.busy || terminals.busy || savingFiles || editorDirty);
}
function discardEditorChanges() {
  return dialog.showMessageBoxSync({
    type: 'warning',
    message: tr("放弃所有未保存的文件更改？"),
    detail: tr("文件工作区仍有未保存的编辑。关闭或重新加载后，这些编辑将丢失。"),
    buttons: [tr("返回编辑器"), tr("放弃更改")], defaultId: 0, cancelId: 0,
  }) === 1;
}
const updates = new AppUpdates({
  version: desktopPackage.version,
  readChannel: () => desktop!.store.channel,
  saveChannel: channel => desktop!.store.setChannel(channel),
  packaged: app.isPackaged,
  rollback: process.argv.includes('--hub-update-failed'),
  publish: (state) => {
    activeView()?.send('hub:updateState', state);
  },
  assertIdle: () => {
    if (quitting || !mainWindow || mainWindow.isDestroyed()) throw new Error('请先打开 Agent Hub。');
    if (terminals.busy) throw Error(tr("请先关闭工作区终端。"));
    if (editorDirty || savingFiles) throw Error(tr("请先保存或关闭编辑器中未保存的文件。"));
    if (communityDialog || protectedWork())
      throw new Error('有项目正在运行或保存改动，请完成后再安装。');
  },
  confirm: (version) =>
    dialog.showMessageBoxSync(mainWindow!, {
      type: 'question',
      message: tr("安装 Agent Hub v") + version + tr(" 并重启？"),
      detail: tr("来自 GitHub · David131131/agent-hub。将替换当前应用并重新打开，项目和已保存的对话会保留。"),
      buttons: [tr("稍后"), tr("安装并重启")],
      defaultId: 1,
      cancelId: 0,
    }) === 1,
  quit: () => {
    quitting = true;
    app.quit();
  },
});

function refreshWindowsMenu() {
  if (!windows || !tray || tray.isDestroyed()) return;
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: tr("打开 Agent Hub"), click: focusWindow },
    { label: tr("退出"), click: () => app.quit() },
  ]));
}

function createWindow(show = true) {
  // electron-builder excludes its build resources directory from app.asar.
  const iconPath = windows && app.isPackaged
    ? join(process.resourcesPath, 'tray.png')
    : join(import.meta.dirname, '../build/icon.png');
  const hasIcon = existsSync(iconPath);
  if (process.platform === 'darwin' && hasIcon) {
    app.dock?.setIcon(iconPath);
  }

  const bounds = onScreen(desktop?.store.placement?.bounds);
  mainWindow = new BrowserWindow({
    ...bounds,
    show,
    minWidth: Math.min(bounds.width, 980),
    minHeight: Math.min(bounds.height, 640),
    title: 'Agent Hub',
    icon: hasIcon ? iconPath : undefined,
    backgroundColor: '#fbfbfb',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    trafficLightPosition: process.platform === 'darwin' ? { x: 16, y: 15 } : undefined,
    webPreferences: {
      preload: join(import.meta.dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://') || url.startsWith('http://')) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event) => event.preventDefault());
  mainWindow.webContents.on('will-attach-webview', (event) => event.preventDefault());
  const devUrl = !app.isPackaged && process.env.VITE_DEV_SERVER_URL;
  if (devUrl && !/^http:\/\/(?:localhost|127\.0\.0\.1):\d+\/?$/.test(devUrl)) throw new Error('不支持的开发服务器。');
  if (devUrl) {
    void mainWindow.loadURL(devUrl);
  } else {
    void mainWindow.loadFile(join(import.meta.dirname, '../dist/index.html'));
  }

  const win = mainWindow;
  attachWorkClock(win);
  desktop?.attach(win, () => quitting || updates.installing);
  if (windows) {
    win.setMenuBarVisibility(false);
    if (!tray && hasIcon) {
      try {
        tray = new Tray(iconPath);
        tray.on('click', focusWindow);
        refreshWindowsMenu();
      } catch {
        // A missing notification area must not leave an inaccessible background window.
        tray = undefined;
      }
    }
    taskbarProgress();
    win.on('close', event => {
      if (!quitting && sessions.busy && !updates.installing) {
        event.preventDefault();
        if (tray) win.hide();
        else win.minimize();
      }
    });
  }
  const syncFullscreen = () => {
    if (mainWindow === win) activeView()?.send('hub:fullscreen', win.isFullScreen());
  };
  win.on('enter-full-screen', syncFullscreen);
  win.on('leave-full-screen', syncFullscreen);
  win.webContents.on('dom-ready', syncFullscreen);
  const closeTrials = (reason: string) => {
    terminals.close();
    repairs.interruptInteractive(reason);
    void trials.closeAll(reason + '，试运行已停止。请重新授权启动。');
  };
  win.on('hide', () => closeTrials('主窗口已隐藏'));
  win.webContents.once('destroyed', () => closeTrials('主窗口已关闭'));
  win.webContents.on('will-prevent-unload', event => {
    // The renderer vetoes reload and window close while buffers are dirty.
    // During app quit the same confirmation already ran before task cleanup.
    if (savingFiles) return;
    if (quitting || discardEditorChanges()) {
      continuity.detach(true);
      editorDirty = false;
      event.preventDefault();
    }
  });
  win.webContents.on('did-start-loading', () => {
    cancelSetup?.();
    closeTrials('主窗口正在重新加载');
  });
  win.webContents.once('destroyed', () => cancelSetup?.());
  win.webContents.on('render-process-gone', () => {
    cancelSetup?.();
    continuity.detach();
    editorDirty = false;
    closeTrials('主窗口进程已退出');
  });
  win.on('closed', () => {
    if (mainWindow !== win) return;
    mainWindow = null;
    editorDirty = false;
    closeTrials('主窗口已关闭');
  });
}

function assertAgentId(id: string): AgentId {
  if (!isAgentId(id)) {
    throw new Error(`不认识的 agent：${id}`);
  }
  return id as AgentId;
}

function assertOpenProject(dir: string) {
  if (typeof dir !== 'string' || !dir || !sessions.states.some((s) => s.path === resolve(expandHome(dir))))
    throw new Error('请先打开项目。');
}
const pendingReviews = new Map<string, Promise<void>>();
async function reviewConfig(dir: string, expected?: string) {
  const trust = projectConfig(dir).trust;
  if (expected !== undefined && trust?.fingerprint !== expected) throw new Error('项目配置已改变，请重新打开项目。');
  if (!trust || (expected === undefined && trust.status !== 'pending')) return;
  const { fingerprint, status, fields } = trust;
  if (pendingReviews.has(fingerprint)) return pendingReviews.get(fingerprint);
  const prompt = async () => {
    const revoke = status === 'trusted';
    const answer = await dialog.showMessageBox(mainWindow!, {
      type: 'warning',
      message: revoke ? tr("撤销对当前项目配置的信任？") : tr("允许使用此项目的执行设置？"),
      detail: [
        join(dir, '.agent-hub.json'),
        tr("这些设置可能指定本机程序、权限或验收命令，打开项目时就可能启动指定的程序。仅在检查文件并确认来源后启用。"),
        fields
          .slice(0, 12)
          .map((field) => '• ' + JSON.stringify(field).slice(1, -1).slice(0, 110))
          .join('\n') + (fields.length > 12 ? tr("\n…共 ") + fields.length + tr(" 个字段") : ''),
        tr("限制模式会忽略这些字段。项目的普通偏好仍可用。可在「配置 → 项目覆盖」重新选择。"),
      ].join('\n\n'),
      buttons: revoke ? [tr("取消"), tr("撤销信任")] : [tr("限制模式"), tr("信任当前配置")],
      defaultId: 0,
      cancelId: 0,
    });
    if (quitting || (revoke && answer.response === 0)) return;
    sessions.assertFree(dir);
    decideProjectConfig(dir, fingerprint, !revoke && answer.response === 1);
  };
  const result = prompt().finally(() => pendingReviews.delete(fingerprint));
  pendingReviews.set(fingerprint, result);
  return result;
}

function registerIpc() {
  const picked = new Set<string>();
  const known = (dir: string) =>
    knownProjectPaths().includes(dir) || sessions.states.some((s) => s.path === dir) || picked.has(dir);
  const handle: typeof ipcMain.handle = (channel, listener) =>
    ipcMain.handle(channel, async (event, ...args) => {
      const checkSender = () => {
        if (event.sender !== activeView() || !event.senderFrame || event.senderFrame !== event.sender.mainFrame)
          throw new Error('拒绝非主窗口请求。');
      };
      checkSender();
      validateIpc(channel, args);
      // Probes, login and workers all need the same PATH, including during first launch.
      if (!runtime.current && !['hub:appUpdate', 'hub:desktop', 'hub:projectIndex', 'hub:getConfig',
        'hub:getOpenWorkspaces', 'hub:workspaceSearch', 'hub:projectOverview', 'hub:editorDirty',
        'hub:communityInfo', 'hub:communityStorage', 'hub:communityOpen', 'hub:communityExport',
        'hub:editorRecovery','hub:performanceSettings','hub:createStarter','hub:gitInstructions','hub:setupCheck'].includes(channel)) {
        await runtime.ensure();
        checkSender();
      }
      if (updates.installing && channel !== 'hub:appUpdate') throw new Error('正在安装新版本，请稍候。');
      if (
        /^hub:(connectionAction|launchInstall|launchLogin|coordinate|workSessions|consultations|leadDraft|references|recoverImagePlan|chat|respond|direct|setPermissionMode|controlTask|executePlan|decideReview|saveConfig|saveTeam|setHubEngine|changeMemory|cleanStorage|saveApi|localAction|leadSkills|saveUsage|saveAsset|createStarter|createProject|updateProject|deleteProject|startDevPage|savePage|startRuntime|stopRuntime|startDesktopCheck|controlDesktopCheck|desktopCases|desktopCheckPlan|startDesktopRepair|controlDesktopRepair|replayDesktopRepair|browserReplay|startBrowserCheck|controlBrowserCheck|exportArtifacts|manageSnapshot)$/.test(
          channel,
        )
      ) {
        pendingWrites++;
        return Promise.resolve()
          .then(() => listener(event, ...args))
          .finally(() => {
            pendingWrites--;
          });
      }
      return listener(event, ...args);
    });
  handle('hub:desktop', async (_e, command) => {
    const status = await desktop!.command(command);
    if (command === 'languageEn' || command === 'languageZh') refreshWindowsMenu();
    return status;
  });
  handle('hub:takeNotification', () => {
    const menu = menuTarget;
    menuTarget = undefined;
    const target = menu ?? notificationTarget;
    notificationTarget = undefined;
    if (!target || 'action' in target) return target;
    const expired = { action: 'expired' } as const;
    try {
      if (projectKey(sessions.previewRoot(target.path)) !== target.projectKey) return expired;
      const workspace = sessions.states.find(s => s.path === target.path);
      if (!workspace || !(menu ? leadLinkCurrent(target,workspace) : notificationIsCurrent(target,workspace))) return expired;
      if (target.workSessionId || target.consultationId) {
        removeAlert(notificationKey(target));
        const data = target.workSessionId ? work.command(target.path,{type:'list'})
          : sessions.consultations.command(target.path,{type:'list'});
        if (!resultLinkCurrent(target,data)) return expired;
      }
      return target;
    } catch { return expired; }
  });
  handle('hub:appUpdate', async (_e, action: UpdateAction) => {
    if (action === 'releases') {
      await shell.openExternal(releases);
      return updates.run('status');
    }
    return updates.run(action);
  });
  const getMeta = (): DesktopMeta => {
    const cfg = loadConfig();
    return {
      mode: 'electron',
      platform: process.platform,
      hubHome: hubHome(),
      projectsDir: expandHome(cfg.projectsDir),
      enrichedPath: process.env.PATH ?? '',
      nodeRuntime: runtime.current?.info,
    };
  };
  handle('hub:getMeta', getMeta);
  const inspectInstallation = setupInspector();
  const checkInstallation = () => inspectInstallation(app.isPackaged, hubHome());
  handle('hub:setupCheck', checkInstallation);
  handle('hub:gitInstructions', async () => {
    const win = attachedWindow();
    if (!win || quitting || !win.isVisible()) throw Error(tr("请在主窗口中打开安装说明。"));
    await shell.openExternal(gitHelpURL(process.platform));
  });
  handle('hub:windowsGit', async (_event, action: 'status' | 'install') => {
    if (!windows) throw new Error('仅 Windows 需要此安装步骤。');
    try {
      resolveCommand('git', []);
      return { available: true };
    } catch {
      if (action === 'status') return { available: false };
      const alias = join(process.env.LOCALAPPDATA ?? '', 'Microsoft', 'WindowsApps', 'winget.exe');
      if (!process.env.LOCALAPPDATA || !existsSync(alias)) {
        await shell.openExternal('https://git-scm.com/downloads/win');
        return { available: false, message: tr("请从 Git 官网安装 Git for Windows，再回来重新检测。") };
      }
      const result = await openInTerminal('winget.exe install --id Git.Git --exact --source winget');
      return { available: false, message: result.message };
    }
  });
  handle('hub:retryNode', async () => {
    await runtime.ensure(true);
    return getMeta();
  });

  handle('hub:listProjects', () => listProjects());
  // Opening a project and listing its siblings must never wait on Git.
  const projectStatus = new ProjectStatus();
  app.once('will-quit', () => goalInbox?.dispose());
  app.once('will-quit', () => projectStatus.dispose());
  app.once('will-quit', () => {
    if(quitting && editorDirty)continuity.detach(true);
    fileIndex.dispose();
  });
  setTimeout(()=>continuity.trim(),8000).unref();
  const community = createCommunity({
    userData: app.getPath('userData'),
    index: fileIndex,
    busy: () => quitting || updates.installing || protectedWork(),
    info: () => ({
      version: desktopPackage.version,
      platform: process.platform === 'darwin' || process.platform === 'win32' || process.platform === 'linux'
        ? process.platform : 'other',
      arch: process.arch === 'arm64' || process.arch === 'x64' ? process.arch : 'other',
      channel: updates.channel, language: desktop!.store.language, diagnostics: desktop!.store.diagnostics,
    }),
  });
  // The sender was validated at IPC entry. A reload, quit or window switch
  // while a native dialog is open must also invalidate the user's choice.
  function feedbackOwner(event: Electron.IpcMainInvokeEvent) {
    const owner = attachedWindow(), frame = event.senderFrame;
    const current = () => !!owner && !quitting && !updates.installing &&
      owner === attachedWindow() && owner.isVisible() && !owner.isMinimized() &&
      event.sender === activeView() && !!frame && frame === event.sender.mainFrame;
    if (!owner || communityDialog || !current()) throw Error(tr("请在主窗口中重试。"));
    return {owner, current};
  }
  handle('hub:communityInfo', () => community.diagnostics());
  handle('hub:communityOpen', async (event, link: CommunityLink) => {
    feedbackOwner(event);
    await shell.openExternal(communityURL(link));
  });
  handle('hub:communityExport', async (event, text: string) => {
    const {owner, current} = feedbackOwner(event);
    communityDialog = true;
    try {
      return await saveFeedback(text, async () => {
        const target = await dialog.showSaveDialog(owner, {
          title: tr("另存为新的文本文件"), defaultPath: 'Agent-Hub-feedback.txt',
          filters: [{ name: tr("纯文本"), extensions: ['txt'] }],
        });
        return target.canceled ? undefined : target.filePath;
      }, current);
    } finally { communityDialog = false; }
  });
  let inspection = 0;
  handle('hub:communityStorage', async (event, action: CommunityStorageAction) => {
    if (action.type === 'inspect') {
      if (communityDialog) throw Error(tr("请在主窗口中重试。"));
      const request = ++inspection;
      const [report, totals] = await Promise.all([
        community.storage(),
        inventory(app.getPath('userData'), hubHome(), () => request === inspection && !quitting),
      ]);
      if (request !== inspection || communityDialog) throw Error(tr("存储内容已变化，请刷新后重新选择。"));
      report.groups.push(...totals.groups);
      report.incomplete ||= totals.incomplete;
      await endedTrials.inspect(report);
      report.busy ||= protectedWork() || fileIndex.size > 0 || updates.installing || quitting;
      if (request !== inspection || communityDialog) throw Error(tr("存储内容已变化，请刷新后重新选择。"));
      return report;
    }
    const {owner, current} = feedbackOwner(event);
    communityDialog = true;
    try {
      ++inspection;
      if (endedTrials.accepts(action.token)) {
        const result = await endedTrials.clean(action.token, async (bytes, count) => {
          if (!current()) return false;
          const response = await dialog.showMessageBox(owner, {
            type: 'warning', message: tr("将已结束的试运行副本移至回收站？"),
            detail: tr("共 {0} 份，约 {1}。仅处理本次启动后自动清理失败的临时副本。清空回收站后才会释放空间。", count, fileSize(bytes)),
            buttons: [tr("取消"), tr("移至回收站")], defaultId: 0, cancelId: 0,
          });
          return response.response === 1 && current();
        });
        return {groups: [], incomplete: false, busy: protectedWork(), result, cancelled: !result};
      }
      const report = await community.clean(action.token, async (bytes, count) => {
        if (!current()) return false;
        const response = await dialog.showMessageBox(owner, {
          type: 'warning', message: tr("清理本机文件名索引？"),
          detail: tr("将移除 {0} 份索引，约 {1}。搜索时将重新生成。项目、草稿和历史记录会保留。", count, fileSize(bytes)),
          buttons: [tr("取消"), tr("清理索引")], defaultId: 0, cancelId: 0,
        });
        return response.response === 1 && current();
      });
      if (!report.result) report.cancelled = true;
      return report;
    } finally { communityDialog = false; }
  });
  handle('hub:performanceSettings', async (_e, command)=>{
    try{return await continuity.handle(command);}
    catch{throw Error(tr("无法访问本机工作区存储，请检查目录权限后重试。"));}
  });
  handle('hub:editorRecovery', (_e, command)=>quitting
    ? {ok:false,reason:'stale'} : continuity.recovery(command));
  handle('hub:openingDraft', (_e, dir:string, key:string) => {
    // Only the workspace already opened after migration and configuration review.
    const state = sessions.states.find(row => row.path === dir);
    if (!state || projectKey(dir) !== key) return;
    sessions.previewRoot(dir);
    return {
      conversationId: state.conversationId,
      text: sessions.leadDraft(dir,state.conversationId),
      recent: state.messages.slice(-8).map(({role,id,content}) =>
        ({role,id,content:content.length > 2000 ? content.slice(0,2000)+'…' : content})),
    };
  });
  handle('hub:projectEnvironment', async (_e,source) => {
    const check = () => {
      const root=sessions.previewRoot(source.dir);
      if(projectKey(root)!==source.projectKey)throw Error(tr("项目或版本已变化，请重新打开并核对来源。"));
      return root;
    };
    const info=await projectEnvironment(check(),runtime.current?.info);
    check();
    return info;
  });
  handle('hub:repository', async (_e, source, command) => {
    const mutation = !['status','diff'].includes(command.type);
    const win = mainWindow;
    if (mutation) savingFiles++;
    try {
      return await projectRepository({
        root: dir=>sessions.previewRoot(dir),
        lock:(dir,run)=>sessions.withIdleProject(dir,run),
        blocked:()=>editorDirty || savingFiles>1 || quitting || updates.installing ||
          !win || win!==mainWindow || win.isDestroyed() || !win.isVisible(),
        confirm:async (root,repo,action)=>{
          if(!win || win.isDestroyed() || !win.isVisible()) return false;
          const caption = action.type==='commit' ? tr("仅提交所选文件") :
            action.type==='create' ? tr("创建并切换分支") : action.type==='switch' ? tr("切换分支") :
            action.type==='merge' ? tr("快进合并") : tr("撤销最近一次提交");
          const scope = action.type==='commit' ? action.message+'\n\n'+action.paths.join('\n') :
            action.type==='revert' ? tr("会新增撤销提交并更新工作区，保留原有历史。") :
              tr("目标分支 {0}",action.branch);
          const result = await dialog.showMessageBox(win,{
            type:'warning', message:caption,
            detail:root+'\n'+repo.branch+' · '+(repo.head?.slice(0,12)??'—')+'\n\n'+scope+'\n\n'+
              tr("仅更改本地 Git 仓库。切换版本可能使待审阅的候选失效。"),
            buttons:[tr("取消"),caption],defaultId:0,cancelId:0,
          });
          return result.response===1;
        },
      },source,command);
    } finally {
      if (mutation) {
        savingFiles--;
        try {fileIndex.invalidate(sessions.previewRoot(source.dir));} catch {/* closed */}
      }
    }
  });
  handle('hub:previewVisible', (_e, token,visible) => pageView.visible(token,visible));
  handle('hub:debugPage', async (_e, source,token,command) => {
    const valid = () => !quitting && attachedWindow()?.isVisible() &&
      projectKey(sessions.previewRoot(source.dir))===source.projectKey;
    if(command.type==='detach')return pageView.inspect(source,token,command);
    try {
      if (valid()) {
        const value = await pageView.inspect(source,token,command);
        if(valid())return value;
      }
    } catch {throw Error(tr("调试状态已改变，请刷新后重试。"));}
    finally {
      let stale = true;
      try { stale = !valid(); } catch { /* project closed */ }
      if(stale)await pageView.inspect(source,token,{type:'detach'}).catch(()=>{});
    }
    return null;
  });
  handle('hub:terminal', (_e, command) => terminals.handle(command));
  handle('hub:editorDirty', (_e, dirty: boolean) => { editorDirty = dirty; });
  handle('hub:cancelEditorSearch', (_e,ticket:string) => fileIndex.cancel(ticket));
  handle('hub:editor', async (event, command: EditorCommand) => {
    if (command.type === 'save') savingFiles++;
    try {
      return await editorCommand(sessions, work, command, () => quitting || updates.installing,fileIndex,
        progress=>{if(activeView() === event.sender)
          event.sender.send('hub:editorProgress',progress)});
    } finally {
      if (command.type === 'save') savingFiles--;
    }
  });
  handle('hub:workspaceSearch', (_e, query:import('../src/shared/workspaceSearch.js').WorkspaceQuery)=>library.search(query));
  handle('hub:projectIndex', () => listProjects([], 'index'));
  const canReadGit=passiveGit();
  handle('hub:projectStatus', async (_e, dir:string, key:string) => {
    sessions.previewRoot(dir);
    if (!await canReadGit()) return {kind:'unavailable',missingGit:true};
    sessions.previewRoot(dir);
    return projectStatus.read(dir,key);
  });
  handle('hub:projectOverview', async () => {
    const runs = listHistoricalRuns();
    return { projects: await listProjects(runs, 'metadata'), runs };
  });

  // A path typed into a text field does not provide the same user-selected
  // directory context to macOS child processes as an NSOpenPanel selection.
  // Confirm only this identity. Never add a mismatched folder to "picked".
  let choosingFolder = false;
  async function selectProjectFolder(dir:string, key:string, importing:boolean) {
    if (quitting || choosingFolder || projectKey(dir)!==key) throw Error(tr("请重新核对原项目文件夹。"));
    choosingFolder=true;
    try {
      const result=await dialog.showOpenDialog(mainWindow!, {
        defaultPath:dir,
        properties:['openDirectory','dontAddToRecent'],
        message:importing ? tr("请确认要导入的项目文件夹。") : tr("请重新选择当前项目文件夹，然后再次检查 Git。"),
        buttonLabel:importing ? tr("导入") : tr("确认文件夹"),
      });
      if (result.canceled || quitting) return false;
      if (result.filePaths.length!==1 || projectKey(dir)!==key || projectKey(result.filePaths[0])!==key)
        throw Error(tr("请重新核对原项目文件夹。"));
      return true;
    } finally { choosingFolder=false; }
  }
  handle('hub:confirmProjectFolder', async (_e, dir:string, key:string) => {
    if (process.platform!=='darwin') return false;
    const root=sessions.previewRoot(dir);
    const confirmed=await selectProjectFolder(dir,key,false);
    return confirmed && sessions.previewRoot(dir)===root;
  });
  handle('hub:pickFolder', async (): Promise<string | null> => {
    const res = await dialog.showOpenDialog(mainWindow!, {
      properties: ['openDirectory', 'createDirectory'],
      title: tr("选择项目目录"),
    });
    if (res.canceled || !res.filePaths.length) return null;
    picked.add(resolve(res.filePaths[0]!));
    return res.filePaths[0]!;
  });

  handle('hub:gitAvailable', async () => (await checkInstallation()).git.state === 'ready');

  // No renderer paths, template source, commands, account or configuration
  // overrides. Grant access only to the newly created child, never its parent.
  handle('hub:createStarter', async (event):Promise<StarterReply> => {
    const win = attachedWindow();
    if (quitting || choosingFolder || !win) return {ok:false,reason:'busy'};
    const frame = event.senderFrame;
    const current = () => !quitting && !updates.installing && win === attachedWindow() &&
      event.sender === activeView() && frame && !frame.isDestroyed() && frame === event.sender.mainFrame;
    choosingFolder = true;
    let writing = false;
    try {
      const selection = await dialog.showOpenDialog(win,{
        title:tr("选择示例项目的存放位置"),
        buttonLabel:tr("在此新建示例"),
        message:tr("将在所选位置新建独立的专注花园文件夹。如果 Git 可用，将为示例创建初始提交。"),
        properties:['openDirectory','createDirectory','dontAddToRecent'],
      });
      if (!current() || selection.canceled) return {ok:false,reason:'cancelled'};
      if (selection.filePaths.length !== 1) return {ok:false,reason:'location'};
      const {git} = await checkInstallation();
      if (!current()) return {ok:false,reason:'cancelled'};
      const locale = language() === 'en' ? 'en' : 'zh';
      // Let the user cancel the picker freely. Once the first write is possible,
      // use the editor's quit guard until the sample has been registered.
      writing = true;
      savingFiles++;
      const result = await createStarter(selection.filePaths[0], locale, git.state === 'ready');
      try {
        if (!current() || projectKey(result.dir)!==result.projectKey) return {ok:false,reason:'register'};
        sessions.assertFree(result.dir);
        const suffix = /^Agent-Hub-Starter-(\d+)$/.exec(basename(result.dir))?.[1];
        recordRecentProject(result.dir, (locale === 'en' ? 'Focus Garden' : '专注花园') + (suffix ? ' ' + suffix : ''));
        const project = await inspectProject(result.dir,'recent',new Date().toISOString(),undefined,undefined,'metadata');
        if (project.projectKey!==result.projectKey) return {ok:false,reason:'register'};
        return {ok:true,project,isGit:result.isGit,
          ...(git.state === 'timeout' || result.gitTimedOut ? {gitTimedOut:true as const} : {})};
      } catch { return {ok:false,reason:'register'}; }
    } catch (error) {
      return {ok:false,reason:error instanceof StarterError ? error.code : 'create'};
    } finally {
      if (writing) savingFiles--;
      choosingFolder = false;
    }
  });
  const unfinished = new Map<string, string>();
  const folderKey = (dir: string) => {
    const stat = statSync(dir, { bigint: true });
    return [stat.dev, stat.ino, stat.birthtimeNs].join('-');
  };
  handle('hub:createProject', async (_e, input: string | CreateProjectInput, team?: InitialTeam) => {
    const cfg = loadConfig();
    const opts = typeof input === 'string' ? { name: input } : input;
    const existing = opts.existingDir && resolve(expandHome(opts.existingDir.trim()));
    const continued = !!existing && unfinished.has(existing) && opts.initGit === false && !opts.context &&
      unfinished.get(existing) === folderKey(existing);
    if (existing && team && !continued) throw Error('导入项目时请保留原团队，在项目内调整成员。');
    if (opts.existingDir && !continued) {
      const target = resolve(expandHome(opts.existingDir.trim()));
      const needsConfirmation = !known(target);
      const mac = process.platform === 'darwin';
      const expected = needsConfirmation && mac ? projectKey(target) : undefined;
      if (expected && !await selectProjectFolder(target, expected, true)) throw Error(tr("已取消导入。"));
      if (needsConfirmation && (!mac || opts.initGit)) {
        const answer = await dialog.showMessageBox(mainWindow!, {
          type: 'question',
          message: tr("导入此文件夹？"),
          detail: target + (opts.initGit ? tr("\n如尚未使用 Git，将初始化并提交未忽略的文件。") : ''),
          buttons: [tr("取消"), tr("导入")],
          defaultId: 0,
          cancelId: 0,
        });
        if (answer.response !== 1 || quitting) throw new Error(tr("已取消导入。"));
        if (expected && projectKey(target)!==expected) throw Error(tr("请重新核对原项目文件夹。"));
      }
    }
    sessions.assertFree(opts.existingDir?.trim() || join(expandHome(cfg.projectsDir), opts.name.trim()));
    let dir: string;
    try {
      dir = await coreCreateProject(input, cfg);
    } catch (error) {
      if (!(error instanceof ProjectSetupError)) throw error;
      dir = resolve(error.createdDir);
      unfinished.set(dir, folderKey(dir));
      return { ...(await inspectProject(dir, 'projectsDir', undefined, undefined, undefined, 'metadata')), setupError: error.message };
    }
    if (continued && unfinished.get(dir) !== folderKey(dir)) throw Error('文件夹已经改变，请重新选择项目。');
    unfinished.delete(dir);
    if (team) saveTeam(dir, { ...team, reviewer: team.lead, review: cfg.review,
      compactContext: cfg.compactContext, parallelWorkers: cfg.parallelWorkers, concurrency: cfg.concurrency });
    if (existing && !continued) updateProjectMeta({ dir, name: opts.name });
    recordRecentProject(dir);
    return inspectProject(dir, 'projectsDir', new Date().toISOString(), undefined, undefined, 'metadata');
  });

  handle('hub:updateProject', async (_e, input: UpdateProjectInput) => {
    if (!known(resolve(expandHome(input.dir)))) throw new Error('请先导入此项目。');
    sessions.assertFree(input.dir);
    const dir = updateProjectMeta(input);
    sessions.updateContext(dir);
    const runs = listHistoricalRuns(dir);
    const runMap = new Map([[dir, { count: runs.length, lastRunAt: runs[0]?.startedAt }]]);
    return inspectProject(dir, 'recent', undefined, runMap, undefined, 'metadata');
  });

  handle('hub:deleteProject', async (_e, dir: string, moveToTrash?: boolean) => {
    if (!knownProjectPaths().includes(resolve(expandHome(dir))) && !sessions.states.some((s) => s.path === dir))
      throw new Error('请先导入此项目。');
    const removed = await sessions.remove(dir, async () => {
      work.forget(dir);
      browserCenter.forget(dir);
      desktopChecks.forget(dir);
      terminals.close(dir);
      await trials.stopProject(dir);
      const trash = (target: string) => shell.trashItem(target);
      const trashChats = moveToTrash ? prepareWorkspaceTrash(dir) : undefined;
      const trashMemory = moveToTrash ? prepareMemoryTrash(dir) : undefined;
      const trashArtifacts = moveToTrash ? prepareArtifactTrash(dir) : undefined;
      const res = await removeProjectEntry(dir, !!moveToTrash, trash);
      if (moveToTrash) {
        await trashChats?.(trash);
        await trashMemory?.(trash);
        await trashArtifacts?.(trash);
      }
      return res;
    });
    clearAlert(resolve(expandHome(dir)));
    desktop?.changed();
    return removed;
  });

  handle('hub:openProject', async (_e, dir: string, reuseOverview = false, expectedKey?:string, teamFirst = false, knownState?: KnownWorkspace): Promise<ReopenedProject> => {
    const resolved = resolve(expandHome(dir));
    if (!existsSync(resolved) || !statSync(resolved).isDirectory()) throw new Error(`目录不存在：${resolved}`);
    if (!known(resolved)) throw new Error('请通过文件夹选择器打开或导入项目。');
    const checkSearchTarget = () => {
      if (expectedKey && projectKey(resolved)!==expectedKey) throw Error(tr("项目已更换，请重新搜索。"));
    };
    checkSearchTarget();
    await offerMigration(mainWindow!, resolved);
    checkSearchTarget();
    await reviewConfig(resolved);
    checkSearchTarget();
    if (quitting) throw new Error('正在退出。');
    const config = getConfigSnapshot(resolved);
    const lastOpenedAt = registerProject(resolved);
    picked.delete(resolved);
    const session = await openWithRecovery(mainWindow!, sessions, resolved);
    const saved=session.workspace.state;
    const targets=saved.messages.filter(m=>m.coordinationId).slice(-50);
    if(targets.length)setImmediate(()=>{
      if(quitting || session.workspace.state.conversationId!==saved.conversationId)return;
      try {
        const ids=new Map(targets.map(m=>[m.coordinationId!,m.id]));
        for(const n of work.savedGoals(resolved,saved.conversationId,ids)) inbox().upsert(n);
      } catch { /* A closed or replaced project has no actionable notices here. */ }
    });
    desktop?.changed();
    const changed = session.hub && !session.workspace.busy && (session.connectionsChanged ||
      JSON.stringify(config.effective.agents) !== JSON.stringify(session.hub.config.agents));
    if (session.hub && !session.workspace.busy) sessions.updateContext(resolved);
    const raw = changed
      ? await sessions.detect(resolved)
      : (session.hub?.statuses ?? (await sessions.detect(resolved)));
    const pendingAccounts=!!session.hub && AGENT_IDS.some(id=>!raw.some(s=>s.id===id));
    const extra=pendingAccounts&&!teamFirst?await sessions.completeAccounts(resolved,session.identity):[];
    checkSearchTarget();
    const runs = reuseOverview ? [] : listHistoricalRuns(resolved);
    const runMap = new Map([[resolved, { count: runs.length, lastRunAt: runs[0]?.startedAt }]]);
    const project = await inspectProject(resolved, 'recent', lastOpenedAt, runMap, undefined, 'metadata');
    sessions.previewRoot(resolved);
    return {
      project,
      statuses: buildAgentSnapshots(runtime, extra.length?[...raw,...extra]:raw, resolved),
      ...(pendingAccounts && teamFirst ? {pendingAccounts:true} : {}),
      config,
      workspace: sameSnapshot(knownState, session.identity, session.workspace.state) ? undefined : session.workspace.state,
      leadReady:
        !!session.hub && !providerPaused(session.hub.config.lead) &&
        raw.some((s) => !providerPaused(s.id) && config.effective.enabledAgents.includes(s.id) && s.installed && s.auth !== 'missing'),
      leadError: session.error,
    };
  });

  const controls = new ConnectionControls({
    guard: guardConnections,
    async inspect(id) {
      const status = await createAdapters(loadConfig())[id].detect({ ping: false });
      return buildAgentSnapshots(runtime, [status], undefined, true)[0]!;
    },
    async confirm(id, action, signal) {
      const win = mainWindow;
      if (quitting || !win || win.isDestroyed() || !win.isVisible()) return false;
      const install = action === 'install';
      const guide = install && id === 'gemini';
      const response = await dialog.showMessageBox(win, {
        type: 'question',
        message: guide ? tr("查看 Google 官方安装说明？") :
          install ? tr("安装或更新 ") + agentMeta(id).name + '？' : tr("保存 DeepSeek API 密钥？"),
        detail: guide ? tr("将在系统浏览器打开 Antigravity 官方安装指南。安装完成后，请返回这里重新检测。") : install
          ? tr("将从 npm 官方源下载并安装到 Agent Hub 的工具目录。安装期间可以取消，已经写入的文件可能保留。")
          : tr("密钥将以明文写入 DSH 用户目录，并替换已有的 DeepSeek 密钥。其他使用此配置的程序也会受到影响。调用由 DeepSeek 单独计费。"),
        buttons: [tr("取消"), guide ? tr("打开指南") : install ? tr("继续安装") : tr("确认保存")], defaultId: 0, cancelId: 0, signal,
      });
      return response.response === 1 && win === mainWindow && !win.isDestroyed() && !signal.aborted;
    },
    setup(id, action, signal, progress) {
      if (id === 'gemini' && action === 'install') {
        return shell.openExternal('https://antigravity.google/docs/install/?tab=cli')
          .then(() => ({ ok: false, message: tr("请按官方指南安装 Antigravity，完成后重新检测。") }));
      }
      const bin = agentMeta(id).cli;
      if (action === 'login' && loadConfig().agents[id].bin !== bin)
        return Promise.resolve({ok:false,message:tr("使用了自定义程序，请先在官方客户端登录，再重新检测。")});
      return runNativeSetup({ id, action, signal, progress, runtime, bin });
    },
    changed(id, disabled) {
      resetProviderQuota(id);
      if (disabled && (id === 'ollama' || id === 'lmstudio'))
        void localAction({ type: 'cancel', provider: id }, guardConnections);
      sessions.connectionChanged(id);
      for (const state of sessions.states) work.notify(state.path);
      activeView()?.send('hub:connectionChange', id, disabled);
    },
  });
  setProviderPolicy(id => controls.disabled(id));
  app.once('will-quit', () => controls.cancelAll());
  cancelSetup = () => controls.cancelAll();
  handle('hub:connectionAction', (_e, id: ProviderId, action: ConnectionAction, key?: string) =>
    controls.action(id, action, key));
  handle('hub:connectionProgress', (_e, id: ProviderId) => controls.progress(id));
  handle('hub:testAgent', async (_e, rawId: string, dir?: string) => {
    if (dir) assertOpenProject(dir);
    const id = assertAgentId(rawId);
    const config = loadConfig(dir);
    requireConnection(id);
    // The initial connection guide has no project yet. Its explicit test sends
    // only the fixed greeting from a new temporary directory.
    if (dir && usageSettings(dir).mode === 'local-only' && !isLocalAgent(id))
      throw new Error('仅本地模式下不能测试云端成员。');
    // The account form tests exactly the saved connection, never a project model override.
    if (isApiProvider(id)) {
      const status = await new CompatibleAdapter(undefined, id).detect({ ping: true });
      return buildAgentSnapshots(runtime, [status], dir)[0];
    }
    if (!config.enabledAgents.includes(id) && (!isProvider(id) || !!agentMeta(id).connection)) throw new Error('请先在团队设置中启用该 Agent。');
    const status = await createAdapters(config)[id].detect({ ping: true });
    const passed = status.installed && status.auth === 'ok' && status.pingPassed !== false &&
      (!status.pingTarget || status.pingTarget === id);
    return buildAgentSnapshots(runtime, [{ ...status, pingPassed: passed, pingTarget: passed ? id : undefined }], dir)[0];
  });
  handle('hub:completeAccounts', async (_e, dir:string, key:string) =>
    buildAgentSnapshots(runtime,await sessions.completeAccounts(dir,key),dir));
  handle('hub:detectAgents', async (_e, ping?: boolean, dir?: string): Promise<AgentSnapshot[]> =>
    buildAgentSnapshots(runtime, await sessions.detect(dir, !!ping), dir),
  );
  handle('hub:getRouting', (_e, dir: string) => sessions.getRouting(dir));
  handle('hub:getQuotas', (_e, force?: boolean, dir?: string, providers?: ProviderId[]) =>
    fetchAllQuotas(dir, force === true, providers));
  handle('hub:listModels', (_e, dir?: string) => listModelCatalogs(dir));

  // Keep older renderers on the same confirmed path. No terminal fallback.
  handle('hub:launchInstall', (_e, rawId: string) => controls.action(providerId(assertAgentId(rawId)), 'install'));
  handle('hub:launchLogin', (_e, rawId: string) => controls.action(providerId(assertAgentId(rawId)), 'login'));

  handle('hub:setPermissionMode', (_e, dir: string, mode: PermissionMode) => {
    if (quitting) throw new Error('正在退出。');
    assertOpenProject(dir);
    return sessions.setPermissionMode(dir, mode).finally(()=>work.notify(dir));
  });
  handle('hub:direct', (_e, dir: string, message: string, cid: string) => {
    if (quitting) throw new Error('正在退出。');
    assertOpenProject(dir);
    return sessions.direct(dir, message, cid);
  });
  handle('hub:getOpenWorkspaces', (_e, dir?:string) => dir ? sessions.states.filter(s=>s.path===dir) : sessions.states);
  handle('hub:workspaceAction', (_e, dir: string, action: WorkspaceAction) => sessions.action(dir, action));
  handle('hub:goalInbox', (_e,action:GoalInboxAction)=>inbox().handle(action));
  handle('hub:currentWork',()=>work.progress());
  handle('hub:coordinate',(_e,dir:string,cid:string,mid:string,command:import('../src/shared/coordination.js').CoordinationAction)=>{
    assertOpenProject(dir);
    if(quitting && command.type!=='stop')throw Error('正在退出。');
    return coordinator.handle(resolve(expandHome(dir)),cid,mid,command);
  });
  handle('hub:workSessions',async (_e,dir:string,command:import('../src/shared/workSessions.js').WorkCommand)=>{
    assertOpenProject(dir);
    if(quitting && command.type!=='stop')throw Error('正在退出。');
    const path=resolve(expandHome(dir));
    const state=await work.request(path,command);
    if(command.type==='run'){
      for(const [key,entry] of alerts)
        if(entry.target.path===path&&entry.target.workSessionId===command.id)removeAlert(key);
    }
    return state;
  });
  handle('hub:consultations', (_e, dir:string, command:import('../src/shared/consultations.js').ConsultationCommand) => {
    assertOpenProject(dir);
    if (quitting && command.type!=='stop') throw Error('应用正在退出。');
    const path = resolve(expandHome(dir));
    const state = sessions.consultations.command(path, command);
    if (command.type==='delete' || command.type==='send') {
      for (const [key,entry] of alerts)
        if (entry.target.path===path && entry.target.consultationId===command.id) removeAlert(key);
    }
    return state;
  });
  handle('hub:leadDraft', (_e, dir:string, cid:string, value?:string) => sessions.leadDraft(dir,cid,value));
  handle('hub:listConversations', (_e, dir: string, query: string) => sessions.conversations(dir, query));
  handle(
    'hub:chat',
    async (_e, dir: string, message: string, reviseId?: string, conversationId?: string, media?: MediaRequest) => {
      if (quitting) throw new Error('正在退出。');
      if (media && Object.hasOwn(MODES, media.mode) && provider(media.mode)) {
        const answer = await dialog.showMessageBox(mainWindow!, {
          type: 'question',
          message: tr("使用 {0} 生成？", tr(MODES[media.mode].label)),
          detail: media.mode === 'google-music' && media.files.length
            ? tr("Google API 只接收描述和提取的风格，单独计费。原音频会另行确认交由 Gemini 读取。停止等待可能无法取消计费。") + '\n\n' + message.slice(0, 200)
            : tr("描述和 {0} 个参考文件将发送给 {1}，由 API 单独计费。停止本机等待可能无法取消计费。\n\n{2}", media.files.length, provider(media.mode), message.slice(0, 200)),
          buttons: [tr("取消"), tr("确认生成")],
          cancelId: 0,
          defaultId: 0,
        });
        if (answer.response !== 1 || quitting) throw new Error('已取消 API 生成，没有发出请求。');
        media = { ...media, confirmApi: true };
      }
      return sessions.chat(dir, message, reviseId, conversationId, media);
    },
  );
  handle('hub:recoverImagePlan', (_e, dir:string,cid:string,mid:string,file:import('../../src/core/mediaTypes.js').Upload) => {
    assertOpenProject(dir);
    if (quitting) throw Error('正在退出。');
    return sessions.recoverImagePlan(resolve(expandHome(dir)),cid,mid,file);
  });
  handle('hub:references', async (_e, dir: string, command: unknown) => {
    if (quitting) throw new Error('正在退出。');
    const root = sessions.previewRoot(dir);
    return referenceLibrary(root, referenceCommand.parse(command));
  });
  const assetData = (dir:string,cid:string,id:string)=>readConversationAsset(sessions,dir,cid,id);
  handle('hub:readAsset', async (_e, dir: string, cid: string, id: string) => (await assetData(dir, cid, id)).bytes);
  handle('hub:saveAsset', async (_e, dir: string, cid: string, id: string) => {
    const { asset, bytes } = await assetData(dir, cid, id);
    const result = await dialog.showSaveDialog(mainWindow!, { title: tr("另存为"), defaultPath: asset.name });
    if (!result.canceled && result.filePath) await writeFile(result.filePath, bytes);
  });

  const confirmRun: Preflight = async (hub, signal, resumeId, retryPlan, reviewLimit, parallel,pausedMode) => {
    let reason = '';
    const isolation = await pickMode(hub.cwd, 'auto', (message) => {
      reason = message;
    });
    signal.throwIfAborted();
    const mode = sessions.states.find(s => s.path === hub.cwd)?.permissionMode;
    const settings = hub.config.verification;
    const commands = discoverChecks(hub.cwd, settings);
    if(pausedMode && pausedMode!=='worktree'){
      if(!mainWindow||mainWindow.isDestroyed()||quitting)throw new Error('窗口已关闭，已取消恢复。');
      const result=await dialog.showMessageBox(mainWindow,{
        type:'warning',signal,message:pausedMode==='snapshot'?tr("恢复上次等待中的快照任务？"):tr("在原目录继续未完成的任务？"),
        detail:[hub.cwd,
          pausedMode==='snapshot'?tr("核对原目录和快照后，恢复未完成的工作，交付时仍需审阅。"):tr("改动直接写入原目录。撤销仅覆盖恢复后可以备份的改动。请先核对中断前的操作。"),
          mode==='full'?tr("完全访问权限已开启，可操作项目外的文件。"):'',
          tr("会重新显示待处理问题。未保存完成进度的其他任务可能重新启动，请先确认外部操作没有重复执行的风险。"),
          settings.enabled?tr("本机将运行项目检查，包括新生成的脚本。"):'',
          ...commands.map(c=>'• '+c.name)].filter(Boolean).join('\n\n'),
        buttons:[tr("返回"),tr("恢复任务")],cancelId:0,defaultId:0,
      });
      signal.throwIfAborted();
      if(result.response!==1)throw new Error('已返回计划，未运行任务。');
      return pausedMode;
    }
    if ((resumeId || retryPlan) && isolation !== 'worktree') throw new Error('恢复需要干净的 Git 工作区。');
    const offerSnapshot = !!reason && (await canSnapshot(hub.cwd));
    if (reason || settings.enabled || resumeId || retryPlan || reviewLimit || mode === 'full') {
      const warning = [
        hub.cwd,
        mode === 'full'
          ? tr("完全访问权限已开启。执行成员可操作原目录和项目外的文件，这些改动可能无法审阅和撤销。")
          : mode === 'ask' ? tr("每次任务调用和每条验收命令会分别请求你批准。") : '',
        offerSnapshot
          ? tr("选择快照将复制 Git 项目文件，跳过忽略的未跟踪文件、.env、常见密钥与数据库文件。验收后等待你审阅，采纳时只回写差异并保留暂存区。原目录串行会直接改动文件，无法事先审阅。将尝试为普通文件在本机保存撤销副本，敏感或过大的文件可能无法撤销。运行期间请勿同时编辑。")
          : reason
            ? reason +
              tr(" 改动会直接写入当前目录，无法事先审阅。将尝试为普通文件在本机保存撤销副本，敏感或过大的文件可能无法撤销。运行期间请勿同时编辑。可返回并先自行提交改动。")
            : tr("在独立副本中执行。副本内的改动可逐文件审阅，点击「采纳」后写回原项目。验收失败时会保留候选版本。"),
        resumeId ? tr("恢复上一次成功提交并重新执行未完成的任务。") : '',
        retryPlan
          ? tr("保留原失败现场。已交付任务不会重跑，以下任务将按当前配置在新副本中执行。\n{0}", retryPlan.tasks.map((t) => '• ' + t.id + ' ' + t.title).join('\n'))
          : '',
        reviewLimit
          ? isolation === 'worktree'
            ? tr("动态计划调整已开启。Lead 最多额外复核 {0} 次，可为未开始的任务补充说明和前置依赖。", reviewLimit)
            : tr("原目录执行会跳过动态计划调整。")
          : '',
        isolation === 'worktree' && hub.config.maxTaskRetries
          ? tr("网络或服务故障时每项任务最多自动重试 {0} 次，可能额外消耗额度。", hub.config.maxTaskRetries)
          : '',
        hub.config.hubWorkers?.length
          ? tr("Hub Agent 仅在隔离副本内执行，每次最多 {0} 轮模型请求。Git 和工具检查另行确认。", HUB_TURN_LIMIT)
          : '',
        settings.enabled
          ? tr("在本机执行项目检查（含新生成的脚本），仅在隔离副本中自动修复，最多 {0} 轮。原目录模式不自动修复。请仅对可信项目继续。", settings.maxRepairRounds)
          : tr("自动验收已关闭。"),
        ...commands.map((c) => '• ' + c.name),
      ]
        .filter(Boolean)
        .join('\n\n');
      if (!mainWindow || mainWindow.isDestroyed() || quitting) throw new Error('窗口已关闭，已取消执行。');
      signal.throwIfAborted();
      const answer = await dialog.showMessageBox(mainWindow, {
        signal,
        type: reason ? 'warning' : 'question',
        message: offerSnapshot
          ? tr("有未提交改动，选择执行方式")
          : retryPlan
            ? tr("确认重跑未完成任务")
            : reason
              ? tr("直接在原目录执行？")
              : tr("确认执行与验收"),
        detail: warning,
        buttons: offerSnapshot
          ? [parallel ? tr("快照并行") : tr("快照执行"), tr("返回计划"), tr("原目录串行")]
          : [retryPlan ? tr("重跑任务") : reason ? tr("在原目录执行") : tr("执行并验收"), retryPlan ? tr("取消") : tr("返回计划")],
        defaultId: 1,
        cancelId: 1,
      });
      signal.throwIfAborted();
      if (offerSnapshot && answer.response === 0) return 'snapshot';
      if (offerSnapshot && answer.response === 2) return 'in-place';
      if (answer.response !== 0) throw new Error('已返回计划，未运行任务。');
    }
    return isolation;
  };
  handle('hub:helpRecipient',(_e,dir:string,cid:string,id:string) => {
    assertOpenProject(dir);
    return sessions.helpRecipient(dir,cid,id);
  });
  handle('hub:respond',(_e,dir:string,cid:string,input:import('../src/shared/types.js').HelpResponse,confirmation?:string)=>{
    if(quitting)throw new Error('正在退出。');
    assertOpenProject(dir);
    return sessions.respond(dir,cid,input,confirmRun,confirmation);
  });
  handle('hub:controlTask', (_e, dir: string, cid: string, command: import('../src/shared/types.js').TaskCommand) => {
    if (quitting) throw new Error('正在退出。');
    assertOpenProject(dir);
    return sessions.controlTask(dir, cid, command);
  });
  handle('hub:executePlan', (_e, dir: string, messageId: string, resumeId?: string, retryId?: string) => {
    if (quitting) throw new Error('正在退出。');
    return sessions.execute(dir, messageId, resumeId, confirmRun, retryId);
  });

  handle('hub:listRuns', (_e, filterCwd?: string) => listHistoricalRuns(filterCwd));
  const reviewFor = (id: string) => {
    const record = reviewRecord(id);
    if (!known(record.cwd)) throw new Error('请先重新打开这次任务的项目。');
    return record;
  };
  handle('hub:reviewRecovery', (_e, id: string) => {
    const record = deliveryRecord(id);
    if (!known(record.cwd)) throw new Error('请先重新打开这次任务的项目。');
    return reviewRecovery(id);
  });
  handle('hub:changeList', (_e, id: string, task?: string) => changeList(reviewFor(id), task));
  handle('hub:filePatch', (_e, id: string, file: string, task?: string) => filePatch(reviewFor(id), file, task));
  const decisionFor = (id: string, action: ReviewAction) => {
    if (action === 'undo') {
      const record = deliveryRecord(id);
      if (!known(record.cwd)) throw new Error('请先重新打开这次任务的项目。');
      if (record.run.mode === 'in-place' && record.d.undoKey) return { ...record, range: { head: record.d.undoKey } };
    }
    return reviewFor(id);
  };
  handle('hub:decideReview', async (_e, id: string, head: string, action: ReviewAction) => {
    if (!mainWindow || mainWindow.isDestroyed() || quitting) throw new Error('应用正在退出。');
    const { cwd, range, d, run } = decisionFor(id, action);
    if (head !== range.head) throw new Error('版本已经变化，请重新打开审阅。');
    if (action === 'accept' && (d.verification.status === 'failed' ||
        d.verification.checks?.some(c => c.state === 'failed'))) throw Error('检查未通过，请先修正再采纳。');
    sessions.assertFree(cwd);
    const recovery = await reviewRecovery(id);
    if (recovery && !recovery.actions.includes(action)) throw new Error(recovery.reason);
    const files = action === 'undo' && d.recovery ? d.recovery.undoFiles : d.verification.files;
    const label = { accept: tr("采纳"), discard: tr("丢弃"), undo: tr("撤销") }[action];
    const detail = [
      cwd,
      id + ' · ' + files.length + tr(" 个文件 · ") + range.head.slice(0, 10),
      recovery ? recovery.reason : action === 'accept'
        ? [
            run.results.some((r) => !r.ok) ? tr("有任务未完成，只会应用候选版本中的成功改动。") : '',
            d.verification.status !== 'passed' ? tr("本次改动未通过完整验证，请确认已检查相关文件。") : '',
            run.mode === 'snapshot' ? tr("仅写入本次差异，保留原有暂存内容。") : tr("将当前分支快进到审阅的版本。"),
          ]
            .filter(Boolean)
            .join('\n')
        : action === 'discard'
          ? tr("丢弃本次候选版本。原项目不变，失败任务的独立目录会保留。")
          : run.mode === 'in-place'
            ? (d.recovery ? tr("仅撤销最近一次恢复执行后的改动。中断前的改动会保留。") : tr("将恢复原文件并移除本次新增的文件。")) +
              tr("运行期间你或其他程序做的修改也可能被撤销。交付后文件若有变化，撤销将停止。\n\n") +
              files.slice(0, 6).join('\n') +
              (files.length > 6 ? '\n…' : '')
            : run.mode === 'snapshot'
              ? tr("反向应用本次差异，保留原来的未提交内容和暂存区。")
              : tr("新增一条恢复提交，文件将回到这次执行前的状态。已有 Git 历史会保留。"),
    ].join('\n\n');
    const answer = await dialog.showMessageBox(mainWindow, {
      type: action === 'accept' && d.verification.status === 'passed' ? 'question' : 'warning',
      message: tr("确认{0}本次改动？", label),
      detail,
      buttons: [tr("{0}改动", label), tr("取消")],
      defaultId: 1,
      cancelId: 1,
    });
    if (answer.response !== 0 || quitting) return null;
    if (decisionFor(id, action).cwd !== cwd) throw new Error('项目发生变化。');
    await trials.stopProject(cwd);
    const decided=await sessions.decide(cwd, id, head, action).finally(()=>work.notify(cwd));
    for(const n of goalInbox?.handle({type:'list'}).items??[]) {
      if(n.dir===cwd && n.runId===id && n.kind==='review')goalInbox?.remove(n.id);
    }
    return decided;
  });
  handle('hub:getRunDetail', (_e, runId: string) => getHistoricalRunDetail(runId, true));
  handle('hub:readRunLog', (_e, runId: string, name: string) => readRunLog(runId, name));

  handle('hub:listArtifacts', (_e, query) => results.list(query));
  handle('hub:artifactAttachment', (_e, item) => results.attachment(item));
  handle('hub:getArtifact', (_e, item) => results.read(item));
  handle('hub:exportArtifacts', (_e, options) => results.export(options));
  handle('hub:artifactSnapshots', (_e, dir: string) => {
    sessions.previewRoot(dir);
    return artifacts.snapshots(dir);
  });
  handle('hub:manageSnapshot', (_e, dir: string, id: string, action: 'pin' | 'unpin' | 'clear') => {
    sessions.previewRoot(dir);
    return sessions.withIdleProject(dir, async () => {
      const item = (await artifacts.snapshots(dir)).find((row) => row.runId === id);
      if (!item) throw Error('成果快照已失效，请刷新。');
      if (action !== 'clear') return artifacts.pinSnapshot(dir, id, action === 'pin');
      if (item.pinned) throw Error('请先取消固定。');
      const answer = await dialog.showMessageBox(mainWindow!, {
        type: 'warning',
        message: tr("移除这次交付的历史快照？"),
        detail: [
          id,
          item.count + tr(" 份文件 · ") + fileSize(item.size),
          tr("历史预览可能不再可用。当前项目、对话及撤销备份会保留。"),
        ].join('\n'),
        buttons: [tr("取消"), tr("移除快照")],
        defaultId: 0,
        cancelId: 0,
      });
      if (answer.response !== 1 || quitting) return;
      sessions.previewRoot(dir);
      await artifacts.clearSnapshots(dir, [id]);
    });
  });
  handle('hub:startBrowserCheck', (_e, request: CheckRequest) => browserCenter.start(request));
  handle('hub:browserReplay', (_e, dir, change) => browserCenter.replay(dir, change));
  handle('hub:browserCheckStatus', (_e, id: string) => browserCenter.status(id));
  handle('hub:controlBrowserCheck', (_e, id: string, command: CheckCommand) => browserCenter.control(id, command));
  handle('hub:browserCheckShot', (_e, id: string, shot: string) => browserCenter.shot(id, shot));
  handle('hub:latestBrowserCheck', (_e, source: PreviewSource) => browserCenter.latest(source));
  handle('hub:startDesktopCheck', (_e, request: DesktopCheckRequest) => desktopChecks.start(request));
  handle('hub:desktopCheckStatus', (_e, id: string) => desktopChecks.status(id));
  handle('hub:controlDesktopCheck', (_e, id: string, command: CheckCommand) => desktopChecks.control(id, command));
  handle('hub:desktopCheckShot', (_e, id: string, shot: string) => desktopChecks.shot(id, shot));
  handle('hub:desktopCheckHistory', (_e, source: PreviewSource) => desktopChecks.history(source));
  handle('hub:desktopCheckPlan', (_e, source: PreviewSource, save?: DesktopCase[]) => desktopChecks.plan(source, save));
  handle('hub:desktopCases', (_e, dir, change) => desktopCases(sessions.previewRoot(dir), change));
  handle('hub:prepareDesktopRepair', (_e, request) => repairs.prepare(request));
  handle('hub:startDesktopRepair', (_e, request) => repairs.start(request));
  handle('hub:desktopRepairs', (_e, scope) => repairs.list(scope));
  handle('hub:replayDesktopRepair', (_e, scope, id, failedOnly) => repairs.replay(scope,id,failedOnly));
  handle('hub:controlDesktopRepair', (_e, scope, id, command) => repairs.control(scope,id,command));
  handle('hub:detectRuntime', (_e, source) => trials.detect(source));
  handle('hub:startRuntime', (_e, request) => trials.start(request));
  handle('hub:getRuntimeStatus', (_e, id: string) => trials.status(id));
  handle('hub:stopRuntime', (_e, id: string) => trials.stop(id));
  handle('hub:showRuntime', (_e, id: string, token: string, bounds: PreviewBounds, docs?: boolean) =>
    trials.show(id, token, bounds, docs),
  );
  const resolveSource = ({ dir, runId }: PreviewSource) => resolvePreviewRoot(sessions.previewRoot(dir), runId);
  handle('hub:projectPreviews', async (_e, source: PreviewSource) => projectPreviews(await resolveSource(source)));
  handle('hub:projectMedia', async (_e, source: PreviewSource, name: string) =>
    projectMedia(await resolveSource(source), name),
  );
  handle('hub:startDevPage', (_e, request: DevPageRequest) => {
    if (quitting || !attachedWindow()?.isVisible()) throw new Error('请在主窗口打开项目预览。');
    return trials.startVite(request);
  });
  handle('hub:devPageStatus', (_e, token: string) => pageView.status(token));
  handle('hub:capturePage', (_e, token: string) => pageView.capture(token));
  handle('hub:openPage', (_e, request: PageRequest) =>
    pageView.open(mainWindow!, request, () => resolveSource(request)),
  );
  handle('hub:resizePage', (_e, token: string, bounds: PreviewBounds) => pageView.resize(token, bounds));
  handle('hub:closePage', (_e, token: string) => trials.closePage(token));
  handle('hub:savePage', (_e, token: string) => pageView.save(token));
  handle('hub:previewFile', (_e, id: string, file: string) => previewFile(id, file));
  handle('hub:editResult', async (_e, id: string, file: string) => {
    const { cwd, d } = deliveryRecord(id);
    if ((!windows && process.platform !== 'darwin') || !previewType(file)?.startsWith('text/') || !known(cwd))
      throw new Error('请在文件夹中选择编辑器。');
    if (!d.published) throw new Error('采纳后才能在编辑器中打开。');
    const { path } = await deliveryFile(id, file);
    if (windows) {
      // Passing scripts to shell.openPath could execute them. Always open them as text.
      const { spawn } = await import('node:child_process');
      await new Promise<void>((ok, fail) => {
        const editor = spawn(join(system32, 'notepad.exe'), [path], { detached: true, stdio: 'ignore' });
        editor.once('error', fail);
        editor.once('spawn', () => { editor.unref(); ok(); });
      });
    } else await promisify(execFile)('/usr/bin/open', ['-a', 'TextEdit', path], { timeout: 10000 });
  });
  handle('hub:resultFolder', async (_e, id: string) => {
    const { cwd, d } = deliveryRecord(id);
    if (!known(cwd) || !d.published) throw new Error('项目路径或交付状态已变化。');
    return openDirectory(cwd, [cwd], (p) => shell.openPath(p));
  });
  handle('hub:revealFile', async (_e, id: string, file: string) =>
    shell.showItemInFolder((await deliveryFile(id, file)).path),
  );
  function localProject(path: string) {
    if (quitting) throw new Error('正在退出。');
    const dir = resolve(expandHome(path));
    assertOpenProject(dir);
    sessions.previewRoot(dir);
    return dir;
  }
  function guardConnections() {
    if (quitting || sessions.busy || sessions.applyingReview)
      throw new Error('请等待任务结束后再更改本机连接。');
  }
  handle('hub:getConnections', () => connectionSummary());
  handle('hub:localAction', (_e, action: LocalAction) => {
    if (action.type !== 'cancel') requireConnection(action.provider);
    return localAction(action, guardConnections);
  });
  handle('hub:saveApi', (_e, form: ApiForm | null) => changeApi(mainWindow!, form, guardConnections));
  handle('hub:getMemory', (_e, path: string) => readMemory(localProject(path)));
  handle('hub:changeMemory', (_e, path: string, change: MemoryChange) => {
    const dir = localProject(path);
    sessions.assertFree(dir);
    return updateMemory(dir, change);
  });
  handle('hub:getStorage', (_e, path: string, days: Retention) => projectStorage(localProject(path), days));
  handle('hub:cleanStorage', (_e, path: string, days: Retention, ids: string[]) => {
    const dir = localProject(path);
    return sessions.withIdleProject(dir, () => cleanStorage(dir, days, ids, async (items) => {
      if (!mainWindow || mainWindow.isDestroyed() || quitting) return false;
      const trash = process.platform === 'win32' ? tr("回收站") : tr("废纸篓");
      const answer = await dialog.showMessageBox(mainWindow, {
        type: 'warning',
        message: tr("将选中的 {0} 项移至{1}？", items.length, trash),
        detail: dir + tr("\n\n共 ") + fileSize(items.reduce((n, i) => n + i.size, 0)) + tr("，均超过 ") + days +
          tr(" 天。移走后将无法在应用内查看对应日志、附件或旧快照的文件差异。项目源文件和对话会保留。"),
        buttons: [tr("取消"), tr("移至{0}", trash)], defaultId: 0, cancelId: 0,
      });
      return answer.response === 1 && !quitting;
    }, (file) => {
      localProject(dir);
      return shell.trashItem(file);
    }));
  });
  handle('hub:leadSkills', (_e, value?: SkillPreferences) => value === undefined ? skillSettings() : saveSkills(value));
  handle('hub:getUsage', async (_e, dir: string, period?: UsagePeriod) => {
    assertOpenProject(dir);
    sessions.previewRoot(dir);
    const report = await usageReport(dir, period, period ? knownProjectPaths() : []);
    try { report.modelKeys = usageModelKeys(loadConfig(dir)); }
    catch { report.modelKeys = {}; } // An invalid model selection cannot suppress past usage.
    return report;
  });
  handle('hub:saveUsage', async (_e, dir: string, settings: UsageSettings) => {
    assertOpenProject(dir);
    sessions.previewRoot(dir);
    const active = sessions.states.find((s) => s.path === resolve(expandHome(dir)));
    if (active?.activity !== 'idle' || sessions.hasWorkSession(dir) || sessions.hasConsultation(dir)) {
      const prev = usageSettings(dir);
      if (prev.mode !== settings.mode || prev.lightAgent !== settings.lightAgent)
        throw new Error('请在当前工作结束后更改工作模式。');
    }
    if (settings.lightAgent && !loadConfig(dir).enabledAgents.includes(settings.lightAgent))
      throw new Error('请重新选择已启用的节省模式成员。');
    if (settings.mode.startsWith('local-') && !loadConfig(dir).enabledAgents.some(isLocalAgent))
      throw new Error('请先在项目团队中启用 Ollama 或 LM Studio。');
    saveUsageSettings(dir, settings);
    await sessions.open(dir);
    sessions.consultations.notify(resolve(expandHome(dir)));
  });
  const checkingEngines = new Set<string>();
  handle('hub:setHubEngine', async (_e, dir: string, agent: AgentId, enabled: boolean) => {
    assertOpenProject(dir);
    const root = resolve(expandHome(dir));
    if (enabled) requireConnection(agent);
    if (checkingEngines.has(root)) throw Error('该项目正在验证工具，请稍等。');
    const owner = mainWindow;
    const ready = () => {
      if (quitting || !owner || owner !== mainWindow || owner.isDestroyed() || !owner.isVisible() || owner.isMinimized())
        throw Error('请在当前窗口中验证工具。');
      sessions.previewRoot(root);
      sessions.assertFree(root);
    };
    ready();
    checkingEngines.add(root);
    try {
      const session = await sessions.open(root);
      ready();
      if (!enabled) revokeEngine(root, agent);
      else await verifyEngine(root, agent, async target => {
        const remote = target.provider === 'compatible';
        const answer = await dialog.showMessageBox(owner!, {
          type: 'warning',
          message: tr("确认该模型没有自家 Agent，并验证工具调用？"),
          detail: [
            root, agentMeta(agent).name + ' · ' + target.model,
            target.endpoint ?? tr("本机 127.0.0.1:") + target.port,
            tr("仅为没有官方 Agent 的独立模型启用。如来源不明、使用别名或自动路由，请取消。"),
            tr("验证最多调用两次，计入项目用量，不会读写项目文件。"),
            remote ? tr("执行时，任务、必要文件内容及工具结果会发送到上面的服务。") : tr("执行时，任务与工具结果交给所选本地模型。"),
            tr("只允许隔离任务，运行检查前会再次询问。仅本项目、本成员与本次应用会话有效，可随时在团队中撤销。"),
          ].join('\n\n'),
          buttons: [tr("取消"), tr("确认无官方 Agent，验证并启用")],
          defaultId: 0, cancelId: 0,
        });
        return answer.response === 1;
      }, createTurn, ready);
      const config = loadConfig(root);
      session.hub?.updateRuntime(config, createAdapters(config));
      return getConfigSnapshot(root);
    } finally {
      checkingEngines.delete(root);
    }
  });
  handle('hub:saveTeam', (_e, dir: string, team: unknown, inherited?: {key:string;from:AgentId}) => {
    assertOpenProject(dir);
    const resolved = resolve(expandHome(dir));
    if (inherited) {
      if (projectKey(resolved) !== inherited.key) throw Error('目录已更换，请重新打开项目。');
      const current = getConfigSnapshot(resolved);
      const { lead, reviewer, review, enabledAgents, concurrency, parallelWorkers, compactContext } = current.effective;
      const next = (team as {lead?:AgentId} | null)?.lead;
      if (current.team || current.projectRaw || lead !== inherited.from || !providerPaused(lead) ||
          !next || !isProvider(next) || !supportsRole(next,'lead') || !enabledAgents.includes(next) ||
          providerPaused(next) || usageSettings(resolved).mode === 'local-only')
        return current;
      // Import may replace only the disabled default lead. Keep every other setting.
      team = { lead: next, reviewer, review, enabledAgents, concurrency, parallelWorkers, compactContext };
    }
    sessions.saveProjectTeam(resolved, team);
    return getConfigSnapshot(resolved);
  });
  handle('hub:reviewConfig', async (_e, dir: string, fingerprint: string) => {
    assertOpenProject(dir);
    sessions.assertFree(dir);
    if (typeof fingerprint !== 'string') throw new Error('无效的配置版本。');
    await reviewConfig(dir, fingerprint);
    return getConfigSnapshot(dir);
  });
  handle('hub:getConfig', (_e, projectDir?: string) => getConfigSnapshot(projectDir));
  handle(
    'hub:saveConfig',
    async (_e, scope: 'global' | 'project', data: Record<string, unknown>, projectDir?: string) => {
      if (projectDir !== undefined) assertOpenProject(projectDir);
      if (scope === 'project' && projectDir) sessions.assertFree(projectDir);
      const result = saveConfigLayer(scope, data, projectDir);
      for (const state of sessions.states) {
        if (scope==='global' || state.path===projectDir) sessions.consultations.notify(state.path);
      }
      if (scope === 'project' && projectDir && result.projectTrust?.status === 'pending') {
        await reviewConfig(projectDir);
        sessions.consultations.notify(projectDir);
        return getConfigSnapshot(projectDir);
      }
      return result;
    },
  );

  handle('hub:openPath', async (_e, target: string) => {
    return openDirectory(target, [...knownProjectPaths(), ...sessions.states.map((s) => s.path)], (p) =>
      shell.openPath(p),
    );
  });
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', focusWindow);
  app.once('will-quit', () => {
    browserCenter.forget();
    desktopChecks.forget();
    terminals.close();
    trials.closeAll();
    desktop?.dispose();
    tray?.destroy();
    for (const key of alerts.keys()) removeAlert(key);
    updates.dispose();
    cancelConnections();
    stopQuotaServers();
    stopHubCommands();
  });
  app.whenReady().then(() => {
    if (process.platform === 'darwin' && app.isPackaged && desktopPackage.version.includes('-'))
      app.setAboutPanelOptions({ applicationVersion: desktopPackage.version, version: '' });
    void runtime.ensure();
    desktop = new DesktopShell(() => sessions.states, attachedWindow, focusWindow, openFromMenu);
    registerIpc();
    // A macOS background update can warm the renderer without taking keyboard
    // focus. An explicit Dock, menu or second launch still opens the window.
    createWindow(process.platform !== 'darwin' || !process.argv.includes('--background'));
    app.on('activate', focusWindow);
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  let cleaningTrials = false;
  app.on('before-quit', (event) => {
    if (savingFiles) {
      event.preventDefault();
      dialog.showMessageBoxSync({ type:'info', message:tr("请等待文件保存完成后再退出。") });
      return;
    }
    if (editorDirty && !quitting && !cleaningTrials && !discardEditorChanges()) {
      event.preventDefault();
      return;
    }
    if (cleaningTrials) {
      event.preventDefault();
      return;
    }
    if (updates.installing && !quitting) {
      event.preventDefault();
      return;
    }
    if (terminals.busy && !quitting) {
      const choice=dialog.showMessageBoxSync({
        type:'warning',message:tr("仍有工作区终端处于打开状态"),
        detail:tr("退出会关闭这些终端并停止其中运行的命令。"),
        buttons:[tr("取消"),tr("关闭终端并继续退出")],defaultId:0,cancelId:0,
      });
      if(choice!==1){event.preventDefault();return;}
      terminals.close();
    }
    if (repairs.busy) {
      event.preventDefault();
      if (dialog.showMessageBoxSync({
        type: 'warning', message: tr("仍有桌面修复或复验在进行"),
        detail: tr("退出将停止这些操作，已保存的候选会保留。"),
        buttons: [tr("继续运行"), tr("停止并退出")], defaultId: 0, cancelId: 0,
      }) === 1) {
        cleaningTrials = true;
        void repairs.stopAll().finally(() => {
          cleaningTrials = false;
          setImmediate(() => app.quit());
        });
      }
      return;
    }
    if (sessions.applyingReview) {
      event.preventDefault();
      dialog.showMessageBoxSync({ type: 'info', message: tr("正在写入审阅结果，请完成后再退出。") });
      return;
    }
    if (!sessions.busy) {
      quitting = true;
      const installing = runtime.close();
      if (trials.busy || installing) {
        event.preventDefault();
        cleaningTrials = true;
        void Promise.allSettled([installing, trials.closeAll()]).then(() => {
          cleaningTrials = false;
          setImmediate(() => app.quit());
        });
      }
      return;
    }
    event.preventDefault();
    if (quitting) {
      if (
        dialog.showMessageBoxSync({
          type: 'warning',
          message: tr("仍在保存任务现场"),
          detail: tr("强制退出可能丢失尚未写入的进度。"),
          buttons: [tr("继续等待"), tr("强制退出")],
          defaultId: 0,
          cancelId: 0,
        }) === 1
      ) {
        stopHubCommands();
        stopQuotaServers();
        app.exit(1);
      }
      return;
    }
    const count = sessions.states.filter((s) => s.activity !== 'idle' || sessions.hasWorkSession(s.path) || work.isCoordinating(s.path) || sessions.hasConsultation(s.path)).length;
    const choice = dialog.showMessageBoxSync({
      type: 'warning',
      message: tr("还有 {0} 个项目正在运行", count),
      detail: tr("关闭窗口可以让任务继续在后台运行。退出应用会停止所有任务，原目录中的改动会保留。"),
      buttons: [tr("继续运行"), tr("停止所有任务并退出")],
      defaultId: 0,
      cancelId: 0,
    });
    if (choice === 1) {
      quitting = true;
      work.stopAllCoordinations();
      sessions.stopAll();
      if (!sessions.busy) setImmediate(() => app.quit());
    }
  });
}
