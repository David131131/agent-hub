import { stopHubCommands } from '../../src/core/exec.js';
import { stopQuotaServers } from './codexUsage.js';
import { validateIpc } from './ipcValidation.js';
import { openDirectory } from './safePaths.js';
import { decideProjectConfig, projectConfig } from '../../src/core/config.js';
import { deliveryFile, previewFile } from './preview.js';
import { canSnapshot } from '../../src/core/snapshotRun.js';
import { existsSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { readFile, writeFile, lstat } from 'node:fs/promises';
import { MODES, provider, type MediaRequest } from '../../src/core/mediaTypes.js';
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
  saveTeam,
  type AgentId,
} from '../../src/core/index.js';
import type {
  ActionFeedback,
  AgentSnapshot,
  CreateProjectInput,
  DesktopMeta,
  OpenProjectResult,
  WorkspaceAction,
  UpdateProjectInput,
} from '../src/shared/types.js';
import { enrichProcessPath, openInTerminal, loginCommandText as formatLogin } from './env.js';
import { listModelCatalogs } from './models.js';
import {
  knownProjectPaths,
  inspectProject,
  listProjects,
  recordRecentProject,
  removeProjectEntry,
  updateProjectMeta,
} from './projects.js';
import { fetchAllQuotas } from './quota.js';
import { getHistoricalRunDetail, listHistoricalRuns } from './runs.js';
import { getConfigSnapshot, saveConfigLayer } from './settings.js';
import { trashWorkspace } from './workspaces.js';
import { ProjectSessions, type Preflight } from './sessions.js';

const enrichedPath = enrichProcessPath();

let mainWindow: BrowserWindow | null = null;
let quitting = false;
const sessions = new ProjectSessions((update) => {
  const view = mainWindow?.webContents;
  if (view && !view.isDestroyed() && !view.isCrashed()) view.send('hub:workspace', update);
  if (quitting && !sessions.busy) setImmediate(() => app.quit());
});

function buildAgentSnapshots(statuses: Awaited<ReturnType<typeof Hub.detect>>, dir?: string): AgentSnapshot[] {
  const adapters = createAdapters(loadConfig(dir));
  return statuses.map((s) => {
    const adapter = adapters[s.id];
    const login = adapter.loginCommand();
    const loginCommandText = formatLogin(login);
    return {
      ...s,
      strengths: adapter.strengths,
      installCommand: adapter.installCommand,
      loginHint: login.hint,
      loginCommandText,
    };
  });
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

  mainWindow.webContents.on('will-navigate', (event) => event.preventDefault());
  mainWindow.webContents.on('will-attach-webview', (event) => event.preventDefault());
  const devUrl = !app.isPackaged && process.env.VITE_DEV_SERVER_URL;
  if (devUrl && !/^http:\/\/(?:localhost|127\.0\.0\.1):\d+\/?$/.test(devUrl)) throw new Error('不支持的开发服务器。');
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
      message: revoke ? '撤销对当前项目配置的信任？' : '允许使用此项目的执行设置？',
      detail: [
        join(dir, '.agent-hub.json'),
        '这些设置可能指定本机程序、权限或验收命令，打开项目时就可能启动指定的程序。仅在检查文件并确认来源后启用。',
        fields
          .slice(0, 12)
          .map((field) => '• ' + JSON.stringify(field).slice(1, -1).slice(0, 110))
          .join('\n') + (fields.length > 12 ? '\n…共 ' + fields.length + ' 个字段' : ''),
        '限制模式会忽略这些字段。项目的普通偏好仍可用。可在「配置 → 项目覆盖」重新选择。',
      ].join('\n\n'),
      buttons: revoke ? ['取消', '撤销信任'] : ['限制模式', '信任当前配置'],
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
    ipcMain.handle(channel, (event, ...args) => {
      if (
        !mainWindow ||
        event.sender !== mainWindow.webContents ||
        !event.senderFrame ||
        event.senderFrame !== event.sender.mainFrame
      )
        throw new Error('拒绝非主窗口请求。');
      validateIpc(channel, args);
      return listener(event, ...args);
    });
  handle('hub:getMeta', (): DesktopMeta => {
    const cfg = loadConfig();
    return {
      mode: 'electron',
      platform: process.platform,
      hubHome: hubHome(),
      projectsDir: expandHome(cfg.projectsDir),
      enrichedPath,
    };
  });

  handle('hub:listProjects', () => listProjects());

  handle('hub:pickFolder', async (): Promise<string | null> => {
    const res = await dialog.showOpenDialog(mainWindow!, {
      properties: ['openDirectory', 'createDirectory'],
      title: '选择项目目录',
    });
    if (res.canceled || !res.filePaths.length) return null;
    picked.add(resolve(res.filePaths[0]!));
    return res.filePaths[0]!;
  });

  handle('hub:createProject', async (_e, input: string | CreateProjectInput) => {
    const cfg = loadConfig();
    const opts = typeof input === 'string' ? { name: input } : input;
    if (opts.existingDir) {
      const target = resolve(expandHome(opts.existingDir.trim()));
      if (!known(target)) {
        const answer = await dialog.showMessageBox(mainWindow!, {
          type: 'question',
          message: '导入此文件夹？',
          detail: target + (opts.initGit ? '\n如尚未使用 Git，将初始化并提交未忽略的文件。' : ''),
          buttons: ['取消', '导入'],
          defaultId: 0,
          cancelId: 0,
        });
        if (answer.response !== 1 || quitting) throw new Error('已取消导入。');
      }
    }
    sessions.assertFree(opts.existingDir?.trim() || join(expandHome(cfg.projectsDir), opts.name.trim()));
    const dir = await coreCreateProject(input, cfg);
    if (typeof input !== 'string' && input.existingDir) updateProjectMeta({ dir, name: input.name });
    recordRecentProject(dir);
    return inspectProject(dir, 'projectsDir', new Date().toISOString());
  });

  handle('hub:updateProject', async (_e, input: UpdateProjectInput) => {
    if (!known(resolve(expandHome(input.dir)))) throw new Error('请先导入此项目。');
    sessions.assertFree(input.dir);
    const dir = updateProjectMeta(input);
    sessions.updateContext(dir);
    const runs = listHistoricalRuns(dir);
    const runMap = new Map([[dir, { count: runs.length, lastRunAt: runs[0]?.startedAt }]]);
    return inspectProject(dir, 'recent', new Date().toISOString(), runMap);
  });

  handle('hub:deleteProject', async (_e, dir: string, moveToTrash?: boolean) => {
    if (!knownProjectPaths().includes(resolve(expandHome(dir))) && !sessions.states.some((s) => s.path === dir))
      throw new Error('请先导入此项目。');
    return sessions.remove(dir, async () => {
      const res = await removeProjectEntry(dir, !!moveToTrash, (target) => shell.trashItem(target));
      if (moveToTrash) await trashWorkspace(dir, (target) => shell.trashItem(target));
      return res;
    });
  });

  handle('hub:openProject', async (_e, dir: string): Promise<OpenProjectResult> => {
    const resolved = resolve(expandHome(dir));
    if (!existsSync(resolved) || !statSync(resolved).isDirectory()) throw new Error(`目录不存在：${resolved}`);
    if (!known(resolved)) throw new Error('请通过文件夹选择器打开或导入项目。');
    await reviewConfig(resolved);
    if (quitting) throw new Error('正在退出。');
    const config = getConfigSnapshot(resolved);
    recordRecentProject(resolved);
    picked.delete(resolved);
    const session = await sessions.open(resolved);
    const changed =
      session.hub &&
      !session.workspace.busy &&
      JSON.stringify(config.effective.agents) !== JSON.stringify(session.hub.config.agents);
    if (session.hub && !session.workspace.busy) sessions.updateContext(resolved);
    const raw = changed
      ? await sessions.detect(resolved)
      : (session.hub?.statuses ?? (await sessions.detect(resolved)));
    const runs = listHistoricalRuns(resolved);
    const runMap = new Map([[resolved, { count: runs.length, lastRunAt: runs[0]?.startedAt }]]);
    const project = await inspectProject(resolved, 'recent', new Date().toISOString(), runMap);
    return {
      project,
      statuses: buildAgentSnapshots(raw, resolved),
      config,
      workspace: session.workspace.state,
      leadReady:
        !!session.hub &&
        raw.some((s) => config.effective.enabledAgents.includes(s.id) && s.installed && s.auth !== 'missing'),
      leadError: session.error,
    };
  });

  handle('hub:detectAgents', async (_e, ping?: boolean, dir?: string): Promise<AgentSnapshot[]> =>
    buildAgentSnapshots(await sessions.detect(dir, !!ping), dir),
  );
  handle('hub:getRouting', (_e, dir: string) => sessions.getRouting(dir));
  handle('hub:getQuotas', (_e, force?: boolean, dir?: string) => fetchAllQuotas(dir, force === true));
  handle('hub:listModels', (_e, dir?: string) => listModelCatalogs(dir));

  handle('hub:launchInstall', async (_e, rawId: string, dir?: string): Promise<ActionFeedback> => {
    const id = assertAgentId(rawId);
    const adapter = createAdapters(loadConfig(dir))[id];
    return openInTerminal(adapter.installCommand);
  });

  handle('hub:launchLogin', async (_e, rawId: string, dir?: string): Promise<ActionFeedback> => {
    const id = assertAgentId(rawId);
    const adapter = createAdapters(loadConfig(dir))[id];
    const login = adapter.loginCommand();
    const cmd = formatLogin(login);
    return openInTerminal(cmd);
  });

  handle('hub:getOpenWorkspaces', () => sessions.states);
  handle('hub:workspaceAction', (_e, dir: string, action: WorkspaceAction) => sessions.action(dir, action));
  handle('hub:listConversations', (_e, dir: string, query: string) => sessions.conversations(dir, query));
  handle(
    'hub:chat',
    async (_e, dir: string, message: string, reviseId?: string, conversationId?: string, media?: MediaRequest) => {
      if (quitting) throw new Error('正在退出。');
      if (media && Object.hasOwn(MODES, media.mode) && provider(media.mode)) {
        const answer = await dialog.showMessageBox(mainWindow!, {
          type: 'question',
          message: `使用 ${MODES[media.mode].label} 生成？`,
          detail: `描述和 ${media.files.length} 个参考文件将发送给 ${provider(media.mode)}，由 API 单独计费。停止本机等待可能无法取消计费。\n\n${message.slice(0, 200)}`,
          buttons: ['取消', '确认生成'],
          cancelId: 0,
          defaultId: 0,
        });
        if (answer.response !== 1 || quitting) throw new Error('已取消 API 生成，没有发出请求。');
        media = { ...media, confirmApi: true };
      }
      return sessions.chat(dir, message, reviseId, conversationId, media);
    },
  );
  const assetData = async (dir: string, cid: string, id: string) => {
    const { path, asset } = sessions.asset(dir, cid, id);
    const info = await lstat(path);
    if (!info.isFile() || info.size !== asset.size || info.size > 72 * 1024 * 1024)
      throw new Error('文件已改变或无法读取。');
    return { asset, bytes: await readFile(path) };
  };
  handle('hub:readAsset', async (_e, dir: string, cid: string, id: string) => (await assetData(dir, cid, id)).bytes);
  handle('hub:saveAsset', async (_e, dir: string, cid: string, id: string) => {
    const { asset, bytes } = await assetData(dir, cid, id);
    const result = await dialog.showSaveDialog(mainWindow!, { title: '另存为', defaultPath: asset.name });
    if (!result.canceled && result.filePath) await writeFile(result.filePath, bytes);
  });

  const confirmRun: Preflight = async (hub, signal, resumeId, retryPlan, reviewLimit, parallel) => {
    let reason = '';
    const isolation = await pickMode(hub.cwd, 'auto', (message) => {
      reason = message;
    });
    signal.throwIfAborted();
    const settings = hub.config.verification;
    const commands = discoverChecks(hub.cwd, settings);
    if ((resumeId || retryPlan) && isolation !== 'worktree') throw new Error('恢复需要干净的 Git 工作区。');
    const offerSnapshot = !!reason && parallel && (await canSnapshot(hub.cwd));
    if (reason || settings.enabled || resumeId || retryPlan || reviewLimit) {
      const warning = [
        hub.cwd,
        offerSnapshot
          ? '选择「快照并行」将复制 Git 项目当前文件，跳过未跟踪的忽略项、.env 和常见密钥、数据库文件。每个任务使用独立副本，验收后仅回写差异，保留暂存区。期间检测到改动会暂停回写。选择「原目录串行」则依次执行。'
          : reason
            ? reason + ' 改动会直接写入当前目录，失败或取消不会自动回退。可返回并先自行提交改动。'
            : '在独立副本中执行。验收失败会保留候选版本，不更新原项目。',
        resumeId ? '恢复上一次成功提交并重新执行未完成的任务。' : '',
        retryPlan
          ? `保留原失败现场。已交付任务不会重跑，以下任务将按当前配置在新副本中执行。\n${retryPlan.tasks.map((t) => '• ' + t.id + ' ' + t.title).join('\n')}`
          : '',
        reviewLimit
          ? isolation === 'worktree'
            ? `动态计划调整已开启。Lead 最多额外复核 ${reviewLimit} 次，可为未开始的任务补充说明和前置依赖。`
            : '原目录执行会跳过动态计划调整。'
          : '',
        isolation === 'worktree' && hub.config.maxTaskRetries
          ? `网络或服务故障时每项任务最多自动重试 ${hub.config.maxTaskRetries} 次，可能额外消耗额度。`
          : '',
        settings.enabled
          ? `在本机执行项目检查（含新生成的脚本），仅在隔离副本中自动修复，最多 ${settings.maxRepairRounds} 轮。原目录模式不自动修复。请仅对可信项目继续。`
          : '自动验收已关闭。',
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
          ? '有未提交改动，选择执行方式'
          : retryPlan
            ? '确认重跑未完成任务'
            : reason
              ? '直接在原目录执行？'
              : '确认执行与验收',
        detail: warning,
        buttons: offerSnapshot
          ? ['快照并行', '返回计划', '原目录串行']
          : [retryPlan ? '重跑任务' : reason ? '在原目录执行' : '执行并验收', retryPlan ? '取消' : '返回计划'],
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
  handle('hub:executePlan', (_e, dir: string, messageId: string, resumeId?: string, retryId?: string) => {
    if (quitting) throw new Error('正在退出。');
    return sessions.execute(dir, messageId, resumeId, confirmRun, retryId);
  });

  handle('hub:listRuns', (_e, filterCwd?: string) => listHistoricalRuns(filterCwd));
  handle('hub:getRunDetail', (_e, runId: string) => getHistoricalRunDetail(runId));

  handle('hub:previewFile', (_e, id: string, file: string) => previewFile(id, file));
  handle('hub:revealFile', async (_e, id: string, file: string) =>
    shell.showItemInFolder((await deliveryFile(id, file)).path),
  );
  handle('hub:saveTeam', async (_e, dir: string, team: unknown) => {
    assertOpenProject(dir);
    const resolved = resolve(expandHome(dir));
    const session = await sessions.open(resolved);
    sessions.assertFree(resolved);
    saveTeam(resolved, team);
    const config = loadConfig(resolved);
    if (session.hub) session.hub.updateRuntime(config, createAdapters(config));
    else await sessions.open(resolved);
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
      if (scope === 'project' && projectDir && result.projectTrust?.status === 'pending') {
        await reviewConfig(projectDir);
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
  app.on('second-instance', () => {
    if (quitting || !app.isReady()) return;
    if (!mainWindow) createWindow();
    if (mainWindow?.isMinimized()) mainWindow.restore();
    mainWindow?.show();
    mainWindow?.focus();
  });
  app.once('will-quit', () => {
    stopQuotaServers();
    stopHubCommands();
  });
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

  app.on('before-quit', (event) => {
    if (!sessions.busy) return;
    event.preventDefault();
    if (quitting) {
      if (
        dialog.showMessageBoxSync({
          type: 'warning',
          message: '仍在保存任务现场',
          detail: '强制退出可能丢失尚未写入的进度。',
          buttons: ['继续等待', '强制退出'],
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
    const count = sessions.states.filter((s) => s.activity !== 'idle').length;
    const choice = dialog.showMessageBoxSync({
      type: 'warning',
      message: `还有 ${count} 个项目正在运行`,
      detail: '关闭窗口可以让任务继续在后台运行。退出应用会停止所有任务，原目录中的改动会保留。',
      buttons: ['继续运行', '停止所有任务并退出'],
      defaultId: 0,
      cancelId: 0,
    });
    if (choice === 1) {
      quitting = true;
      sessions.stopAll();
      if (!sessions.busy) setImmediate(() => app.quit());
    }
  });
}
