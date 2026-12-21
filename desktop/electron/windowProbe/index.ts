import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { Readable, Writable } from 'node:stream';
import type { DesktopProbe, DesktopResult } from '../desktopChecks/contract.js';
import type { DesktopCase } from '../../src/shared/desktopChecks.js';
import type { RuntimeStatus } from '../../src/shared/runtime.js';
import { result, validStep } from './results.js';

type Reply = {
  pid: number;
  window: number;
  state?: string;
  id?: string;
  outcome?: unknown;
  png?: string;
  ack?: boolean;
};
type Pending = { id: string; finish: (reply?: Reply) => void };
const unavailable = () => Error('无法确认本次试运行窗口，请手动检查或重新启动。');
const maxBytes = 8 * 1024 * 1024;

function screenshot(value: unknown) {
  const skip = () => Error('当前窗口无法安全截图，已跳过。');
  if (typeof value !== 'string' || value.length > Math.ceil(maxBytes / 3) * 4) throw skip();
  const bytes = Buffer.from(value, 'base64');
  if (
    bytes.length < 45 ||
    bytes.length > maxBytes ||
    bytes.subarray(0, 16).toString('hex') !== '89504e470d0a1a0a0000000d49484452' ||
    bytes.subarray(-12).toString('hex') !== '0000000049454e44ae426082'
  )
    throw skip();
  const pixels = bytes.readUInt32BE(16) * bytes.readUInt32BE(20);
  if (!pixels || pixels > 8000000) throw skip();
  return new Uint8Array(bytes);
}

// Each instance owns just one pair of anonymous pipes from one spawn.
// No global window lookup. A lost channel must not kill the underlying app.
export class WindowProbe implements DesktopProbe {
  private readonly lifetime = new AbortController();
  readonly signal = this.lifetime.signal;
  private readonly commands: Writable;
  private readonly replies: Readable;
  private windowId = 0;
  private pending?: Pending;
  private manual = false;
  private transition = 0;
  private buffer = '';
  private deadline?: NodeJS.Timeout;

  constructor(
    private child: ChildProcess,
    private status: RuntimeStatus,
    private guard: () => void,
    signal: AbortSignal,
    private muteLogs: (manual: boolean) => void,
  ) {
    const commands = child.stdio[3],
      replies = child.stdio[4];
    if (!(commands instanceof Writable) || !(replies instanceof Readable)) throw unavailable();
    this.commands = commands;
    this.replies = replies;
    this.status.window = 'waiting';
    commands.on('error', this.close).once('close', this.close);
    replies.on('error', this.close).once('close', this.close).once('end', this.close);
    replies.setEncoding('utf8');
    replies.on('data', (chunk: string) => this.receive(chunk));
    this.waitForWindow();
    signal.addEventListener('abort', this.close, { once: true });
    if (signal.aborted) this.close();
  }

  private waitForWindow() {
    clearTimeout(this.deadline);
    this.deadline = setTimeout(() => {
      if (this.status.window === 'waiting') this.status.window = 'manual';
    }, 10000);
    this.deadline.unref();
  }
  private close = () => {
    if (this.signal.aborted) return;
    clearTimeout(this.deadline);
    this.status.window = 'manual';
    this.lifetime.abort();
    this.pending?.finish();
    this.buffer = '';
    this.commands.destroy();
    this.replies.destroy();
  };
  private receive(chunk: string) {
    if (this.signal.aborted) return;
    this.buffer += chunk;
    if (this.buffer.length > Math.ceil(maxBytes / 3) * 4 + 16384) return this.close();
    const lines = this.buffer.split('\n');
    this.buffer = lines.pop()!;
    for (const line of lines) {
      let msg: Reply;
      try {
        msg = JSON.parse(line);
      } catch {
        return this.close();
      }
      if (
        !msg ||
        msg.pid !== this.child.pid ||
        !Number.isSafeInteger(msg.window) ||
        msg.window < 0 ||
        (this.windowId && this.windowId !== msg.window)
      )
        return this.close();
      if (msg.state !== undefined) {
        if (msg.state === 'ready' && msg.window > 0) {
          clearTimeout(this.deadline);
          this.windowId = msg.window;
          this.status.window = 'ready';
        } else if (msg.state === 'waiting' || msg.state === 'manual') {
          if (msg.state === 'waiting' && this.status.window !== 'waiting') this.waitForWindow();
          this.status.window = msg.state;
        } else return this.close();
      } else if (this.pending && msg.id === this.pending.id) {
        this.pending.finish(msg);
      }
    }
  }
  private send(data: object) {
    // AbortSignal listeners must never throw, including the gap between
    // destroy() and the pipe's asynchronous close event.
    try {
      if (this.signal.aborted || this.commands.destroyed) return this.close();
      this.commands.write(JSON.stringify(data) + '\n');
    } catch {
      this.close();
    }
  }
  private cancel() {
    if (!this.pending) return;
    this.pending.finish();
    if (!this.signal.aborted) this.send({ op: 'cancel' });
  }
  private request(data: object, signal: AbortSignal): Promise<Reply> {
    signal.throwIfAborted();
    this.guard();
    if (this.pending || this.signal.aborted) throw unavailable();
    return new Promise<Reply>((resolve, reject) => {
      const id = randomUUID();
      const timeout = setTimeout(this.close, 4500);
      const cancel = () => this.cancel();
      const finish = (reply?: Reply) => {
        if (this.pending?.id !== id) return;
        clearTimeout(timeout);
        signal.removeEventListener('abort', cancel);
        this.pending = undefined;
        if (!reply) return reject(signal.reason ?? unavailable());
        try {
          this.guard();
          resolve(reply);
        } catch {
          reject(unavailable());
        }
      };
      this.pending = { id, finish };
      signal.addEventListener('abort', cancel, { once: true });
      this.send({ ...data, id, expires: Date.now() + 4000 });
    });
  }
  async takeover(manual: boolean) {
    const turn = ++this.transition;
    this.manual = true;
    this.muteLogs(true);
    this.cancel();
    const response = await this.request({ op: 'takeover', manual }, this.signal);
    if (turn !== this.transition || response.ack !== true || this.signal.aborted) throw unavailable();
    this.manual = manual;
    this.muteLogs(manual);
  }
  private ensure(signal: AbortSignal) {
    signal.throwIfAborted();
    this.guard();
    if (this.manual || this.signal.aborted || this.status.window !== 'ready' || !this.windowId) throw unavailable();
  }
  async check(step: DesktopCase, verifyOnly: boolean, signal: AbortSignal): Promise<DesktopResult> {
    this.ensure(signal);
    if (!validStep(step) || typeof verifyOnly !== 'boolean') throw Error('桌面检查步骤无效。');
    const safe = { action: step.action, target: step.target, expected: step.expected };
    const data = await this.request({ op: 'check', step: safe, verifyOnly }, signal);
    this.ensure(signal);
    const checked = result(safe, data.outcome, verifyOnly);
    if (checked.state === 'manual') this.muteLogs(true);
    return checked;
  }
  async capture(signal: AbortSignal) {
    this.ensure(signal);
    const data = await this.request({ op: 'capture' }, signal);
    this.ensure(signal);
    return screenshot(data.png);
  }
}
