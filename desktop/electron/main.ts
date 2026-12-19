import { existsSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import {
  AGENT_IDS,
  createAdapters,
  createProject as coreCreateProject,
  expandHome,
  discoverChecks,
  pickMode,
  Hub,
  hubHome,
  loadConfig,
  type AgentId,
  type HubEvent,
  type MeetingEvent,
  type Plan,
} from '../../src/core/index.js';
import type {
  ActionFeedback,
  AgentSnapshot,
  CreateProjectInput,
  DesktopMeta,
  ExecuteResponse,
  LeadTurnResponse,
  OpenProjectResult,
  PersistedWorkspace,
  UpdateProjectInput,
} from '../src/shared/types.js';
import { enrichProcessPath, openInTerminal, shellQuote } from './env.js';
import { listModelCatalogs } from './models.js';
import {
  inspectProject,
  listProjects,
  recordRecentProject,
  removeProjectEntry,
  updateProjectMeta,
} from './projects.js';
import { fetchAllQuotas } from './quota.js';
import { getHistoricalRunDetail, listHistoricalRuns } from './runs.js';
import { getConfigSnapshot, saveConfigLayer } from './settings.js';
import { clearWorkspace, loadWorkspace, saveWorkspace } from './workspaces.js';

const enrichedPath = enrichProcessPath();

let mainWindow: BrowserWindow | null = null;
let currentHub: Hub | null = null;
let currentProjectDir: string | null = null;
let runAbortController: AbortController | null = null;

function buildAgentSnapshots(statuses: Awaited<ReturnType<typeof Hub.detect>>, dir?: string): AgentSnapshot[] {
  const adapters = createAdapters(loadConfig(dir));
  return statuses.map((s) => {
    const adapter = adapters[s.id];
    const login = adapter.loginCommand();
    const loginCommandText = [login.cmd, ...login.args.map(shellQuote)].join(' ');
    return {
      ...s,
      strengths: adapter.strengths,
      installCommand: adapter.installCommand,
      loginHint: login.hint,
      loginCommandText,
    };
  });
}

function sendEvent(event: HubEvent) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('hub:event', event);
  }
}

function sendMeetingEvent(event: MeetingEvent) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('hub:meeting-event', event);
  }
}

function createWindow() {
  const iconPath = join(import.meta.dirname, '../build/icon.png');
  const hasIcon = existsSync(iconPath);
  if (process.platform === 'darwin' && hasIcon) {
    app.dock?.setIcon(iconPath);
  }

  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 980,
    minHeight: 640,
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

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    void mainWindow.loadURL(devUrl);
  } else {
    void mainWindow.loadFile(join(import.meta.dirname, '../dist/index.html'));
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function assertAgentId(id: string): AgentId {
  if (!(AGENT_IDS as readonly string[]).includes(id)) {
    throw new Error(`不认识的 agent：${id}`);
  }
  return id as AgentId;
}

function registerIpc() {
  ipcMain.handle('hub:getMeta', (): DesktopMeta => {
    const cfg = loadConfig();
    return {
      mode: 'electron',
      platform: process.platform,
      hubHome: hubHome(),
      projectsDir: expandHome(cfg.projectsDir),
      enrichedPath,
    };
  });

  ipcMain.handle('hub:listProjects', () => listProjects());

  ipcMain.handle('hub:pickFolder', async (): Promise<string | null> => {
    const res = await dialog.showOpenDialog(mainWindow!, {
      properties: ['openDirectory', 'createDirectory'],
      title: '选择项目目录',
    });
    if (res.canceled || !res.filePaths.length) return null;
    return res.filePaths[0]!;
  });

  ipcMain.handle('hub:createProject', async (_e, input: string | CreateProjectInput) => {
    if (runAbortController) throw new Error('等待当前运行结束后再创建项目。');
    const cfg = loadConfig();
    const dir = await coreCreateProject(input, cfg);
    if (typeof input !== 'string' && input.existingDir) updateProjectMeta({ dir, name: input.name });
    recordRecentProject(dir);
    return inspectProject(dir, 'projectsDir', new Date().toISOString());
  });

  ipcMain.handle('hub:updateProject', async (_e, input: UpdateProjectInput) => {
    const dir = updateProjectMeta(input);
    if (currentHub?.cwd === dir) currentHub.updateRuntime(currentHub.config, currentHub.adapters);
    const runs = listHistoricalRuns(dir);
    const runMap = new Map([[dir, { count: runs.length, lastRunAt: runs[0]?.startedAt }]]);
    return inspectProject(dir, 'recent', new Date().toISOString(), runMap);
  });

  ipcMain.handle('hub:deleteProject', async (_e, dir: string, moveToTrash?: boolean) => {
    if (runAbortController && currentProjectDir === resolve(expandHome(dir))) throw new Error('项目仍在执行，无法移除。');
    const res = await removeProjectEntry(dir, !!moveToTrash, (target) => shell.trashItem(target));
    const resolved = resolve(expandHome(dir));
    if (moveToTrash) clearWorkspace(resolved);
    if (currentProjectDir === resolved) {
      currentProjectDir = null;
      currentHub = null;
    }
    return res;
  });

  ipcMain.handle('hub:openProject', async (_e, dir: string): Promise<OpenProjectResult> => {
    if (runAbortController) throw new Error('项目仍在执行，请在结束后切换。');
    const resolved = resolve(expandHome(dir));
    if (!existsSync(resolved) || !statSync(resolved).isDirectory()) {
      throw new Error(`目录不存在：${resolved}`);
    }
    currentProjectDir = resolved;
    recordRecentProject(resolved);
    const config = getConfigSnapshot(resolved);
    const adapters = createAdapters(loadConfig(resolved));
    let leadReady = true;
    let leadError: string | undefined;
    let statuses: AgentSnapshot[];

    try {
      currentHub = await Hub.open(resolved);
      const saved = loadWorkspace(resolved);
      if (saved?.lead) {
        currentHub.restoreLead(saved.lead);
      }
      statuses = buildAgentSnapshots(currentHub.statuses, resolved);
    } catch (err) {
      currentHub = null;
      leadReady = false;
      leadError = (err as Error).message;
      const rawStatuses = await Hub.detect(adapters, false);
      statuses = buildAgentSnapshots(rawStatuses, resolved);
    }

    const runs = listHistoricalRuns(resolved);
    const runMap = new Map([[resolved, { count: runs.length, lastRunAt: runs[0]?.startedAt }]]);
    const project = await inspectProject(resolved, 'recent', new Date().toISOString(), runMap);
    return {
      project,
      statuses,
      config,
      totalCostUsd: currentHub?.lead.totalCostUsd ?? 0,
      leadReady,
      leadError,
    };
  });

  ipcMain.handle('hub:detectAgents', async (_e, ping?: boolean): Promise<AgentSnapshot[]> => {
    const adapters = createAdapters(loadConfig(currentProjectDir ?? undefined));
    const raw = await Hub.detect(adapters, !!ping);
    if (currentHub) currentHub.statuses = raw;
    return buildAgentSnapshots(raw, currentProjectDir ?? undefined);
  });

  ipcMain.handle('hub:getQuotas', (_e, force?: boolean) => fetchAllQuotas(currentProjectDir ?? undefined, force === true));

  ipcMain.handle('hub:listModels', () => listModelCatalogs(currentProjectDir ?? undefined));

  ipcMain.handle('hub:launchInstall', async (_e, rawId: string): Promise<ActionFeedback> => {
    const id = assertAgentId(rawId);
    const adapter = createAdapters(loadConfig(currentProjectDir ?? undefined))[id];
    return openInTerminal(adapter.installCommand);
  });

  ipcMain.handle('hub:launchLogin', async (_e, rawId: string): Promise<ActionFeedback> => {
    const id = assertAgentId(rawId);
    const adapter = createAdapters(loadConfig(currentProjectDir ?? undefined))[id];
    const login = adapter.loginCommand();
    const cmd = [login.cmd, ...login.args.map(shellQuote)].join(' ');
    return openInTerminal(cmd);
  });

  ipcMain.handle('hub:chat', async (_e, message: string, opts?: { meeting?: boolean }): Promise<LeadTurnResponse> => {
    if (!currentHub) {
      throw new Error('请先打开项目并确认 Claude Code 已安装（用于 Lead 对话）。');
    }
    const { turn, meeting } = await currentHub.chatWithMeeting(message, {
      meeting: !!opts?.meeting,
      onMeetingEvent: sendMeetingEvent,
    });
    // Persist lead session memory immediately so restarts keep conversation context.
    if (currentProjectDir) {
      const existing = loadWorkspace(currentProjectDir);
      if (existing) {
        saveWorkspace(currentProjectDir, { ...existing, lead: currentHub.serializeLead() });
      }
    }
    return {
      reply: turn.reply,
      plan: turn.plan,
      planErrors: turn.planErrors,
      costUsd: turn.raw.costUsd,
      totalCostUsd: currentHub.lead.totalCostUsd,
      sessionId: currentHub.lead.sessionId,
      agent: turn.agent,
      handoff: turn.handoff,
      meeting,
    };
  });

  ipcMain.handle('hub:resetSession', async () => {
    if (runAbortController) throw new Error('请等待当前运行结束。');
    if (currentProjectDir) {
      clearWorkspace(currentProjectDir);
      currentHub = await Hub.open(currentProjectDir);
    }
  });

  ipcMain.handle(
    'hub:executePlan',
    async (_e, plan: Plan, opts?: { review?: boolean; resumeRunId?: string }): Promise<ExecuteResponse> => {
      if (!currentHub) {
        throw new Error('请先打开项目并确认 Lead（Claude Code）已就绪。');
      }
      if (runAbortController) {
        throw new Error('当前已有计划正在执行，请等待完成或先停止。');
      }
      const ac = new AbortController();
      runAbortController = ac;
      try {
        const hub = currentHub;
        let reason = '';
        const isolation = await pickMode(hub.cwd, 'auto', message => { reason = message; });
        const settings = hub.config.verification;
        const commands = discoverChecks(hub.cwd, settings);
        if (opts?.resumeRunId && isolation !== 'worktree') throw new Error('恢复需要干净的 Git 工作区。');
        if (reason || settings.enabled || opts?.resumeRunId) {
          const warning = [
            hub.cwd,
            reason ? reason + ' 改动会直接写入当前目录，失败或取消不会自动回退。可返回并先自行提交改动。'
              : '在独立副本中执行。验收失败会保留候选版本，不更新原项目。',
            opts?.resumeRunId ? '恢复上一次成功提交并重新执行未完成的任务。' : '',
            settings.enabled ? `在本机执行项目检查（含新生成的脚本），最多自动修复 ${settings.maxRepairRounds} 轮。请仅对可信项目继续。` : '自动验收已关闭。',
            ...commands.map(c => '• ' + c.name),
          ].filter(Boolean).join('\n\n');
          const answer = await dialog.showMessageBox({
            type: reason ? 'warning' : 'question', message: reason ? '直接在原目录执行？' : '确认执行与验收',
            detail: warning, buttons: [reason ? '在原目录执行' : '执行并验收', '返回计划'], defaultId: 1, cancelId: 1,
          });
          if (answer.response !== 0) throw new Error('已返回计划，未运行任务。');
        }
        if (currentHub !== hub || ac.signal.aborted) throw new Error('当前项目已改变或运行已取消。');
        const { run, review, reviewer } = await hub.execute(plan, {
          isolation,
          resumeRunId: opts?.resumeRunId,
          onEvent: sendEvent,
          signal: ac.signal,
          review: opts?.review,
        });
        return { run, review, reviewer, totalCostUsd: hub.lead.totalCostUsd };
      } finally {
        runAbortController = null;
      }
    },
  );

  ipcMain.handle('hub:abortExecution', () => {
    runAbortController?.abort();
  });

  ipcMain.handle('hub:listRuns', (_e, filterCwd?: string) => listHistoricalRuns(filterCwd));
  ipcMain.handle('hub:getRunDetail', (_e, runId: string) => getHistoricalRunDetail(runId));

  ipcMain.handle('hub:getConfig', (_e, projectDir?: string) =>
    getConfigSnapshot(projectDir ?? currentProjectDir ?? undefined),
  );

  ipcMain.handle(
    'hub:saveConfig',
    async (_e, scope: 'global' | 'project', data: Record<string, unknown>, projectDir?: string) => {
      const targetDir = projectDir ?? currentProjectDir ?? undefined;
      const snap = saveConfigLayer(scope, data, targetDir);
      // Reload active Hub config/adapters while preserving the ongoing lead sessionId and cost
      if (currentProjectDir) {
        const nextCfg = loadConfig(currentProjectDir);
        const nextAdapters = createAdapters(nextCfg);
        if (currentHub) {
          currentHub.updateRuntime(nextCfg, nextAdapters);
        } else {
          try {
            currentHub = await Hub.open(currentProjectDir);
          } catch {
            currentHub = null;
          }
        }
      }
      return snap;
    },
  );

  ipcMain.handle('hub:loadWorkspace', (_e, projectDir: string) => loadWorkspace(projectDir));
  ipcMain.handle('hub:saveWorkspace', (_e, projectDir: string, data: PersistedWorkspace) => {
    // A late UI save or an unavailable CLI must not erase previously persisted Lead memory.
    const lead = currentHub && currentProjectDir === resolve(expandHome(projectDir))
      ? currentHub.serializeLead()
      : loadWorkspace(projectDir)?.lead ?? data.lead;
    saveWorkspace(projectDir, { ...data, lead });
  });

  ipcMain.handle('hub:openPath', async (_e, target: string) => {
    await shell.openPath(expandHome(target));
  });
}

app.whenReady().then(() => {
  registerIpc();
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
