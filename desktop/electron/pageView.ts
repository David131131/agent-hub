import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { dialog, session, WebContentsView, type BrowserWindow } from 'electron';
import type { PageRequest, PreviewBounds } from '../src/shared/previews.js';
import { scheme, isPageOrigin, pageResources } from './projectPreview.js';

// The embedded page has no preload, project IPC, shared origin or persistent browser profile.
export class PageView {
  private active?: { token: string; bounds: PreviewBounds; view?: WebContentsView; parent: BrowserWindow };
  close(token?: string) {
    const current = this.active;
    if (!current || (token && current.token !== token)) return;
    this.active = undefined;
    const { view, parent } = current;
    if (!view) return;
    if (!parent.isDestroyed()) parent.contentView.removeChildView(view);
    if (!view.webContents.isDestroyed()) {
      const ses = view.webContents.session;
      ses.protocol.unhandle(scheme);
      ses.webRequest.onBeforeRequest((_details, reply) => reply({ cancel: true }));
      view.webContents.close({ waitForBeforeUnload: false });
    }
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
    this.close();
    const { token, interactive, name } = request;
    this.active = { token, bounds: request.bounds, parent };
    try {
      const host = randomUUID();
      const page = await pageResources(await root(), name, host, interactive);
      if (this.active?.token !== token || parent.isDestroyed()) return;
      const ses = session.fromPartition('agent-hub-page-preview', { cache: false });
      ses.setPermissionCheckHandler(() => false);
      ses.setPermissionRequestHandler((_wc, _permission, reply) => reply(false));
      ses.setDevicePermissionHandler(() => false);
      ses.setDisplayMediaRequestHandler((_req, reply) => reply({}));
      if (!ses.listenerCount('will-download')) ses.on('will-download', (e) => e.preventDefault());
      ses.webRequest.onBeforeRequest((details, reply) => reply({ cancel: !isPageOrigin(details.url, host) }));
      const view = new WebContentsView({
        webPreferences: {
          session: ses,
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: true,
          webSecurity: true,
          webviewTag: false,
          javascript: interactive,
          devTools: false,
          disableDialogs: true,
          spellcheck: false,
          allowRunningInsecureContent: false,
        },
      });
      this.active.view = view;
      ses.protocol.handle(scheme, page.respond);
      const wc = view.webContents;
      wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
      wc.setWindowOpenHandler(() => ({ action: 'deny' }));
      wc.on('will-navigate', (e) => e.preventDefault());
      wc.on('will-frame-navigate', (e) => e.preventDefault());
      wc.on('will-redirect', (e) => e.preventDefault());
      wc.on('will-attach-webview', (e) => e.preventDefault());
      wc.on('will-prevent-unload', (e) => e.preventDefault());
      wc.on('before-input-event', (event, input) => {
        if (input.type === 'keyDown' && input.key === 'Escape' && !parent.isDestroyed()) {
          event.preventDefault();
          parent.webContents.send('hub:pageExit', token, '');
        }
      });
      wc.once('render-process-gone', () => {
        if (this.active?.token === token && !parent.isDestroyed()) {
          parent.webContents.send('hub:pageExit', token, '页面进程已退出，请刷新或关闭交互后重试。');
          this.close(token);
        }
      });
      view.setBackgroundColor('#ffffff');
      this.resize(token, this.active.bounds);
      await wc.loadURL(page.url);
      if (this.active?.token !== token || parent.isDestroyed()) return;
      parent.contentView.addChildView(view);
    } catch (err) {
      if (this.active?.token !== token) return;
      this.close(token);
      throw err;
    }
  }

  async save(token: string) {
    const current = this.active;
    if (!current?.view || current.token !== token) throw new Error('请先打开页面。');
    const image = await current.view.webContents.capturePage();
    if (image.isEmpty() || this.active !== current) throw new Error('页面已切换，请重新截图。');
    const result = await dialog.showSaveDialog(current.parent, {
      title: '保存预览截图',
      defaultPath: 'Agent-Hub-' + Date.now() + '.png',
      filters: [{ name: 'PNG', extensions: ['png'] }],
    });
    if (result.canceled || !result.filePath) return false;
    await writeFile(result.filePath, image.toPNG());
    return true;
  }
}
