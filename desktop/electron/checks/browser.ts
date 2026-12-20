import type { WebContents } from 'electron';
import { setTimeout as delay } from 'node:timers/promises';
import type { Device, Scheme } from '../../src/shared/checks.js';
import type { BrowserAction, BrowserProbe, Observation } from './contract.js';
import { script, type Request, type Point } from './browser/dom.js';
import { watchIssues, networkIssue, readIssues, record, muteIssues } from './browser/issues.js';
import { keyCodes, localOrigin, screenshotBounds, validateAction, viewportSize } from './browser/policy.js';

export { watchIssues };
const owners = new WeakSet<WebContents>();
const stopped = () => Error('验收已停止或页面已改变。');
const blocked = () => Error('目标已变化、被遮挡或不允许自动操作，请重新检查。');
const manual = () => Error('自动操作已暂停，请先交还控制权。');
const world = 17401;
const maxBytes = 8 * 1024 * 1024;

async function bounded<T>(promise: Promise<T>, ms = 5000) {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(Error('本地页面响应超时。')), ms);
        timer.unref();
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export function createBrowserProbe(contents: WebContents): BrowserProbe {
  if (contents.isDestroyed() || contents.session.isPersistent()) throw Error('仅允许验收已就绪的隔离预览。');
  const origin = localOrigin(contents.getURL());
  if (!origin) throw Error('仅允许验收本次本地预览。');
  if (owners.has(contents) || contents.debugger.isAttached()) throw Error('本页已在验收或调试中。');
  return new Probe(contents, origin);
}

class Probe implements BrowserProbe {
  private readonly life = new AbortController();
  readonly signal = this.life.signal;
  private manual = false;
  private epoch = 0;
  private nextId = 1;
  private busy = false;
  private closing?: Promise<void>;
  private mouse?: Point;
  private key?: keyof typeof keyCodes;
  private initialSize?: { width: number; height: number };
  private attached = true;
  private sending = 0;
  private scale = 1;

  constructor(
    private readonly wc: WebContents,
    private readonly origin: string,
  ) {
    wc.debugger.attach();
    owners.add(wc);
    watchIssues(wc);
    wc.debugger.on('message', this.message);
    wc.debugger.once('detach', this.detached);
    wc.once('destroyed', this.stop);
    wc.once('render-process-gone', this.stop);
    wc.on('will-frame-navigate', this.navigation);
    wc.on('will-redirect', this.navigation);
    wc.on('did-start-navigation', this.started);
    wc.on('before-input-event', this.physicalInput);
    wc.on('before-mouse-event', this.physicalInput);
    void this.command('Network.enable').catch(() => this.stop());
  }

  private message = (_e: unknown, method: string, params: Parameters<typeof networkIssue>[2]) => {
    if (!this.manual && !this.signal.aborted) networkIssue(this.wc, method, params);
  };
  private detached = () => {
    this.attached = false;
    this.stop();
  };
  private stop = () => {
    void this.dispose();
  };
  private navigation = (event: { isMainFrame: boolean; url: string; preventDefault(): void }) => {
    if (!event.isMainFrame || localOrigin(event.url) !== this.origin) {
      event.preventDefault();
      record(this.wc, 'network', '已阻止离开本地预览。');
    }
  };
  private started = (event: { isMainFrame: boolean; url: string }) => {
    if (event.isMainFrame && localOrigin(event.url) !== this.origin) this.stop();
  };
  private physicalInput = (event: { preventDefault(): void }) => {
    if (!this.manual && !this.signal.aborted && !this.sending) event.preventDefault();
  };

  private check(epoch: number) {
    if (
      this.signal.aborted ||
      !this.attached ||
      this.wc.isDestroyed() ||
      localOrigin(this.wc.getURL()) !== this.origin
    ) {
      this.stop();
      throw stopped();
    }
    if (this.manual || this.epoch !== epoch) throw manual();
  }

  // Commands and isolated scripts never cross IPC. Only the closed probe API does.
  private command(method: string, params?: Record<string, unknown>) {
    // Chromium reports coordinates in the emulated page, but dispatches in the
    // scaled child view. Electron also forwards these events to before-mouse-event.
    if (method === 'Input.dispatchMouseEvent' && params) {
      params = { ...params, x: Number(params.x) * this.scale, y: Number(params.y) * this.scale };
    }
    const input = method.startsWith('Input.');
    if (input) this.sending++;
    return bounded(this.wc.debugger.sendCommand(method, params)).finally(() => {
      if (input) this.sending--;
    });
  }
  private evaluate<T>(request: Request): Promise<T> {
    return bounded(this.wc.executeJavaScriptInIsolatedWorld(world, [{ code: script(request) }]));
  }
  private async run<T>(job: (epoch: number) => Promise<T>) {
    const epoch = this.epoch;
    this.check(epoch);
    if (this.busy) throw Error('上一次页面操作尚未结束。');
    this.busy = true;
    try {
      const result = await job(epoch);
      this.check(epoch);
      return result;
    } finally {
      this.busy = false;
    }
  }

  async viewport(device: Device, scheme: Scheme) {
    const size = viewportSize(device, scheme);
    return this.run(async (epoch) => {
      this.initialSize ??= await this.evaluate({ op: 'viewport' });
      this.check(epoch);
      const { width, height } = size;
      const scale = (this.scale = Math.min(1, this.initialSize.width / width, this.initialSize.height / height));
      await this.command('Emulation.setDeviceMetricsOverride', {
        width,
        height,
        screenWidth: width,
        screenHeight: height,
        deviceScaleFactor: 1,
        mobile: false,
        scale,
      });
      this.check(epoch);
      await this.command('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
      this.check(epoch);
      await this.evaluate({ op: 'settle' });
    });
  }

  observe() {
    return this.run(async () => {
      const start = this.nextId;
      this.nextId += 200;
      return this.evaluate<Observation>({ op: 'observe', start });
    });
  }

  private async point(id: number, epoch: number, scroll = false, fill = false) {
    this.check(epoch);
    const point = await this.evaluate<Point | null>({ op: 'target', id, scroll, fill });
    this.check(epoch);
    if (!point) throw blocked();
    return point;
  }

  private async move(point: Point, epoch: number) {
    this.check(epoch);
    await this.evaluate({ op: 'cursor', ...point });
    this.check(epoch);
    if (this.mouse) this.mouse = point;
    await this.command('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      ...point,
      button: this.mouse ? 'left' : 'none',
      buttons: this.mouse ? 1 : 0,
    });
  }
  private async release() {
    const key = this.key,
      point = this.mouse;
    this.mouse = undefined;
    this.key = undefined;
    if (!this.attached || this.wc.isDestroyed()) return;
    if (key)
      await this.command('Input.dispatchKeyEvent', {
        type: 'keyUp',
        key,
        code: key,
        windowsVirtualKeyCode: keyCodes[key],
      });
    if (point)
      await this.command('Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        ...point,
        button: 'left',
        buttons: 0,
        clickCount: 1,
      });
  }

  async perform(action: BrowserAction) {
    action = { ...action };
    validateAction(action);
    return this.run(async (epoch) => {
      try {
        if (action.type === 'scroll') {
          const { width, height } = await this.evaluate<{ width: number; height: number }>({ op: 'viewport' });
          this.check(epoch);
          await this.command('Input.dispatchMouseEvent', {
            type: 'mouseWheel',
            x: width / 2,
            y: height / 2,
            deltaX: 0,
            deltaY: action.y,
          });
        } else if (action.type === 'press') {
          if (!(await this.evaluate<boolean>({ op: 'keyboard' }))) throw blocked();
          this.check(epoch);
          const key = (this.key = action.key);
          await this.command('Input.dispatchKeyEvent', {
            type: 'rawKeyDown',
            key,
            code: key,
            windowsVirtualKeyCode: keyCodes[key],
          });
        } else {
          const first = await this.point(action.id, epoch, true);
          await this.move(first, epoch);
          await delay(150);
          if (action.type === 'hover') {
            this.check(epoch);
            await this.evaluate({ op: 'settle' });
            return;
          }
          const point = await this.point(action.id, epoch, false, action.type === 'fill');
          if (Math.abs(first.x - point.x) > 2 || Math.abs(first.y - point.y) > 2) throw blocked();
          this.check(epoch);
          if (action.type === 'fill') {
            await this.command('Input.insertText', { text: action.value });
          } else if (action.type === 'click' || action.type === 'drag') {
            const end = action.type === 'drag' ? await this.point(action.to, epoch) : undefined;
            this.check(epoch);
            this.mouse = point;
            await this.command('Input.dispatchMouseEvent', {
              type: 'mousePressed',
              ...point,
              button: 'left',
              buttons: 1,
              clickCount: 1,
            });
            if (end) {
              for (let i = 1; i <= 12; i++) {
                await delay(18);
                await this.move(
                  { x: point.x + ((end.x - point.x) * i) / 12, y: point.y + ((end.y - point.y) * i) / 12 },
                  epoch,
                );
              }
            }
          }
        }
      } finally {
        await this.release();
      }
      this.check(epoch);
      await this.evaluate({ op: 'settle' });
    });
  }

  async capture(full = false) {
    return this.run(async (epoch) => {
      await this.evaluate({ op: 'clear' });
      const sensitive = () => this.evaluate<boolean>({ op: 'sensitive' });
      const denied = () => Error('页面可能含有敏感信息，已跳过截图。');
      if (await sensitive()) throw denied();
      this.check(epoch);
      const metrics = await this.command('Page.getLayoutMetrics');
      const { pageX, pageY } = metrics.cssLayoutViewport;
      const viewport = await this.evaluate<{ width: number; height: number }>({ op: 'viewport' });
      const width = Math.ceil(full ? Math.max(viewport.width, metrics.cssContentSize.width) : viewport.width);
      const height = Math.ceil(full ? Math.max(viewport.height, metrics.cssContentSize.height) : viewport.height);
      screenshotBounds(width, height);
      this.check(epoch);
      const { data } = await this.command('Page.captureScreenshot', {
        format: 'png',
        captureBeyondViewport: true,
        clip: { x: full ? 0 : pageX, y: full ? 0 : pageY, width, height, scale: 1 },
      });
      this.check(epoch);
      if (!data || data.length > Math.ceil(maxBytes / 3) * 4) throw Error('截图过大或为空，已跳过。');
      if (await sensitive()) throw denied();
      return new Uint8Array(Buffer.from(data, 'base64'));
    });
  }

  issues() {
    return readIssues(this.wc);
  }

  async takeover(manual: boolean) {
    if (this.signal.aborted) throw stopped();
    this.epoch++;
    this.manual = manual;
    muteIssues(this.wc, manual);
    await this.release();
    await this.evaluate({ op: 'end' });
  }

  dispose(): Promise<void> {
    if (this.closing) return this.closing;
    // Abort observers can synchronously call dispose again.
    this.closing = Promise.resolve().then(() => this.restore());
    this.life.abort();
    return this.closing;
  }
  private async restore() {
    const wc = this.wc;
    muteIssues(wc, false);
    try {
      wc.off('destroyed', this.stop);
      wc.off('render-process-gone', this.stop);
      wc.off('will-frame-navigate', this.navigation);
      wc.off('will-redirect', this.navigation);
      wc.off('did-start-navigation', this.started);
      wc.off('before-input-event', this.physicalInput);
      wc.off('before-mouse-event', this.physicalInput);
      wc.debugger.off('message', this.message);
      if (!wc.isDestroyed()) {
        await this.release().catch(() => {});
        if (localOrigin(wc.getURL()) === this.origin) await this.evaluate({ op: 'end' }).catch(() => {});
        if (this.attached && this.initialSize) {
          await this.command('Emulation.setEmulatedMedia', { features: [] }).catch(() => {});
          if (this.attached) await this.command('Emulation.clearDeviceMetricsOverride').catch(() => {});
        }
      }
    } finally {
      if (!wc.isDestroyed() && this.attached && wc.debugger.isAttached()) wc.debugger.detach();
      wc.debugger.off('detach', this.detached);
      owners.delete(wc);
    }
  }
}
