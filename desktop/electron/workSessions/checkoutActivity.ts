import { lstatSync, watch, type FSWatcher } from 'node:fs';
import { basename } from 'node:path';
import { assertProject } from '../../../src/core/projectIdentity.js';
import { skippedDirs } from '../../../src/core/verification.js';

// A change notice is a hint only. Never open a child path, copy names into
// a round, enumerate the tree, or let an unavailable watcher stop a worker.
export function watchCheckout(cwd: string, key: string, changed: (names: string[]) => void,
  observation?: { watch(available: boolean): void; reset(): void }) {
  const batch = new Set<string>();
  let closed = false;
  let watcher: FSWatcher | undefined;
  let fallback: NodeJS.Timeout | undefined;
  let pending: NodeJS.Timeout | undefined;
  function close() {
    if (closed) return;
    closed = true;
    clearInterval(fallback);
    clearTimeout(pending);
    watcher?.close();
  }

  const root = basename(cwd);
  const stat = () => lstatSync(cwd, { bigint: true });
  let initial: ReturnType<typeof stat>;
  try {
    initial = stat();
    if (!initial.isDirectory()) return close;
    assertProject(cwd, key);
  } catch {
    return close;
  }
  let modified = initial.mtimeNs;
  function check(event: boolean) {
    pending = undefined;
    if (closed) return;
    let current: typeof initial;
    try {
      current = stat();
    } catch {
      observation?.watch(false);
      return close();
    }
    if (!current.isDirectory() || current.dev !== initial.dev || current.ino !== initial.ino ||
        current.birthtimeNs !== initial.birthtimeNs) {
      observation?.watch(false);
      return close();
    }
    if (event || current.mtimeNs !== modified) {
      modified = current.mtimeNs;
      const names = [...batch];
      batch.clear();
      changed(names);
    }
  }
  function unavailable() {
    if (closed || fallback) return;
    observation?.watch(false);
    watcher?.close();
    watcher = undefined;
    // Restricted macOS hosts can reject fs.watch asynchronously. One root
    // stat can detect entry changes, but not edits inside existing files.
    fallback = setInterval(() => check(false), 2500).unref();
  }
  try {
    // Only enable recursion where the OS supplies directory events natively.
    // Linux's recursive fs.watch would enumerate the entire checkout.
    const recursive = process.platform === 'darwin' || process.platform === 'win32';
    watcher = watch(cwd, { persistent: false, recursive }, (_event, name) => {
      if (closed || fallback) return;
      // Invalidate a repeat hint immediately, before the display debounce.
      observation?.reset();
      if (!name || name === root || name.length > 512) return;
      const parts = name.split(/[\\/]/);
      if (parts.some(part => !part || part.startsWith('.') || skippedDirs.has(part))) return;
      if (batch.size < 32) batch.add(parts.join('/'));
      if (!pending) pending = setTimeout(() => check(true), 400).unref();
    });
    watcher.on('error', unavailable);
    observation?.watch(recursive);
  } catch {
    unavailable();
  }
  return close;
}
