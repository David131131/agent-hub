import { randomBytes } from 'node:crypto';
import { basename, join } from 'node:path';
import { homedir } from 'node:os';
import { uuid } from '../workSessions/native/codex.js';
import { agyImagePacket } from './agy.js';

export type Artist = 'gemini' | 'codex';

type Event = Record<string, unknown>;
function object(raw: unknown): raw is Event {
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw);
}

// Only process-bound, top-level protocol envelopes may identify an output
// directory. Assistant text, tool logs, arbitrary paths and stderr never do.
export class Receipts {
  readonly nonce = 'hub' + randomBytes(16).toString('hex');
  readonly root: string;
  session?: string;
  codexFile?: string;
  invalid = false;
  denied = false;
  private buffer = '';
  private started = false;
  private finished = false;
  private item?: string;
  private folders: readonly string[] = [];

  expectFolder(cwd: string, resolved: string) {
    this.folders = [cwd, resolved];
  }

  constructor(readonly artist: Artist) {
    this.root = artist === 'gemini'
      ? join(homedir(), '.gemini', 'antigravity-cli', 'brain')
      : join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'generated_images');
  }

  private bind(value: unknown) {
    if (!uuid(value) || (this.session && this.session !== value)) this.invalid = true;
    else this.session = value;
  }

  private gemini(frame: Event) {
    const event = agyImagePacket(frame);
    if (!event) return;
    if (frame.event === 'init') {
      if (this.session || this.finished || !uuid(event.conversation_id) ||
          (event.cwd !== undefined && (typeof event.cwd !== 'string' || !this.folders.includes(event.cwd))))
        this.invalid = true;
      this.started = true;
    } else if (frame.event === 'result') {
      if (!this.started || !this.session || !uuid(event.conversation_id) ||
          (frame.conversation_id !== undefined && frame.conversation_id !== event.conversation_id))
        this.invalid = true;
      this.finished = true;
    }
    const init = event.type === 'init' || (event.type === 'system' && event.subtype === 'init');
    const terminal = event.type === 'result' || event.type === 'error' || event.type === 'usage' ||
      (event.type === undefined && ('response' in event || 'status' in event || 'error' in event));
    if (!init && !terminal) return;
    if (event.conversation_id !== undefined) this.bind(event.conversation_id);
    if (event.session_id !== undefined) this.bind(event.session_id);
    const denied = event.denied_actions;
    if (denied != null && (!Array.isArray(denied) || denied.length)) this.denied = true;
  }

  private codex(event: Event) {
    if (event.type === 'thread.started') {
      if (this.session || this.started || this.finished) this.invalid = true;
      this.bind(event.thread_id);
      return;
    }
    if (event.thread_id !== undefined && event.thread_id !== this.session) this.invalid = true;
    if (event.type === 'turn.started') {
      if (this.started || this.finished || !this.session) this.invalid = true;
      this.started = true;
    }
    if (event.type === 'turn.failed' || event.type === 'turn.completed') this.finished = true;
    if (event.type !== 'item.completed' && event.type !== 'item.started') return;
    const item = event.item;
    if (!object(item) || (item.type !== 'image_generation' && item.type !== 'image_generation_call')) return;
    if (!this.started || !this.session || this.finished ||
        (item.thread_id !== undefined && item.thread_id !== this.session) ||
        typeof item.id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(item.id) ||
        (this.item && this.item !== item.id)) {
      this.invalid = true;
      return;
    }
    this.item = item.id;
    if (event.type !== 'item.completed') return;
    if ((item.status !== undefined && item.status !== 'completed') || item.error) {
      this.invalid = true;
      return;
    }
    const receipt = item.saved_path;
    const file = typeof receipt === 'string' ? basename(receipt) : item.id + '.png';
    if (!/^ig_[a-zA-Z0-9_-]{1,128}\.(png|jpe?g|webp)$/.test(file) ||
        (receipt !== undefined && receipt !== join(this.root, this.session, file)) ||
        (item.id.startsWith('ig_') && !file.startsWith(item.id + '.')) ||
        (this.codexFile && this.codexFile !== file)) {
      this.invalid = true;
      return;
    }
    this.codexFile = file;
  }

  private line(value: string) {
    if (this.invalid || !value.trim()) return;
    try {
      const event: unknown = JSON.parse(value);
      if (!object(event)) return;
      if (this.artist === 'gemini') this.gemini(event);
      else this.codex(event);
    } catch {
      // Never parse a JSON substring, including one printed by a tool.
      if (value.trimStart().startsWith('{')) this.invalid = true;
    }
  }

  push(chunk: string) {
    if (this.invalid) return;
    const parts = chunk.split('\n');
    for (let i = 0; i < parts.length; i++) {
      this.buffer += parts[i];
      if (this.buffer.length > 2_000_000) {
        this.invalid = true;
        this.buffer = '';
        return;
      }
      if (i !== parts.length - 1) this.flush();
    }
  }

  flush() {
    this.line(this.buffer);
    this.buffer = '';
  }
}
