import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { BrowserWindow } from 'electron';
import { DESKTOP_TEST_WORD, type DesktopCase } from '../../src/shared/desktopChecks.js';
import { inspectWindow, type PageRequest } from './dom.js';
import type { Outcome } from './results.js';

type Command = {
  id: string;
  op: 'check' | 'capture' | 'cancel' | 'takeover';
  manual?: boolean;
  step?: DesktopCase;
  verifyOnly?: boolean;
  expires: number;
};

// Runs inside *only* the newly spawned project main process. No global
// automation, debugger, preload in the project renderer or parent Node IPC.
function boot(load: NodeRequire, inspect: string, word: string) {
  const { app, BrowserWindow, screen, dialog } = load('electron') as typeof import('electron');
  const { Socket } = load('node:net') as typeof import('node:net');
  const fs = load('original-fs') as typeof import('node:fs');
  const { fileURLToPath } = load('node:url') as typeof import('node:url');
  const path = load('node:path') as typeof import('node:path');
  const root = fs.realpathSync(process.cwd());
  const input = new Socket({ fd: 3, readable: true, writable: false });
  const output = new Socket({ fd: 4, readable: false, writable: true });
  let bound: BrowserWindow | undefined,
    state = '',
    windowId = 0,
    generation = 0,
    manual = false,
    closed = false;
  const reply = (data: object) => {
    if (!closed) output.write(JSON.stringify({ pid: process.pid, window: windowId, ...data }) + '\n');
  };
  const restore: Array<() => void> = [];
  const close = () => {
    closed = true;
    generation++;
    clearInterval(timer);
    for (const release of restore) release();
    input.destroy();
    output.destroy();
  };
  // An unparented Electron dialog does not necessarily disable the window.
  // Track its lifetime in this opt-in process, without reading arguments,
  // results or changing the application's dialog choice.
  let dialogs = 0,
    unresponsive = false;
  function trackDialogs() {
    for (const key of [
      'showOpenDialog',
      'showSaveDialog',
      'showMessageBox',
      'showCertificateTrustDialog',
      'showOpenDialogSync',
      'showSaveDialogSync',
      'showMessageBoxSync',
      'showErrorBox',
    ] as const) {
      const fn = dialog[key];
      if (typeof fn !== 'function') continue;
      const wrapped = new Proxy(fn, {
        apply(target, receiver, args) {
          if (closed) return Reflect.apply(target, receiver, args);
          dialogs++;
          generation++;
          let pending = false;
          try {
            const answer = Reflect.apply(target, receiver, args);
            if (answer instanceof Promise) {
              pending = true;
              const finish = () => {
                dialogs--;
              };
              void answer.then(finish, finish);
            }
            return answer;
          } finally {
            if (!pending) dialogs--;
          }
        },
      });
      if (!Reflect.set(dialog, key, wrapped) || dialog[key] !== wrapped) throw Error();
      restore.push(() => {
        if (dialog[key] === wrapped) Reflect.set(dialog, key, fn);
      });
    }
  }
  // Read native window metadata only. During takeover no page script,
  // capture or polling of page content is allowed.
  function status() {
    if (!app.isReady()) return 'waiting';
    if (bound && (bound.isDestroyed() || bound.webContents.isDestroyed() || bound.webContents.isCrashed()))
      return 'gone';
    if (dialogs || unresponsive) return 'manual';
    const windows = BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed() && w.isVisible());
    if (windows.length !== 1) return windows.length || bound ? 'manual' : 'waiting';
    const w = windows[0];
    const wc = w.webContents;
    if (
      (bound && bound !== w) ||
      w.isModal() ||
      w.getParentWindow() ||
      w.isMinimized() ||
      !w.isEnabled() ||
      wc.isDestroyed() ||
      wc.isCrashed() ||
      wc.isDevToolsOpened() ||
      w.isContentProtected() ||
      w.contentView.children.length ||
      wc.getType() !== 'window'
    )
      return 'manual';
    if (wc.isLoadingMainFrame()) return 'waiting';
    if (manual && bound) return 'ready';
    const href = wc.getURL();
    if (!href || href === 'about:blank') return 'waiting';
    const url = new URL(href);
    if (url.protocol !== 'file:' || url.host) return 'manual';
    const file = fileURLToPath(url);
    const rel = path.relative(root, file);
    if (
      !rel ||
      rel === '..' ||
      rel.startsWith('..' + path.sep) ||
      path.isAbsolute(rel) ||
      fs.realpathSync(file) !== file ||
      !fs.statSync(file).isFile()
    )
      return 'manual';
    if (!bound) {
      bound = w;
      windowId = w.id;
      w.once('closed', gone);
      wc.on('unresponsive', () => {
        unresponsive = true;
        generation++;
      });
      wc.on('responsive', () => {
        unresponsive = false;
      });
      wc.once('render-process-gone', gone);
      wc.once('destroyed', gone);
      wc.on('did-start-navigation', (_event, _url, _inPlace, main) => {
        if (main) generation++;
      });
    }
    return 'ready';
  }
  function gone() {
    if (closed) return;
    reply({ state: 'gone' });
    close();
  }
  function update() {
    let next: string;
    try {
      next = status();
    } catch {
      next = 'manual';
    }
    if (next === 'gone') {
      gone();
      return false;
    }
    if (next !== state) {
      state = next;
      if (state !== 'ready') generation++;
      reply({ state });
    }
    return next === 'ready';
  }
  const timer = setInterval(update, 250);
  timer.unref();
  input.unref();
  output.unref();
  input.on('error', close).on('end', close);
  output.on('error', close);
  app.once('will-quit', close);
  try {
    trackDialogs();
  } catch {
    close();
    return;
  }
  const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  async function execute(command: Command, turn: number) {
    const { id, step = { action: 'window' }, expires } = command;
    function current() {
      if (closed || manual || turn !== generation || Date.now() >= expires || !update() || !bound) throw Error();
      return bound;
    }
    const win = current();
    const wc = win.webContents;
    const inspectPage = async (phase: PageRequest['phase']): Promise<Outcome> => {
      current();
      const request: PageRequest = {
        phase,
        step,
        word,
        href: wc.getURL(),
        expires: Math.min(expires, Date.now() + 650),
      };
      const code = '(' + inspect + ')(' + JSON.stringify(request) + ')';
      const value = await wc.executeJavaScriptInIsolatedWorld(32109, [{ code }]);
      current();
      return value;
    };
    if (command.op === 'capture') {
      const [width, height] = win.getContentSize();
      const scale = screen.getDisplayMatching(win.getBounds()).scaleFactor;
      if (!width || !height || width * height * scale * scale > 8000000) throw Error();
      // Only retry a blank frame. A private or changed page must fail immediately.
      for (let attempt = 0; attempt < 3; attempt++) {
        if (attempt) await wait(90);
        const status = await inspectPage('capture');
        if (status === 'blank') continue;
        if (status !== 'ok') throw Error();
        current();
        const image = await wc.capturePage();
        current();
        if (image.isEmpty()) continue;
        const size = image.getSize();
        if (size.width * size.height > 8000000 || (await inspectPage('capture')) !== 'ok') throw Error();
        current();
        const png = image.toPNG();
        if (png.length > 8 * 1024 * 1024) throw Error();
        reply({ id, png: png.toString('base64') });
        return;
      }
      throw Error();
    }
    if (command.op !== 'check') throw Error();
    let outcome = await inspectPage(command.verifyOnly ? 'verify' : 'act');
    if (outcome === 'sent' || outcome === 'blank' || outcome === 'missing') {
      // Never replay the action while waiting for asynchronous UI updates.
      for (let retry = 0; retry < 12; retry++) {
        await wait(110);
        outcome = await inspectPage('verify');
        if (!['unchanged', 'blank', 'missing', 'unknown'].includes(outcome)) break;
      }
    }
    current();
    reply({ id, outcome });
  }

  // A change of owner is a barrier, not just a cancellation flag. Chromium
  // may already have queued the previous call. Do not acknowledge the handoff
  // until all of its work has drained. A hung renderer times out in the parent.
  const active = new Set<Promise<void>>();
  let transition = 0;
  async function transfer(command: Command, version: number) {
    manual = true;
    await Promise.allSettled([...active]);
    if (closed || version !== transition || Date.now() >= command.expires) return;
    manual = command.manual !== false;
    const ack = manual || update();
    if (!ack) manual = true;
    reply({ id: command.id, ack });
  }
  let buffer = '';
  input.setEncoding('utf8');
  input.on('data', (data: string) => {
    buffer += data;
    if (buffer.length > 16384) return close();
    const lines = buffer.split('\n');
    buffer = lines.pop()!;
    for (const line of lines) {
      try {
        const command = JSON.parse(line) as Command;
        generation++;
        if (command.op === 'cancel') continue;
        if (command.op === 'takeover') {
          void transfer(command, ++transition);
          continue;
        }
        if (active.size) {
          reply({ id: command.id, outcome: 'blocked' });
          continue;
        }
        const task = execute(command, generation).catch(() => reply({ id: command.id, outcome: 'blocked' }));
        active.add(task);
        void task.finally(() => active.delete(task));
      } catch {
        close();
      }
    }
  });
}

// esbuild bundles these closed functions with the main process. No paths
// into the installed app or its asar archive are passed to the project.
export async function writeBridge(home: string) {
  const file = join(home, 'window-probe.cjs');
  const page = '(()=>{const __name=fn=>fn;return (' + inspectWindow.toString() + ')})()';
  const script =
    'try { const __name=fn=>fn; (' +
    boot.toString() +
    ')(require,' +
    JSON.stringify(page) +
    ',' +
    JSON.stringify(DESKTOP_TEST_WORD) +
    '); } catch {}';
  await writeFile(file, script, { flag: 'wx', mode: 0o600 });
  return file;
}
