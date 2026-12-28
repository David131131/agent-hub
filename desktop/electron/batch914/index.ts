import { randomUUID } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { BrowserWindow, session, type WebContents } from 'electron';
import { assertProject, projectKey } from '../../../src/core/projectIdentity.js';
import type { Check } from '../../../src/core/verification.js';
import { unverifiedPlayer } from '../../../src/core/verification914/viewport.js';
import { canonicalPath } from '../../../src/core/windowsPaths.js';
import { createBrowserProbe, watchIssues } from '../checks/browser.js';
import type { BrowserProbe } from '../checks/contract.js';
import { isPageOrigin, pageResources, scheme } from '../projectPreview.js';
import { checkPlayer } from './media.js';
import { checkChannel } from './channels.js';
import { installMonitor } from './signal.js';
import { playerObstruction } from '../validation915/occlusion.js';
import { Findings, playerButton, views, type Sample } from './results.js';
import { Interactions } from '../validation915/index.js';

interface Input {
  root: string;
  signal: AbortSignal;
  progress?: (line: string) => void;
  /** True only after the main process obtained explicit extended consent. */
  extended?: boolean;
  /** Host-only frozen resources from this dispatch. Missing entries fail closed. */
  sources?: ReadonlyMap<string, Uint8Array>;
}

const skipped = (detail: string): Check[] => [{ name: '页面验收 · 布局', state: 'skipped', detail }];

// Only a closed function runs in the isolated world. Foreign URL load failures
// are not proof that the candidate's local images are broken.
async function sample(): Promise<Sample | null> {
  const painted = await new Promise<boolean>(resolve => {
    const timer = setTimeout(() => resolve(false), 1100);
    requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(timer); resolve(true); }));
  });
  if (!painted) return null;
  const images = document.images;
  let collapsed = false;
  let broken = 0, external = 0, pending = images.length > 512 ? 1 : 0;
  for (let i = 0; i < Math.min(images.length, 512); i++) {
    const img = images[i];
    const src = img.currentSrc || img.src;
    if (!src || !img.getClientRects().length || getComputedStyle(img).visibility !== 'visible') continue;
    if (!img.complete) { pending++; continue; }
    const url = new URL(src, location.href);
    const local = url.protocol === location.protocol && url.host === location.host;
    if (!img.naturalWidth) {
      if (local) broken++;
      else external++;
      continue;
    }
    // A decoded file can still occupy zero space (e.g. max-width computed
    // from a zero-sized container). Flag a possible missing content image,
    // not a broken URL. Never return its source, alt text or a screenshot.
    if (!collapsed && local && img.naturalWidth >= 128 && img.naturalHeight >= 80 &&
        img.alt.trim() && !img.closest('[hidden],[inert],[aria-hidden="true"],[role="presentation"],[role="none"]')) {
      const { width, height } = img.getBoundingClientRect();
      collapsed = (width === 0 || height === 0) && Math.max(width, height) >= 64;
    }
  }
  return { width: innerWidth, height: innerHeight, dark: matchMedia('(prefers-color-scheme:dark)').matches, broken, pending, external, collapsed };
}

async function observe(wc: WebContents, probe: BrowserProbe, signal: AbortSignal, progress?: Input['progress'], extended?: boolean) {
  const findings = new Findings();
  const read = (): Promise<Sample | null | undefined> =>
    wc.executeJavaScriptInIsolatedWorld(17414, [{ code: '(' + sample.toString() + ')()' }]);
  for (const [i, view] of views.entries()) {
    signal.throwIfAborted();
    probe.signal.throwIfAborted();
    const { width, height, dark } = view;
    if (!dark) progress?.('页面验收 · 视口 ' + (i / 2 + 1) + '/7 · 浅色与深色');
    signal.throwIfAborted();
    // The shared probe exposes three presets. The extra fixed sizes never
    // cross IPC and use its own debugger connection, one command at a time.
    await wc.debugger.sendCommand('Emulation.setDeviceMetricsOverride', {
      width, height, screenWidth: width, screenHeight: height, deviceScaleFactor: 1, mobile: false, scale: 1,
    });
    await wc.debugger.sendCommand('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }],
    });
    let state = await read();
    // A cold renderer can miss its first two animation frames. Only retry
    // this read, never a navigation, click or model call. An absent sample
    // leaves this viewport unverified without erasing other measurements.
    if (!state || state.pending || state.collapsed) {
      signal.throwIfAborted();
      probe.signal.throwIfAborted();
      state = await read();
    }
    if (!state) continue;
    const page = await probe.observe();
    if (page.sensitive) return;
    if (extended && page.covered && playerButton(page.controls, false) && page.controls.every(c => c.sensitive === false)) {
      state.obstructed = (await playerObstruction(wc, signal)) === 'stable';
    }
    findings.add(view, page, state);
  }
  return findings;
}

/**
 * Main process only, after explicit consent bound to this candidate. No
 * renderer-supplied URL, script, selector, command or action is accepted.
 * Unlike a visible PageView, this window must be muted BEFORE navigation.
 */
export async function checkLocalPage({ root, signal: parent, progress, extended, sources }: Input): Promise<Check[]> {
  const deadline = AbortSignal.timeout(20_000);
  const signal = AbortSignal.any([parent, deadline]);
  const host = randomUUID();
  let window: BrowserWindow | undefined;
  let probe: BrowserProbe | undefined;
  let ses: Electron.Session | undefined;
  let restricted = false, deniedLocal = false, uncaught = false, registered = false;
  let attempted = false;
  const prevent = (event: { preventDefault(): void }) => { attempted = true; event.preventDefault(); };

  async function run(): Promise<Check[]> {
    signal.throwIfAborted();
    if (!isAbsolute(root) || !lstatSync(root).isDirectory() || lstatSync(join(root, 'package.json'), { throwIfNoEntry: false }))
      return skipped('只支持本地静态页面入口。');
    const identity = projectKey(root);
    const page = await pageResources(canonicalPath(root), 'index.html', host, true, sources);
    signal.throwIfAborted();
    assertProject(root, identity);
    ses = session.fromPartition('agent-hub-offline-' + host, { cache: false });
    ses.enableNetworkEmulation({ offline: true });
    ses.setPermissionCheckHandler(() => false);
    ses.setPermissionRequestHandler((_wc, _permission, reply) => { attempted = true; reply(false); });
    ses.setDevicePermissionHandler(() => false);
    ses.setDisplayMediaRequestHandler((_req, reply) => { attempted = true; reply({}); });
    ses.on('will-download', prevent);
    ses.webRequest.onBeforeRequest(({ url, method }, reply) => {
      const allow = method === 'GET' && isPageOrigin(url, host);
      if (!allow) restricted = true;
      reply({ cancel: !allow });
    });
    ses.protocol.handle(scheme, async request => {
      if (signal.aborted) return new Response(null, { status: 403 });
      const response = await page.respond(request);
      // A 403 can reflect a size, type or parallel read limit, not a bad file.
      if (!response.ok) deniedLocal = true;
      return response;
    });
    registered = true;
    window = new BrowserWindow({
      width: 1440, height: 900, show: false, focusable: false, skipTaskbar: true, autoHideMenuBar: true,
      webPreferences: {
        session: ses, nodeIntegration: false, contextIsolation: true, webSecurity: true, sandbox: true,
        disableDialogs: true, spellcheck: false, webviewTag: false, backgroundThrottling: false,
        autoplayPolicy: 'document-user-activation-required', allowRunningInsecureContent: false, devTools: false,
      },
    });
    const wc = window.webContents;
    wc.setAudioMuted(true);
    wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
    wc.setWindowOpenHandler(() => { attempted = true; return { action: 'deny' }; });
    wc.on('will-navigate', prevent);
    wc.on('will-frame-navigate', prevent);
    wc.on('will-redirect', prevent);
    wc.on('will-attach-webview', prevent);
    wc.on('will-prevent-unload', e => e.preventDefault());
    // Initialise Chromium before attaching Runtime. A newly hidden window
    // has no renderer to acknowledge this command until its first document.
    await wc.loadURL('about:blank');
    signal.throwIfAborted();
    watchIssues(wc);
    // A page-controlled console.error is not a trustworthy exception receipt.
    wc.debugger.on('message', (_event, method, params) => {
      if (method === 'Page.fileChooserOpened') attempted = true;
      if (method !== 'Runtime.exceptionThrown') return;
      const description = params?.exceptionDetails?.exception?.description;
      if (typeof description === 'string' &&
          /^(?:NetworkError|SecurityError|NotAllowedError|NotSupportedError|AbortError|TypeError: Failed to fetch)/.test(description)) {
        restricted = true;
      } else uncaught = true;
    });
    wc.debugger.attach();
    await wc.debugger.sendCommand('Runtime.enable');
    const activity = await installMonitor(wc, randomUUID()).catch(() => async () => -1);
    signal.throwIfAborted();
    if (!wc.isAudioMuted()) return skipped('未能确认预览静音。');
    await wc.loadURL(page.url);
    signal.throwIfAborted();
    if (wc.getURL() !== page.url) return skipped('页面入口已变化。');
    wc.debugger.detach();
    probe = createBrowserProbe(wc);
    await wc.debugger.sendCommand('Runtime.enable');
    await wc.debugger.sendCommand('Page.setInterceptFileChooserDialog', { enabled: true });
    const findings = await observe(wc, probe, signal, progress, extended === true);
    if (!findings) return skipped('页面可能涉及敏感信息，已停止抽查。');
    signal.throwIfAborted();
    const clean = () => !attempted && !restricted && !deniedLocal && !uncaught &&
      wc.getURL() === page.url && probe!.issues().length === 0;
    const extra = extended === true ? new Interactions({
      wc, probe, signal, activity, allowed: clean,
      async reload() {
        signal.throwIfAborted();
        assertProject(root, identity);
        if (!clean() || !wc.isAudioMuted()) throw Error();
        await wc.loadURL(page.url);
        assertProject(root, identity);
      },
    }) : undefined;
    // A blocked interaction cannot count as full verification of a player.
    // Do not retry on a later frame if the initial safety check failed.
    const ready = !extra || await extra.ready();
    const media = ready ? await checkPlayer(wc, probe, signal, activity, extra) : undefined;
    const channel = ready && (!extra || await extra.ready()) ?
      await checkChannel(wc, probe, signal, clean) : undefined;
    if (ready) await extra?.finish(channel?.state === 'passed');
    await delay(100, undefined, { signal });
    probe.signal.throwIfAborted();
    assertProject(root, identity);
    const issues = probe.issues();
    const checks = findings.check(uncaught, issues.some(x => x.kind === 'console'),
      restricted || issues.some(x => x.kind === 'network'), deniedLocal);
    if (media) checks.push(media);
    else if (!ready && findings.hasPlayer)
      checks.push({name:'页面验收 · 播放', state:'skipped', detail:unverifiedPlayer});
    if (channel && !extra?.results.some(c => c.name === channel.name)) checks.push(channel);
    if (extra) checks.push(...extra.results);
    return checks;
  }

  let abort!: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(Error());
    signal.addEventListener('abort', abort, { once: true });
  });
  try {
    return await Promise.race([run(), cancelled]);
  } catch {
    return skipped(parent.aborted ? '页面验收已取消。' : deadline.aborted ? '页面验收超时。' : '未能完成本地页面验收，请人工核对。');
  } finally {
    signal.removeEventListener('abort', abort);
    void probe?.dispose().catch(() => {});
    if (window && !window.isDestroyed()) window.destroy();
    if (ses) {
      if (registered) ses.protocol.unhandle(scheme);
      ses.off('will-download', prevent);
      ses.webRequest.onBeforeRequest(null);
      ses.setPermissionCheckHandler(null);
      ses.setPermissionRequestHandler(null);
      ses.setDevicePermissionHandler(null);
      ses.setDisplayMediaRequestHandler(null);
      void ses.closeAllConnections().catch(() => {});
      void ses.clearStorageData().catch(() => {});
    }
  }
}
