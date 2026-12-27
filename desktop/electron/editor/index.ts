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
import { encode, snapshot } from './content.js';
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
function publish(root: string, file: Target, revision: string | null, bytes: Buffer) {
  recheck(root, file);
  const tmp = join(file.parent.full, '.agent-hub-' + randomUUID() + '.tmp');
  let owned: string | undefined;
  try {
    const fd = openSync(tmp, 'wx', 0o600);
    let staged;
    try {
      owned = identity(fstatSync(fd, { bigint: true }));
      writeFileSync(fd, bytes);
      if (file.stats && process.platform !== 'win32') fchmodSync(fd, Number(file.stats.mode & 0o777n));
      fsyncSync(fd);
      staged = fstatSync(fd, { bigint: true });
    } finally {
      closeSync(fd);
    }

    prepare(root, recheck(root, file), revision);
    if (staged.nlink !== 1n || stamp(lstatSync(tmp, { bigint: true })) !== stamp(staged)) fail('conflict');
    if (revision === null) {
      linkSync(tmp, file.full);
      unlinkSync(tmp);
    } else renameSync(tmp, file.full);
    owned = undefined;

    const saved = target(root, file.path);
    if (saved.parent.key !== file.parent.key || !saved.stats || identity(saved.stats) !== identity(staged))
      fail('conflict');
    const result = snapshot(root, saved);
    if (!encode(result.text, result).equals(bytes)) fail('conflict');
    return result;
  } finally {
    if (owned && identity(lstatSync(tmp, { bigint: true })) === owned) unlinkSync(tmp);
  }
}

export async function saveEditorFile(
  root: string,
  input: EditorWrite,
  revalidate: () => Promise<void>,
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
    return publish(root, file, revision, bytes);
  } finally {
    saving.delete(key);
  }
}
