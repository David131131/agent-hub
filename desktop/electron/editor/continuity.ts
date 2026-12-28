import { z } from 'zod';
import type { EditorIndex } from './background.js';
import { manageNames, nameCache } from './cache.js';
import { PrivateStore } from './privateStore.js';
import {
  workspaceDefaults,
  type PerformanceCommand,
  type WorkspacePreferences,
  type RecoveryCommand,
  type RecoveryResult,
  type RecoveryDraft,
  type RecoverySummary,
} from '../../src/shared/scale.js';
import { target, writable } from './paths.js';
import { ignored, localRules, inheritedRules } from './rules.js';
import { encode } from './content.js';
import { sensitive } from '../../../src/core/hubTools/safety.js';
import { projectKey } from '../../../src/core/projectIdentity.js';
import { canonicalPath } from '../../../src/core/windowsPaths.js';
import { clearGitStatus } from '../development/repository.js';

const preferences = z.object({ mode: z.enum(['auto', 'economy', 'performance']), recovery: z.boolean() }).strict();
export const performanceCommand = z.discriminatedUnion('type', [
  z.object({ type: z.literal('settings') }).strict(),
  z.object({ type: z.literal('storage') }).strict(),
  z.object({ type: z.literal('clearIndex') }).strict(),
  z.object({ type: z.literal('update'), value: preferences }).strict(),
]);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const source = z
  .object({
    dir: z
      .string()
      .min(1)
      .max(4096)
      .refine((p) => !p.includes('\0')),
    projectKey: hash,
  })
  .strict();
const id = z.string().uuid();
const file = z
  .object({ id, path: z.string().min(1).max(1024), revision: hash.nullable(), text: z.string().max(1024 * 1024) })
  .strict();
const record = file.extend({ key: hash, at: z.number().int().nonnegative().safe() }).strict();
export const recoveryCommand = z.discriminatedUnion('type', [
  z.object({ type: z.literal('list'), source }).strict(),
  z.object({ type: z.literal('read'), source, id }).strict(),
  z.object({ type: z.literal('forget'), source, id }).strict(),
  file.extend({ type: z.literal('put'), source }).strict(),
]);
const MAX_DRAFT = 512 * 1024;
const MAX_RECORD = MAX_DRAFT * 2 + 8192;
const MAX_STORE = 12 * 1024 * 1024;
const expires = 7 * 24 * 3600_000;
const prefFile = 'preferences.json';

// Opt-in plain text only. No account or command data, automatic restore,
// execution, or writes to a project. All user data lives outside the index.
export class EditorContinuity {
  private store: PrivateStore;
  private current: WorkspacePreferences = { ...workspaceDefaults };
  private live = new Set<string>();
  private cache: string;
  constructor(
    home: string,
    private index: EditorIndex,
    private root: (dir: string) => string,
  ) {
    this.store = new PrivateStore(home);
    this.cache = nameCache(home, '').dir;
    try {
      const saved = preferences.safeParse(this.store.read(prefFile, 256));
      if (saved.success) this.current = saved.data;
    } catch {
      /* A corrupt or non-private store never enables recovery. */
    }
    this.index.changeMode(this.current.mode);
  }
  get settings() {
    return { ...this.current };
  }
  private files() {
    const rows = [];
    for (const item of this.store.items()) {
      const part = item.name.endsWith('.partial');
      if (!this.live.has(item.name) && Date.now() - item.at > (part ? 600_000 : expires)) {
        try {
          this.store.remove(item.name);
          continue;
        } catch {
          /* Keep accounting for retained items. */
        }
      }
      if (!part) rows.push(item);
    }
    return rows;
  }
  trim() {
    manageNames(this.cache, 'trim');
    try {
      this.files();
    } catch {
      /* Startup never depends on a writable recovery folder. */
    }
  }
  async handle(command: PerformanceCommand) {
    if (command.type === 'update') {
      const next = preferences.parse(command.value);
      this.store.write(prefFile, Buffer.from(JSON.stringify(next)));
      this.current = next;
      this.index.changeMode(next.mode);
    }
    if (command.type === 'settings' || command.type === 'update') return this.settings;
    const names =
      command.type === 'clearIndex'
        ? await this.index.clearCache(() => {
            clearGitStatus();
            return manageNames(this.cache, 'clear');
          })
        : manageNames(this.cache, 'inspect');
    const rows = this.files();
    return {
      ...this.current,
      storage: {
        ...names,
        volatileBytes: this.index.bytes,
        drafts: rows.length,
        recoveryBytes: rows.reduce((sum, item) => sum + item.size, 0),
      },
    };
  }
  // Renderer crash: keep the previous drafts. Explicit discard: remove only
  // copies still owned by this renderer, never other projects' orphaned drafts.
  detach(discard = false) {
    if (discard)
      for (const name of this.live) {
        try {
          this.store.remove(name);
        } catch {
          /* safe fallback: preserve an inaccessible draft */
        }
      }
    this.live.clear();
  }
  private read(name: string, key: string) {
    const row = record.safeParse(this.store.read(name, MAX_RECORD));
    if (
      !row.success ||
      row.data.key !== key ||
      key + '.' + row.data.id + '.edit' !== name ||
      (!this.live.has(name) && Date.now() - row.data.at > expires)
    )
      return;
    const { key: _key, ...draft } = row.data;
    return draft;
  }
  private allowed(root: string, draft: RecoveryDraft) {
    const file = target(root, draft.path);
    const folder = draft.path.split('/').slice(0, -1).join('/');
    if (ignored(localRules(inheritedRules(root, folder), file.parent, folder), draft.path, false)) return false;
    if (file.stats && !writable(file.full, file.stats)) return false;
    if (!file.stats && !writable(file.parent.full, file.parent.stats)) return false;
    return (
      !sensitive(draft.text) &&
      !/-----\s*(?:BEGIN|END) [^-]*PRIVATE KEY/i.test(draft.text) &&
      encode(draft.text).length <= MAX_DRAFT
    );
  }
  recovery(command: RecoveryCommand): RecoveryResult {
    const { dir, projectKey: key } = command.source;
    let root: string;
    try {
      root = this.root(dir);
      if (projectKey(dir) !== key || canonicalPath(dir) !== root) return { ok: false, reason: 'stale' };
    } catch {
      return { ok: false, reason: 'stale' };
    }
    try {
      if (command.type === 'list') {
        const items: RecoverySummary[] = [];
        for (const row of this.files()) {
          if (!row.name.startsWith(key + '.') || this.live.has(row.name)) continue;
          try {
            const draft = this.read(row.name, key);
            if (draft && this.allowed(root, draft)) items.push({ id: draft.id, path: draft.path, at: draft.at });
          } catch {
            /* Skip a single malformed entry. */
          }
        }
        return { ok: true, items: items.sort((a, b) => b.at - a.at) };
      }
      const name = key + '.' + command.id + '.edit';
      if (command.type === 'forget') {
        this.store.remove(name);
        this.live.delete(name);
        return { ok: true };
      }
      if (command.type === 'read') {
        const draft = this.read(name, key);
        if (!draft || this.live.has(name)) return { ok: false, reason: 'stale' };
        try {
          if (!this.allowed(root, draft)) return { ok: false, reason: 'restricted' };
        } catch {
          return { ok: false, reason: 'restricted' };
        }
        return { ok: true, draft };
      }
      if (command.type !== 'put' || !this.current.recovery) return { ok: false, reason: 'disabled' };
      const draft = {
        id: command.id,
        path: command.path,
        revision: command.revision,
        text: command.text,
        at: Date.now(),
      };
      if (Buffer.byteLength(draft.text) > MAX_DRAFT) return { ok: false, reason: 'limit' };
      try {
        if (!this.allowed(root, draft)) return { ok: false, reason: 'restricted' };
      } catch {
        return { ok: false, reason: 'restricted' };
      }
      const rows = this.files().filter((row) => row.name !== name);
      const previous = this.read(name, key);
      if (previous && previous.path !== draft.path) return { ok: false, reason: 'stale' };
      const bytes = Buffer.from(JSON.stringify({ ...draft, key }));
      if (
        bytes.length > MAX_RECORD ||
        rows.length >= 40 ||
        rows.reduce((sum, row) => sum + row.size, bytes.length) > MAX_STORE
      )
        return { ok: false, reason: 'limit' };
      this.store.write(name, bytes);
      this.live.add(name);
      return { ok: true };
    } catch {
      return { ok: false, reason: 'io' };
    }
  }
}
