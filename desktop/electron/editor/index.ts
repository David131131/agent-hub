import { randomUUID } from 'node:crypto';
import {
  closeSync,
  fchmodSync,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  openSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import type { EditorFile, EditorWrite } from '../../src/shared/editor.js';
import { bytesFor, encode, snapshot } from './content.js';
import { fail, identity, stamp, target, writable, type Target } from './paths.js';

export { editorFailure } from './paths.js';
export { listEditorFiles } from './listing.js';

export async function readEditorFile(root: string, path: string): Promise<EditorFile> {
  return snapshot(root, target(root, path));
}

const saving = new Set<string>();

function prepare(root: string, file: Target, revision: string | null) {
  if (!writable(file.parent.full, file.parent.stats)) fail('permissions');
  if (revision === null) {
    if (file.stats) fail('exists');
    return;
  }
  if (!file.stats) fail('missing');
  const previous = snapshot(root, file);
  if (previous.revision !== revision) fail('conflict');
  if (previous.readOnly) fail(previous.readOnly);
  return previous;
}

function recheck(root: string, file: Target) {
  const current = target(root, file.path);
  if (current.parent.key !== file.parent.key) fail('stale');
  if (file.stats) {
    if (!current.stats || stamp(current.stats) !== stamp(file.stats)) fail('conflict');
  } else if (current.stats) fail('exists');
  if (!writable(current.parent.full, current.parent.stats)) fail('permissions');
  return current;
}

// No await between the last identity checks and publication. Existing documents use
// same-directory replacement. A new name must be claimed without replacing anything.
function publish(root: string, file: Target, revision: string | null, bytes: Buffer, starter: boolean) {
  recheck(root, file);
  const tmp = join(file.parent.full, '.agent-hub-' + randomUUID() + '.tmp');
  let owned: string | undefined;
  try {
    // Only the bundled example in its new private directory should use Git's
    // ordinary checkout permissions. The OS still applies the caller's umask.
    const mode = starter && revision === null ? 0o666 : 0o600;
    const fd = openSync(tmp, 'wx', mode);
    let expectedMode: bigint;
    try {
      const created = fstatSync(fd, { bigint: true });
      owned = identity(created);
      expectedMode = file.stats?.mode ?? created.mode;
      writeFileSync(fd, bytes);
      if (file.stats && process.platform !== 'win32') fchmodSync(fd, Number(file.stats.mode & 0o777n));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }

    // A flush may race with other local writers. Check actual contents as
    // well as the name, descriptor identity and final permissions before publishing.
    const staged = lstatSync(tmp, { bigint: true, throwIfNoEntry: false });
    if (
      !staged ||
      !staged.isFile() ||
      identity(staged) !== owned ||
      staged.nlink !== 1n ||
      staged.size !== BigInt(bytes.length) ||
      (process.platform !== 'win32' && staged.mode !== expectedMode) ||
      !bytesFor({ full: tmp, stats: staged }).equals(bytes)
    )
      fail('conflict');
    prepare(root, recheck(root, file), revision);
    if (stamp(lstatSync(tmp, { bigint: true })) !== stamp(staged)) fail('conflict');
    if (revision === null) {
      linkSync(tmp, file.full);
      unlinkSync(tmp);
    } else renameSync(tmp, file.full);
    owned = undefined;

    const saved = target(root, file.path);
    if (saved.parent.key !== file.parent.key || !saved.stats || identity(saved.stats) !== identity(staged))
      fail('conflict');
    return snapshot(root, saved, bytes);
  } finally {
    const remaining = owned && lstatSync(tmp, { bigint: true, throwIfNoEntry: false });
    if (remaining && identity(remaining) === owned) unlinkSync(tmp);
  }
}

export async function saveEditorFile(
  root: string,
  input: EditorWrite,
  revalidate: () => Promise<void>,
  template?: 'starter',
): Promise<EditorFile> {
  const { path, revision, text } = input;
  const file = target(root, path);
  const key = file.full.normalize('NFC').toLowerCase();
  if (saving.has(key)) fail('busy');
  saving.add(key);
  try {
    const bytes = encode(text, prepare(root, file, revision));
    try {
      await revalidate();
    } catch {
      fail('stale');
    }
    return publish(root, file, revision, bytes, template === 'starter');
  } finally {
    saving.delete(key);
  }
}
