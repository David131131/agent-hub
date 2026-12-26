import { lstatSync, watch, type FSWatcher } from 'node:fs';
import { basename } from 'node:path';
import { assertProject } from '../../../src/core/projectIdentity.js';
import { skippedDirs } from '../../../src/core/verification.js';

// A change notice is a hint only. Don't open any child path, copy names into
// the round, enumerate the tree, or let an unavailable watcher stop a worker.
export function watchCheckout(cwd: string, key: string, changed: () => void) {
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
      return close();
    }
    if (!current.isDirectory() || current.dev !== initial.dev || current.ino !== initial.ino ||
        current.birthtimeNs !== initial.birthtimeNs) return close();
    if (event || current.mtimeNs !== modified) {
      modified = current.mtimeNs;
      changed();
    }
  }
  function unavailable() {
    if (closed || fallback) return;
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
      if (closed || fallback || pending || !name || name === root) return;
      const parts = name.split(/[\\/]/);
      if (parts.some(part => !part || part.startsWith('.') || skippedDirs.has(part))) return;
      pending = setTimeout(() => check(true), 400).unref();
    });
    watcher.on('error', unavailable);
  } catch {
    unavailable();
  }
  return close;
}
