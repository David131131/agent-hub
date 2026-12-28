import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { projectKey } from '../../../src/core/projectIdentity.js';
import type { ContentResults, EditorResult } from '../../src/shared/editor.js';
import type { PerformanceMode } from '../../src/shared/scale.js';
import { nameCache } from './cache.js';
import type { IndexReply, IndexRequest, IndexStart, Lookup } from './protocol.js';

const stale = { ok: false, error: 'stale' } as const;
const io = { ok: false, error: 'io' } as const;
type Job = {
  ticket?: string;
  group?: 'search' | 'file';
  progress?: (data: ContentResults) => void;
  finish: (result: EditorResult) => void;
  alarm: NodeJS.Timeout;
};
const idle = { economy: 20_000, auto: 120_000, performance: 300_000 };
export function launchIndex(data: IndexStart) {
  // Worker entries must be real files on Windows, outside app.asar.
  const dist = import.meta.dirname.replace(/([\\/])app\.asar([\\/]dist-electron)$/, '$1app.asar.unpacked$2');
  return new Worker(join(dist, 'workspace-index.cjs'), {
    workerData: data,
    env: {},
    execArgv: [],
    resourceLimits: { maxOldGenerationSizeMb: 320, stackSizeMb: 4 },
    name: 'workspace-index',
  });
}
class Slot {
  jobs = new Map<number, Job>();
  bytes = 0;
  timer?: NodeJS.Timeout;
  closed = false;
  constructor(
    readonly worker: Worker,
    readonly start: IndexStart,
    readonly retire: (stopped: Promise<unknown>) => void,
  ) {
    worker.on('message', (message: IndexReply) => {
      const job = this.jobs.get(message.id);
      if (!job || this.closed) return;
      if ('progress' in message) job.progress?.(message.progress);
      else {
        this.bytes = message.bytes;
        this.end(message.id, message.result);
      }
    });
    worker.once('error', () => this.stop(io));
    worker.once('exit', () => this.stop(io));
    worker.unref();
  }
  post(message: IndexRequest) {
    if (this.closed) return;
    try {
      this.worker.postMessage(message);
    } catch {
      this.stop(io);
    }
  }
  end(id: number, result: EditorResult, cancel = false) {
    const job = this.jobs.get(id);
    if (!job) return;
    this.jobs.delete(id);
    clearTimeout(job.alarm);
    if (cancel) this.post({ id, type: 'cancel' });
    job.finish(result);
    if (!this.closed && !this.jobs.size) {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.stop(stale), idle[this.start.mode]);
      this.timer.unref();
    }
  }
  stop(result: EditorResult) {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.timer);
    for (const id of this.jobs.keys()) this.end(id, result);
    this.retire(this.worker.terminate().catch(() => {}));
  }
}

export class EditorIndex {
  private active = new Map<string, Slot>();
  private serial = 0;
  private ending = new Set<Promise<unknown>>();
  private clearing = false;
  private pending = new Map<string, { ticket: string }>();
  constructor(
    private home: string,
    private mode: PerformanceMode = 'auto',
    private launch = launchIndex,
  ) {}
  get bytes() {
    return Array.from(this.active.values()).reduce((total, s) => total + s.bytes, 0);
  }
  get size() {
    return this.active.size;
  }
  changeMode(mode: PerformanceMode) {
    if (mode === this.mode) return;
    this.mode = mode;
    this.dispose();
  }
  dispose() {
    this.pending.clear();
    for (const slot of this.active.values()) slot.stop(stale);
  }
  async clearCache<T>(remove: () => T) {
    if (this.clearing) throw Error('Index cleanup in progress');
    this.clearing = true;
    try {
      this.dispose();
      await Promise.all([...this.ending]);
      return remove();
    } finally {
      this.clearing = false;
    }
  }
  // Register before the asynchronous Git checks of a pending candidate.
  // A delayed validation can finish after the user cancelled or typed again.
  prepare(command: Lookup) {
    const ticket = command.query.ticket;
    if (!ticket) return;
    const { projectKey, candidate } = command.source;
    const group = command.type === 'search' ? 'text' : command.query.search ? 'name' : ticket;
    const identity = JSON.stringify([projectKey, candidate?.runId, candidate?.head, group]);
    const prior = this.pending.get(identity);
    if (prior) this.cancel(prior.ticket);
    const guard = { ticket };
    this.pending.set(identity, guard);
    const current = () => !this.clearing && this.pending.get(identity) === guard;
    return {
      current,
      finish: () => {
        if (this.pending.get(identity) === guard) this.pending.delete(identity);
      },
    };
  }
  cancel(ticket: string) {
    for (const [key, item] of this.pending) if (item.ticket === ticket) this.pending.delete(key);
    for (const slot of this.active.values())
      for (const [id, job] of slot.jobs) {
        if (job.ticket === ticket) slot.end(id, stale, true);
      }
  }
  invalidate(root: string, path?: string) {
    for (const slot of this.active.values()) if (slot.start.root === root) slot.post({ type: 'changed', path });
  }
  async lookup(root: string, command: Lookup, progress?: (data: ContentResults) => void): Promise<EditorResult> {
    if (this.clearing) return { ok: false, error: 'busy' };
    const { candidate } = command.source;
    const key = projectKey(root);
    if (!candidate && key !== command.source.projectKey) return stale;
    const identity = [key, candidate?.runId, candidate?.head].join(':');
    let slot = this.active.get(identity);
    if (slot) {
      this.active.delete(identity);
      this.active.set(identity, slot);
    } else {
      const cap = this.mode === 'economy' ? 1 : 2;
      if (this.active.size >= cap) {
        const available = Array.from(this.active.values()).find((s) => !s.jobs.size);
        if (!available) return { ok: false, error: 'busy' };
        available.stop(stale);
      }
      const start: IndexStart = {
        root,
        key,
        mode: this.mode,
        cache: candidate ? undefined : nameCache(this.home, key),
      };
      const fresh: Slot = new Slot(this.launch(start), start, (ended) => {
        this.ending.add(ended);
        void ended.finally(() => this.ending.delete(ended));
        if (this.active.get(identity) === fresh) this.active.delete(identity);
      });
      this.active.set(identity, fresh);
      slot = fresh;
    }
    const group = command.type === 'search' ? 'search' : command.query.search ? 'file' : undefined;
    if (group) for (const [id, old] of slot.jobs) if (old.group === group) slot.end(id, stale, true);
    if (slot.jobs.size >= 64) return { ok: false, error: 'busy' };
    clearTimeout(slot.timer);
    const index = slot;
    return new Promise((finish) => {
      const id = ++this.serial;
      const alarm = setTimeout(() => index.stop(io), 90_000);
      alarm.unref();
      index.jobs.set(id, {
        finish,
        alarm,
        group,
        progress,
        ticket: command.query.ticket,
      });
      index.post({ id, type: command.type, command });
    });
  }
}
