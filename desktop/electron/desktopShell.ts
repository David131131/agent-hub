import { tr } from '../src/i18n/index.js';
import { app, BrowserWindow, dialog, Menu, nativeImage, Notification, powerMonitor, Tray } from 'electron';
import type { WorkspaceState, WorkspaceUpdate } from '../src/shared/types.js';
import type { DesktopCommand, DesktopStatus, QuietTask } from '../src/shared/desktop.js';
import type { NotificationTarget } from '../src/shared/notifications.js';
import { noteWorkSuspension } from './workSessions/progress.js';
import { DesktopStore } from './desktopStore.js';
import { setLanguage } from '../src/i18n/index.js';
import { trackWindow } from './windowPlacement.js';
import { destination, menuProjects, SilenceTracker } from './background.js';
import { setClaudeQuotaConsent } from './claudeUsage.js';

export type DesktopTarget = NotificationTarget | { action: 'new-task' };

// Monochrome pixel monitor at 2x. macOS supplies the appropriate tint for each menu bar.
function templateIcon() {
  const bitmap = Buffer.alloc(36 * 36 * 4);
  for (let x = 2; x < 34; x++)
    for (let y = 4; y < 32; y++) {
      const border =
        (y < 26 && (x < 5 || x >= 31 || y < 7 || y >= 23)) ||
        (y >= 26 && (y < 29 ? x >= 16 && x < 20 : x >= 10 && x < 26));
      const eyes = y >= 12 && y < 18 && ((x >= 10 && x < 14) || (x >= 22 && x < 26));
      if (border || eyes) bitmap[(y * 36 + x) * 4 + 3] = 255;
    }
  const image = nativeImage.createFromBitmap(bitmap, { width: 36, height: 36, scaleFactor: 2 });
  image.setTemplateImage(true);
  return image;
}
const canLaunch = () => app.isPackaged && (process.platform === 'darwin' || process.platform === 'win32');

export class DesktopShell {
  readonly store = new DesktopStore(app.getPath('userData'));
  private tray?: Tray;
  private silence = new SilenceTracker();
  private approvals = new Map<string, number>();
  private quiet: QuietTask[] = [];
  private quietAlerts = new Map<string, Notification>();
  private lastMenu = '';
  private refreshTimer?: ReturnType<typeof setTimeout>;
  private timer: ReturnType<typeof setInterval>;
  private sent = new WeakSet<WorkspaceState['messages']>();
  private saveWindow?: () => void;
  private launch = false;
  private authorizing?: symbol;
  private readonly resumed = () => {
    this.silence.reset();
    this.refresh();
  };
  private readonly fatal = () => this.store.record('main', this.activeCount());
  private readonly childGone = (_event: Electron.Event, details: Electron.Details) => {
    if (details.reason === 'clean-exit' || details.reason === 'killed') return;
    this.store.record(details.reason === 'oom' ? 'memory' : 'utility', this.activeCount(), details.exitCode);
    this.publish();
  };

  constructor(
    private states: () => WorkspaceState[],
    private window: () => BrowserWindow | null,
    private focus: () => void,
    private navigate: (target: DesktopTarget) => void,
  ) {
    setLanguage(this.store.language);
    setClaudeQuotaConsent(this.store.claude);
    if (canLaunch()) {
      try {
        this.launch = app.getLoginItemSettings().openAtLogin;
      } catch {
        /* unavailable */
      }
    }
    process.on('uncaughtExceptionMonitor', this.fatal);
    app.on('child-process-gone', this.childGone);
    powerMonitor.on('suspend', noteWorkSuspension);
    powerMonitor.on('resume', this.resumed);
    this.timer = setInterval(() => this.refresh(), 15_000);
    if (process.platform === 'darwin') {
      try {
        this.tray = new Tray(templateIcon());
        this.refresh();
      } catch {
        this.tray?.destroy();
        this.tray = undefined;
      }
    }
  }
  private activeCount() {
    return this.states().filter((s) => s.activity !== 'idle').length;
  }
  attach(win: BrowserWindow, exiting: () => boolean) {
    if (process.platform === 'darwin') {
      win.on('close', (event) => {
        if (exiting()) return;
        event.preventDefault();
        win.hide();
      });
    }
    this.saveWindow = trackWindow(win, this.store);
    win.webContents.on('did-start-loading', () => {
      this.sent = new WeakSet();
    });
    win.webContents.on('render-process-gone', (_event, details) => {
      if (details.reason === 'clean-exit' || win.isDestroyed()) return;
      this.store.record(details.reason === 'oom' ? 'memory' : 'renderer', this.activeCount(), details.exitCode);
      if (!win.isVisible()) return;
      void dialog
        .showMessageBox({
          type: 'warning',
          message: tr("Agent Hub 界面意外退出"),
          detail: tr("后台任务仍由主进程管理。重新打开界面可以检查进度，不会重新提交任务。"),
          buttons: [tr("重新打开界面"), tr("稍后查看")],
          defaultId: 0,
          cancelId: 1,
        })
        .then(({ response }) => {
          if (response === 0 && !win.isDestroyed() && win.webContents.isCrashed()) this.focus();
        })
        .catch(() => {});
    });
    win.once('closed', () => {
      this.saveWindow = undefined;
    });
    this.refresh();
  }
  send(view: Electron.WebContents, update: WorkspaceUpdate) {
    const { messages, ...progress } = update.state;
    if (update.reason === 'change' && this.sent.has(messages)) {
      view.send('hub:progress', progress);
    } else {
      view.send('hub:workspace', update);
      this.sent.add(messages);
    }
  }
  approval(path: string, waiting: boolean) {
    const count = (this.approvals.get(path) ?? 0) + (waiting ? 1 : -1);
    if (count > 0) this.approvals.set(path, count);
    else this.approvals.delete(path);
    this.refresh();
  }
  changed() {
    const active = this.states().filter((s) => s.activity !== 'idle');
    const phases = new Set(active.map((s) => s.activity));
    this.store.running(active.length, phases.size > 1 ? 'mixed' : (active[0]?.activity ?? 'idle'));
    // Observe transitions even if the next event is a quick resume.
    this.observe();
    this.refreshTimer ??= setTimeout(() => {
      this.refreshTimer = undefined;
      this.refresh();
    }, 350);
  }
  private status(): DesktopStatus {
    return {
      launchSupported: canLaunch(),
      language: this.store.language,
      launch: this.launch,
      claude: this.store.claude,
      diagnostics: this.store.diagnostics,
      problem: this.store.problem,
      quiet: this.quiet,
    };
  }
  private publish() {
    const win = this.window();
    if (!win || win.isDestroyed()) return;
    const view = win.webContents;
    if (view.isDestroyed() || view.isCrashed()) return;
    try {
      view.send('hub:desktopStatus', this.status());
    } catch {
      /* renderer is reloading */
    }
  }
  async command(action: DesktopCommand) {
    if (action === 'status') return this.status();
    if (action === 'languageEn' || action === 'languageZh') {
      this.store.setLanguage(action === 'languageZh' ? 'zh-CN' : 'en');
      setLanguage(this.store.language);
      this.lastMenu = '';
      this.refresh();
    }
    if (action === 'acknowledge') this.store.problem = undefined;
    if (action === 'launchOn' || action === 'launchOff') {
      if (!canLaunch()) throw Error(tr("仅安装版可设置登录启动。"));
      const openAtLogin = action === 'launchOn';
      app.setLoginItemSettings({ openAtLogin });
      this.launch = app.getLoginItemSettings().openAtLogin;
      if (this.launch !== openAtLogin) throw Error(tr("未能更改登录启动，请检查系统登录项设置。"));
    }
    if (action === 'enableClaude' && !this.store.claude) {
      const win = this.window();
      if (this.authorizing || !win || !win.isVisible()) throw Error(tr("请在主窗口确认额度查询。"));
      const request = Symbol();
      this.authorizing = request;
      try {
        const answer = await dialog.showMessageBox(win, {
          type: 'question',
          message: tr("允许查询 Claude 订阅额度？"),
          detail:
            tr("开启后，Agent Hub 会读取本机 Claude Code 凭证文件或 macOS 钥匙串中的登录令牌，仅向 api.anthropic.com 查询额度。窗口可见时会定期刷新。令牌不会写入应用设置，可随时在账号或全局配置中关闭。"),
          buttons: [tr("取消"), tr("允许查询")],
          defaultId: 0,
          cancelId: 0,
        });
        if (answer.response === 1 && !win.isDestroyed() && this.authorizing === request) {
          this.store.setConsent(true);
          setClaudeQuotaConsent(true);
        }
      } finally {
        if (this.authorizing === request) this.authorizing = undefined;
      }
    }
    if (action === 'disableClaude') {
      this.authorizing = undefined;
      setClaudeQuotaConsent(false);
      try {
        this.store.setConsent(false);
      } finally {
        this.publish();
      }
      return this.status();
    }
    this.publish();
    return this.status();
  }

  private observe() {
    const states = this.states();
    const { quiet, fresh } = this.silence.sample(states, this.approvals);
    if (!fresh.length && this.quiet.length === quiet.length && !quiet.length) return;
    if (JSON.stringify(quiet) === JSON.stringify(this.quiet)) return;
    this.quiet = quiet;
    this.publish();
    for (const [path, n] of this.quietAlerts) {
      if (!quiet.some((q) => q.path === path)) {
        this.quietAlerts.delete(path);
        try {
          n.close();
        } catch {
          /* already dismissed */
        }
      }
    }
    for (const q of fresh) {
      if (this.quietAlerts.has(q.path)) continue;
      try {
        if (!Notification.isSupported()) continue;
        const n = new Notification({
          title: tr("任务已 5 分钟没有新输出"),
          body: tr("任务仍在运行，部分工具会在结束后返回结果。点击查看进度。"),
        });
        this.quietAlerts.set(q.path, n);
        n.on('click', () => {
          const current = this.quiet.find((t) => t.path === q.path);
          const state = this.states().find((s) => s.path === q.path && s.conversationId === current?.conversationId);
          if (state && current) this.navigate(destination(state, current.taskId));
        });
        n.on('close', () => {
          if (this.quietAlerts.get(q.path) === n) this.quietAlerts.delete(q.path);
        });
        n.show();
      } catch {
        this.quietAlerts.delete(q.path); /* status in the window and tray still works */
      }
    }
  }
  refresh() {
    this.observe();
    if (!this.tray || this.tray.isDestroyed()) return;
    try {
      this.updateMenu(this.tray);
    } catch {
      /* The Dock remains available if the menu bar is unavailable. */
    }
  }
  private updateMenu(tray: Tray) {
    const projects = menuProjects(this.states(), this.quiet, this.approvals);
    const active = this.activeCount();
    const signature = JSON.stringify([active, projects]);
    if (signature === this.lastMenu) return;
    const waiting = projects.reduce((n, p) => n + p.waiting, 0);
    const summary = active + tr(" 个项目运行中 · ") + waiting + tr(" 项待处理");
    const item = (label: string, target: DesktopTarget) => ({ label, click: () => this.navigate(target) });
    tray.setToolTip('Agent Hub · ' + summary);
    tray.setTitle(waiting ? '! ' + waiting : active ? String(active) : '');
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: tr("打开 Agent Hub"), click: this.focus },
        item(tr("新建任务…"), { action: 'new-task' }),
        { type: 'separator' },
        { label: summary, enabled: false },
        ...projects.map((p) =>
          p.items.length
            ? { label: p.label, submenu: [item(tr("打开项目"), p.target), ...p.items.map((t) => item(t.label, t.target))] }
            : item(p.label, p.target),
        ),
        { type: 'separator' },
        { label: tr("退出 Agent Hub"), click: () => app.quit() },
      ]),
    );
    this.lastMenu = signature;
  }
  dispose() {
    clearInterval(this.timer);
    clearTimeout(this.refreshTimer);
    process.off('uncaughtExceptionMonitor', this.fatal);
    app.off('child-process-gone', this.childGone);
    powerMonitor.off('suspend', noteWorkSuspension);
    powerMonitor.off('resume', this.resumed);
    this.saveWindow?.();
    this.store.close();
    this.tray?.destroy();
    for (const n of this.quietAlerts.values()) n.close();
    setClaudeQuotaConsent(false);
    this.authorizing = undefined;
  }
}
