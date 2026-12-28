import type { DebugCommand, ProjectScope } from '../src/shared/development.js';
import { PageDebugger } from './development/debugger.js';
import { tr } from '../src/i18n/index.js';
import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { dialog, session, WebContentsView, type BrowserWindow } from 'electron';
import type {
  PreviewSource,
  DevPageRequest,
  DevPageStatus,
  PageRequest,
  PreviewBounds,
} from '../src/shared/previews.js';
import { scheme, isPageOrigin, pageResources } from './projectPreview.js';
import type { RuntimeKind } from '../src/shared/runtime.js';
import { createBrowserProbe, watchIssues } from './checks/browser.js';
import type { BrowserProbe } from './checks/contract.js';
import { docsFallback } from './runtime/docs.js';
import { devPolicy, devResource } from './devPreviewConfig.js';
import { DevServer, type DevAccess } from './devServer.js';

type OpenPage = {
  token: string;
  bounds: PreviewBounds;
  parent: BrowserWindow;
  view?: WebContentsView;
  server?: DevServer;
  runtime?: boolean;
  unwatch?: () => void;
  ready?: boolean;
  loaded?: boolean;
  interactive?: boolean;
  source?: PreviewSource;
  probe?: BrowserProbe;
  inspector?: PageDebugger;
  url?: string;
  folder?: string;
};
function pageSource({ dir, runId }: PreviewSource): PreviewSource {
  return runId === undefined ? { dir } : { dir, runId };
}
type LocalPage = { url: string; port: number; signal?: AbortSignal; kind?: RuntimeKind; docs?: boolean };
type Page = LocalPage | (Awaited<ReturnType<typeof pageResources>> & { host: string });

// Neither page type gets the application preload, Node, project IPC or a persistent browser profile.
export class PageView {
  private active?: OpenPage;

  close(token?: string) {
    const current = this.active;
    if (!current || (token && current.token !== token)) return;
    this.active = undefined;
    const cleanup = current.server?.stop();
    this.detach(current);
    // App-driven closes (e.g. hide to tray) leave the React dialog mounted.
    if (!token && !current.parent.isDestroyed() && !current.parent.webContents.isDestroyed()) {
      current.parent.webContents.send('hub:pageExit', current.token, '预览已停止，请重启服务或刷新预览。');
    }
    return cleanup;
  }

  private detach(current: OpenPage) {
    current.inspector?.close();
    current.inspector = undefined;
    void current.probe?.dispose();
    current.probe = undefined;
    current.loaded = false;
    current.unwatch?.();
    current.unwatch = undefined;
    const { view, parent } = current;
    current.view = undefined;
    if (!view) return;
    if (!parent.isDestroyed() && current.ready) parent.contentView.removeChildView(view);
    current.ready = false;
    const wc = view.webContents;
    if (wc.isDestroyed()) return;
    const ses = wc.session;
    ses.webRequest.onBeforeRequest((_details, reply) => reply({ cancel: true }));
    wc.close({ waitForBeforeUnload: false });
  }

  private failed(current: OpenPage, error: string) {
    if (this.active !== current) return;
    current.server?.stop();
    this.detach(current);
    if (current.runtime) this.active = undefined;
    if (!current.parent.isDestroyed() && !current.parent.webContents.isDestroyed())
      current.parent.webContents.send('hub:pageExit', current.token, error);
  }

  visible(token:string,visible:boolean) {
    const page=this.active;
    if(page?.token!==token || !page.view || page.view.webContents.isDestroyed())return;
    page.view.setVisible(visible);
  }

  resize(token: string, bounds: PreviewBounds) {
    const current = this.active;
    if (!current || current.token !== token) return;
    current.bounds = bounds;
    if (!current.view || current.parent.isDestroyed()) return;
    const zoom = current.parent.webContents.getZoomFactor();
    const { width, height } = current.parent.getContentBounds();
    const x = Math.max(0, Math.round(bounds.x * zoom));
    const y = Math.max(48, Math.round(bounds.y * zoom));
    current.view.setBounds({
      x,
      y,
      width: Math.max(1, Math.min(width - x, Math.floor(bounds.width * zoom))),
      height: Math.max(1, Math.min(height - y, Math.floor(bounds.height * zoom))),
    });
  }

  async open(parent: BrowserWindow, request: PageRequest, root: () => Promise<string>) {
    this.close(this.active?.token);
    const { token, interactive, name } = request;
    const current = (this.active = { token, bounds: request.bounds, parent, source: pageSource(request),
      folder:name.slice(0,name.lastIndexOf('/')+1) });
    try {
      const host = randomUUID();
      const page = await pageResources(await root(), name, host, interactive);
      await this.show(current, { ...page, host }, interactive);
    } catch (error) {
      if (this.active !== current) return;
      this.close(token);
      throw error;
    }
  }

  async startDev(
    parent: BrowserWindow,
    request: DevPageRequest,
    root: DevAccess['root'],
    permission: DevAccess['permission'],
  ) {
    this.close(this.active?.token);
    const current: OpenPage = (this.active = {
      token: request.token,
      bounds: request.bounds,
      parent,
      source: pageSource(request),
    });
    const server = (current.server = new DevServer((error) => this.failed(current, error)));
    try {
      const page = await server.start({
        root,
        permission,
        confirm: async ({ root: path, command, mode, framework }) => {
          const level = mode === 'ask' ? '请求批准' : mode === 'auto' ? '自动' : '完全访问';
          const choice = await dialog.showMessageBox(parent, {
            type: 'warning',
            message: tr("启动 ") + framework + tr(" 开发预览？"),
            detail: [
              path,
              command,
              tr("当前权限 · ") + level,
              tr("将以当前用户身份执行本地 Vite、项目配置和插件。它们可以读写文件、访问网络，请只启动可信项目。"),
              tr("预览页仅连接本次本机服务。不安装依赖，不运行 npm 脚本。关闭预览会停止服务。"),
            ].join('\n\n'),
            buttons: [tr("取消"), tr("信任并启动")],
            defaultId: 0,
            cancelId: 0,
          });
          return choice.response === 1 && this.active === current && !parent.isDestroyed();
        },
      });
      await this.show(current, page, true);
    } catch (error) {
      if (this.active !== current) return;
      server.stop();
      this.detach(current);
      throw error;
    }
  }

  async showRuntime(
    parent: BrowserWindow,
    token: string,
    bounds: PreviewBounds,
    endpoint: LocalPage,
    source?: PreviewSource,
  ) {
    // A hidden window cannot produce the frame Next needs for hydration.
    // Reopen from the visible console instead of reporting a blank preview as ready.
    if (parent.isDestroyed() || !parent.isVisible() || parent.isMinimized())
      throw Error('请回到 Agent Hub 主窗口，重新打开运行页面。');
    if (
      !Number.isInteger(endpoint.port) ||
      endpoint.port < 1 ||
      endpoint.port > 65535 ||
      !devResource(endpoint.url, endpoint.port, false) ||
      endpoint.signal?.aborted
    )
      throw Error('本地服务地址无效或已经停止。');
    this.close(this.active?.token);
    const current: OpenPage = (this.active = {
      parent,
      token,
      bounds,
      runtime: true,
      source: source && pageSource(source),
    });
    const stopped = () => this.failed(current, '运行服务已停止。');
    endpoint.signal?.addEventListener('abort', stopped, { once: true });
    current.unwatch = () => endpoint.signal?.removeEventListener('abort', stopped);
    try {
      await this.show(current, endpoint, true);
      if (endpoint.signal?.aborted) throw Error('运行服务已停止。');
    } catch (error) {
      if (this.active === current) this.close(token);
      throw error;
    }
  }

  private readyPage(token: string) {
    const p = this.active;
    if (
      !p ||
      p.token !== token ||
      !p.ready ||
      !p.loaded ||
      !p.view ||
      p.parent.isDestroyed() ||
      p.view.webContents.isDestroyed() ||
      p.view.webContents.isLoadingMainFrame()
    )
      return;
    return p;
  }

  source(token: string): PreviewSource | undefined {
    const source = this.readyPage(token)?.source;
    return source && pageSource(source);
  }

  async inspect(source:ProjectScope, token:string, command:DebugCommand) {
    // A reload can pause on the first script, before did-stop-loading. A
    // previously bound debugger must remain resumable during that interval.
    const page = command.type==='attach' ? this.readyPage(token) : this.active;
    if(!page || page.token!==token || !page.view || !page.url || !page.interactive || page.source?.dir!==source.dir ||
       page.source.runId || page.view.webContents.isDestroyed() || (page.probe && !page.probe.signal.aborted)) return null;
    if(command.type==='attach') {
      if(page.inspector?.active)return null;
      const inspector = new PageDebugger(page.view.webContents,page.url,page.folder||'',source.projectKey,()=>{
        // Notify only the owning window. The renderer must read through the
        // same token, project and visibility checks as before.
        if(this.active!==page || page.inspector!==inspector || page.parent.isDestroyed())return;
        const host=page.parent.webContents;
        if(!host.isDestroyed() && !host.isCrashed())host.send('hub:debugChanged',token);
      });
      page.inspector=inspector;
      await page.inspector.start(command.exceptions);
    }
    const inspector=page.inspector;
    if(!inspector || inspector.projectKey!==source.projectKey)return null;
    const result=await inspector.handle(command);
    return this.active===page && page.inspector===inspector ? result : null;
  }

  probe(token: string): BrowserProbe {
    const page = this.readyPage(token);
    if (!page?.interactive || !page.view) throw Error('请先打开可交互的本地预览。');
    if (page.inspector?.active) throw Error(tr("请先结束调试，再运行页面检查。"));
    if (page.probe && !page.probe.signal.aborted) throw Error('当前页面已有验收任务。');
    return (page.probe = createBrowserProbe(page.view.webContents));
  }

  status(token: string): DevPageStatus {
    const current = this.active;
    if (!current?.server || current.token !== token) {
      return { phase: 'error', logs: [], command: '', error: '预览已停止，请重启服务或刷新预览。' };
    }
    return current.server.status;
  }

  private async show(current: OpenPage, page: Page, javascript: boolean) {
    const { parent, token, server } = current;
    if (this.active !== current || parent.isDestroyed()) return;
    const dynamic = 'port' in page;
    const ses = session.fromPartition('agent-hub-page-' + randomUUID(), { cache: false });
    if (dynamic) {
      await ses.setProxy({ mode: 'direct' });
      if (this.active !== current || parent.isDestroyed()) return;
    }
    ses.setPermissionCheckHandler(() => false);
    ses.setPermissionRequestHandler((_wc, _permission, reply) => reply(false));
    ses.setDevicePermissionHandler(() => false);
    ses.setDisplayMediaRequestHandler((_req, reply) => reply({}));
    const denyDownload = (e: { preventDefault(): void }) => e.preventDefault();
    ses.on('will-download', denyDownload);
    if (dynamic) {
      const policy = devPolicy(page.port, page.kind === 'next');
      ses.webRequest.onBeforeRequest(({ url, resourceType, method }, reply) => {
        const allow = ['GET', 'HEAD'].includes(method) && devResource(url, page.port, resourceType === 'webSocket');
        reply({ cancel: !allow });
      });
      ses.webRequest.onHeadersReceived(({ responseHeaders, resourceType }, reply) => {
        if (resourceType !== 'mainFrame') return reply({});
        const headers = { ...responseHeaders };
        const csp =
          Object.keys(headers).find((k) => k.toLowerCase() === 'content-security-policy') ?? 'Content-Security-Policy';
        headers[csp] = [...(headers[csp] ?? []), policy];
        headers['X-DNS-Prefetch-Control'] = ['off'];
        reply({ responseHeaders: headers });
      });
    } else {
      ses.webRequest.onBeforeRequest(({ url }, reply) => reply({ cancel: !isPageOrigin(url, page.host) }));
    }
    const view = (current.view = new WebContentsView({
      webPreferences: {
        session: ses,
        // Next dev keeps the body hidden until the first animation frame. An
        // occluded macOS child view can otherwise stall before hydration.
        // The owner tears down this view when the host window is hidden.
        backgroundThrottling: !(dynamic && page.kind === 'next'),
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        webviewTag: false,
        javascript,
        devTools: false,
        disableDialogs: true,
        spellcheck: false,
        allowRunningInsecureContent: false,
      },
    }));
    if (!dynamic) ses.protocol.handle(scheme, page.respond);
    const wc = view.webContents;
    wc.once('destroyed', () => {
      if (!dynamic) ses.protocol.unhandle(scheme);
      ses.webRequest.onBeforeRequest(null);
      ses.webRequest.onHeadersReceived(null);
      ses.off('will-download', denyDownload);
      ses.setPermissionCheckHandler(null);
      ses.setPermissionRequestHandler(null);
      ses.setDevicePermissionHandler(null);
      ses.setDisplayMediaRequestHandler(null);
      void ses.closeAllConnections().catch(() => {});
      void ses.clearStorageData().catch(() => {});
    });
    current.url = page.url;
    current.interactive = javascript;
    if (javascript) watchIssues(wc);
    wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('will-navigate', (e) => {
      if (!dynamic || !devResource(e.url, page.port, false)) e.preventDefault();
    });
    wc.on('will-frame-navigate', (e) => {
      if (!dynamic || !e.isMainFrame || !devResource(e.url, page.port, false)) e.preventDefault();
    });
    wc.on('will-redirect', (e) => e.preventDefault());
    wc.on('will-attach-webview', (e) => e.preventDefault());
    wc.on('will-prevent-unload', (e) => e.preventDefault());
    if (server)
      wc.on('console-message', ({ level, message }) => {
        if (level === 'warning' || level === 'error') server.log(message);
      });
    wc.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown' && input.key === 'Escape' && !parent.isDestroyed()) {
        event.preventDefault();
        parent.webContents.send('hub:pageExit', token, '');
      }
    });
    wc.once('render-process-gone', () => this.failed(current, '页面进程已退出，请重新打开预览。'));
    view.setBackgroundColor('#ffffff');
    this.resize(token, current.bounds);
    // Attach before navigation so Chromium associates the first paint with an
    // actual window. A Next page waits for that frame to reveal its content.
    if (dynamic && page.kind === 'next') {
      parent.contentView.addChildView(view);
      current.ready = true;
    }
    await wc.loadURL(page.url);
    // loadURL resolves on did-finish-load, before Electron clears the loading flag.
    if (!wc.isDestroyed() && wc.isLoadingMainFrame()) {
      await new Promise<void>((resolve) => {
        const done = () => {
          wc.off('did-stop-loading', done);
          wc.off('destroyed', done);
          resolve();
        };
        wc.once('did-stop-loading', done);
        wc.once('destroyed', done);
      });
    }
    if (this.active !== current || parent.isDestroyed() || current.view !== view) return;
    if (dynamic && page.kind === 'next') {
      wc.invalidate();
      // A responding HTTP port or an HMR connection alone does not mean a
      // Next page is visible. Check for a frame without touching project JS.
      const frame = wc
        .executeJavaScriptInIsolatedWorld(1001, [
          { code: 'new Promise(done => requestAnimationFrame(() => done(true)))' },
        ])
        .catch(() => false);
      const drawn = await Promise.race([frame, delay(4000, false, { ref: false })]);
      if (this.active !== current || parent.isDestroyed() || current.view !== view) return;
      if (!drawn) throw Error('页面尚未显示。请将 Agent Hub 窗口移到前台，点击「返回页面」重试。');
    }
    if (dynamic && page.kind === 'fastapi' && page.docs)
      void wc.executeJavaScriptInIsolatedWorld(1001, [{ code: docsFallback }]).catch(() => {});
    if (!current.ready) {
      parent.contentView.addChildView(view);
      current.ready = true;
    }
    current.loaded = true;
  }

  async capture(token: string): Promise<Uint8Array> {
    const current = this.active;
    if (!current?.ready || !current.view || current.token !== token) throw new Error('请先打开页面。');
    // loadURL may finish before the first compositor frame after restoring a hidden window.
    const wc = current.view.webContents;
    for (let i = 0; i < 6; i++) {
      if (i) await delay(80);
      if (this.active !== current || !current.ready || wc.isDestroyed()) break;
      const image = await wc.capturePage();
      if (this.active !== current || !current.ready) break;
      if (!image.isEmpty()) return new Uint8Array(image.toPNG());
    }
    throw new Error(this.active === current ? '页面尚未绘制完成，请稍后再试。' : '页面已切换，请重新截图。');
  }

  async save(token: string) {
    const current = this.active;
    if (!current) throw new Error('请先打开页面。');
    const bytes = await this.capture(token);
    const result = await dialog.showSaveDialog(current.parent, {
      title: tr("保存预览截图"),
      defaultPath: 'Agent-Hub-' + Date.now() + '.png',
      filters: [{ name: 'PNG', extensions: ['png'] }],
    });
    if (result.canceled || !result.filePath) return false;
    await writeFile(result.filePath, bytes);
    return true;
  }
}
