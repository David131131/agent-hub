import type { Debugger, WebContents } from 'electron';
import type { CodeLocation } from '../../src/shared/editor.js';
import type { DebugCommand, DebugMessage, DebugState } from '../../src/shared/development.js';
import { clean, masked, sensitive } from '../../../src/core/hubTools/safety.js';
import { breakpointPosition, pageScript, position, type Script } from './source.js';

type Remote = { type: string; subtype?: string; value?: unknown; description?: string; objectId?: string };
type CDPLocation = { scriptId: string; url?: string; lineNumber: number; columnNumber?: number };
type Frame = { functionName: string; location: CDPLocation; scopeChain: { type: string; object: Remote }[] };
type Point = DebugState['breakpoints'][number];
type Pause = NonNullable<DebugState['paused']>;
const controls = {
  pause: 'Debugger.pause',
  resume: 'Debugger.resume',
  over: 'Debugger.stepOver',
  into: 'Debugger.stepInto',
  out: 'Debugger.stepOut',
} as const;
const privateName =
  /token|auth|cookies?|secret|password|passwd|credential|private|session|api.?key|bearer|密码|令牌|密钥/i;

function summary(value: string) {
  if (value.length > 8192) return '…';
  return (
    masked(value)
      .replace(/(?:https?:\/\/127\.0\.0\.1:\d+|hub-preview:\/\/[\w-]+)\/([^\s?#]*)[?#][^\s]*/gi, '$1')
      // A username or project directory may contain spaces. Treat the rest
      // of that diagnostic line as private. The editor link is resolved separately.
      .replace(/(?:file:\/\/|\/(?:Users|home|private|var|tmp|Volumes)\/|\b[a-z]:[\\/])[^\r\n]*/gi, '…')
      .replace(/[\r\n\t]+/g, ' ')
      .trim()
      .slice(0, 480)
  );
}
function simple(remote: Remote) {
  if (remote.subtype === 'null') return 'null';
  if (remote.type === 'string' && typeof remote.value === 'string') return 'string (' + remote.value.length + ')';
  if (remote.type === 'number' || remote.type === 'boolean') return String(remote.value ?? remote.type).slice(0, 48);
  return remote.subtype ?? remote.type;
}
// Never evaluate page code or invoke getters. Only bounded primitive metadata
// from the current top frame leaves this object. No object IDs are exposed.
export class PageDebugger {
  private readonly debug: Debugger;
  private readonly origin: URL;
  private readonly state: DebugState = { messages: [], breakpoints: [], exceptions: false };
  private scripts = new Map<string, Script>();
  private points = new Map<string, { point: Point; binding: string }>();
  private attached = false;
  private seq = 0;
  private disposed = false;
  private inFlight = false;
  private refreshing = false;
  private queued = false;
  private configuring = false;
  private mapBytes = 0;
  constructor(
    private wc: WebContents,
    url: string,
    private folder: string,
    readonly projectKey: string,
    private changed?:()=>void,
  ) {
    this.debug = wc.debugger;
    this.origin = new URL(url);
  }
  private wake?: ReturnType<typeof setTimeout>;
  private invalidate(immediate=false) {
    if(this.disposed || !this.changed)return;
    const emit=()=>{
      clearTimeout(this.wake);
      this.wake=undefined;
      try{ this.changed?.(); } catch { /* the owning window is closing */ }
    };
    if(immediate)emit();
    else this.wake??=setTimeout(emit,75);
  }
  get active() {
    return this.attached && !this.disposed && !this.wc.isDestroyed() && this.debug.isAttached();
  }
  private at(location?: CDPLocation): CodeLocation | undefined {
    if (!location) return;
    const script =
      this.scripts.get(location.scriptId) ?? (location.url && pageScript(this.origin, this.folder, location.url));
    if (script) return position(script, location.lineNumber, location.columnNumber);
  }
  private add(level: DebugMessage['level'], value: string, location?: CDPLocation) {
    const text = summary(value);
    if (!text) return;
    const at = this.at(location);
    const rows = this.state.messages,
      last = rows.at(-1);
    if (last?.text === text && last.level === level && last.at?.path === at?.path && last.at?.line === at?.line)
      last.count++;
    else rows.push({ level, text, at, count: 1 });
    if (rows.length > 80) rows.shift();
    this.invalidate();
  }
  private async locals(pause: Pause, top?: Frame) {
    const objectId = top?.scopeChain?.find((s) => s.type === 'local')?.object.objectId;
    if (!objectId || !pause.stack[0]?.at) return;
    const details = await this.debug.sendCommand('Runtime.getProperties', {
      objectId,
      ownProperties: true,
      generatePreview: false,
    });
    if (!this.active || this.state.paused !== pause) return;
    for (const prop of (details?.result ?? []).slice(0, 32)) {
      if (
        typeof prop.name !== 'string' ||
        prop.name.length > 72 ||
        !prop.value ||
        prop.get ||
        prop.set ||
        privateName.test(prop.name) ||
        sensitive(prop.name)
      )
        continue;
      pause.locals.push({ name: clean(prop.name), value: simple(prop.value) });
    }
    if(pause.locals.length)this.invalidate();
  }
  private onMessage = (event: unknown, method: string, data: any, sessionId?: string) => {
    if (this.disposed || sessionId) return;
    switch (method) {
      case 'Runtime.executionContextsCleared':
        this.scripts.clear();
        this.mapBytes = 0;
        this.state.paused = undefined;
        for (const { point } of this.points.values()) point.resolved = false;
        this.invalidate();
        break;
      case 'Debugger.scriptParsed': {
        if (this.scripts.size >= 512 || !data.url) return;
        const mapSize = data.sourceMapURL?.length || 0;
        const script = pageScript(
          this.origin,
          this.folder,
          data.url,
          this.mapBytes + mapSize <= 2 * 1024 * 1024 ? data.sourceMapURL : undefined,
        );
        if (!script) return;
        if (script.map) this.mapBytes += mapSize;
        this.scripts.set(data.scriptId, script);
        if (this.state.breakpoints.some((p) => p.path === script.path)) void this.sync().catch(() => {});
        break;
      }
      case 'Debugger.breakpointResolved': {
        const point = this.points.get(data.breakpointId)?.point;
        if (point){ point.resolved = true; this.invalidate(); }
        break;
      }
      case 'Runtime.exceptionThrown': {
        const info = data.exceptionDetails;
        this.add(
          'error',
          info.exception?.description?.split('\n', 1)[0] || info.text,
          info.stackTrace?.callFrames?.[0] ?? info,
        );
        break;
      }
      case 'Runtime.consoleAPICalled': {
        const level =
          data.type === 'error' || data.type === 'assert' ? 'error' : data.type === 'warning' ? 'warning' : 'log';
        const text = data.args
          .slice(0, 6)
          .map((v: Remote) => (typeof v.value === 'string' ? v.value.slice(0, 8193) : simple(v)))
          .join(' ');
        this.add(level, text, data.stackTrace?.callFrames?.[0]);
        break;
      }
      case 'Debugger.paused': {
        const frames: Frame[] = data.callFrames.slice(0, 16);
        const pause: Pause = {
          id: ++this.seq,
          reason: data.hitBreakpoints?.length ? 'breakpoint' : String(data.reason || 'other').slice(0, 40),
          stack: frames
            .map((frame) => ({ name: summary(frame.functionName || '—').slice(0, 72), at: this.at(frame.location) }))
            .filter((frame, index) => index === 0 || frame.at),
          locals: [],
        };
        this.state.paused = pause;
        this.invalidate(true);
        void this.locals(pause, frames[0]).catch(() => {});
        break;
      }
      case 'Debugger.resumed':
        this.state.paused = undefined;
        this.invalidate(true);
        break;
    }
  };
  private onDetach = () => {
    this.invalidate(true);
    clearTimeout(this.wake);
    this.disposed = true;
    this.debug.off('message', this.onMessage);
    this.debug.off('detach', this.onDetach);
    this.state.paused = undefined;
    this.scripts.clear();
    this.points.clear();
  };
  async start(exceptions: boolean) {
    if (this.debug.isAttached() || this.disposed) throw Error('debugger busy');
    this.debug.attach('1.3');
    this.attached = true;
    this.debug.on('message', this.onMessage);
    this.debug.on('detach', this.onDetach);
    try {
      await this.debug.sendCommand('Debugger.enable', { maxScriptsCacheSize: 8 * 1024 * 1024 });
      if (!this.active) throw Error('detached');
      await this.debug.sendCommand('Runtime.enable');
      await this.configure(exceptions);
    } catch (e) {
      this.close();
      throw e;
    }
  }
  close() {
    // Detaching Chromium releases paused execution even if the renderer is
    // suspended. The handler must not detach a later DevTools session.
    const owned = this.active;
    this.onDetach();
    if (owned)
      try {
        this.debug.detach();
      } catch {
        /* destroyed */
      }
  }
  private async configure(exceptions: boolean) {
    if (!this.active) throw Error('detached');
    await this.debug.sendCommand('Debugger.setPauseOnExceptions', { state: exceptions ? 'uncaught' : 'none' });
    this.state.exceptions = exceptions;
  }
  private async sync() {
    if (this.configuring || this.refreshing) {
      this.queued = true;
      return;
    }
    this.refreshing = true;
    try {
      do {
        this.queued = false;
        const scripts = new Map<string, Script>();
        for (const script of this.scripts.values()) scripts.set(script.path, script);
        for (const point of this.state.breakpoints) {
          if (!this.active || this.configuring) return;
          const script = scripts.get(point.path);
          if (!script) continue;
          // Vite replaces an ES module in place. Breakpoints belong to the
          // current generated URL and coordinate, not just the editor line.
          const at = breakpointPosition(script, point.line);
          const binding = JSON.stringify([script.url, at?.lineNumber, at?.columnNumber]);
          const old = [...this.points.entries()].find(([, entry]) => entry.point === point);
          if (old?.[1].binding === binding) continue;
          if (old) {
            point.resolved = false;
            this.points.delete(old[0]);
            await this.debug.sendCommand('Debugger.removeBreakpoint', { breakpointId: old[0] }).catch(() => {});
          }
          if (!at || !this.active || this.configuring || !this.state.breakpoints.includes(point)) continue;
          const result = await this.debug
            .sendCommand('Debugger.setBreakpointByUrl', { url: script.url, ...at })
            .catch(() => null);
          if (!this.active) return;
          if (result?.breakpointId) {
            if (!this.state.breakpoints.includes(point)) {
              await this.debug
                .sendCommand('Debugger.removeBreakpoint', { breakpointId: result.breakpointId })
                .catch(() => {});
              this.queued = true;
            } else {
              this.points.set(result.breakpointId, { point, binding });
              point.resolved = !!result.locations?.length;
              this.invalidate();
            }
          }
        }
      } while (this.queued);
    } finally {
      this.refreshing = false;
    }
  }
  async handle(command: DebugCommand): Promise<DebugState | null> {
    if (!this.active) return null;
    if (command.type === 'read') return this.state;
    if (command.type === 'detach') {
      this.close();
      return null;
    }
    if (this.inFlight) throw Error('busy');
    this.inFlight = true;
    try {
      if (command.type === 'breakpoints') {
        this.configuring = true;
        this.state.breakpoints = command.paths.map((p) => ({ ...p, resolved: false }));
        const ids = [...this.points.keys()];
        this.points.clear();
        await Promise.all(
          ids.map((breakpointId) => this.debug.sendCommand('Debugger.removeBreakpoint', { breakpointId })),
        );
        await this.configure(command.exceptions);
        this.configuring = false;
        await this.sync();
      }
      if (command.type === 'clear') this.state.messages = [];
      if (command.type === 'reload') {
        if (this.state.paused) throw Error('paused');
        this.wc.reloadIgnoringCache();
      }
      if (command.type === 'control') {
        const stopped = this.state.paused;
        if (command.action === 'pause' ? !!stopped : !stopped || stopped.id !== command.pauseId) throw Error('changed');
        await this.debug.sendCommand(controls[command.action]);
        if (stopped && this.state.paused === stopped) this.state.paused = undefined;
      }
      return this.active ? this.state : null;
    } finally {
      this.inFlight = this.configuring = false;
    }
  }
}
