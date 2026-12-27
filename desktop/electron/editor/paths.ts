import { accessSync, constants, lstatSync, type BigIntStats } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { safePart } from '../../../src/core/hubTools/safety.js';
import { canonicalPath } from '../../../src/core/windowsPaths.js';
import type { EditorFailure } from '../../src/shared/editor.js';

class FileError extends Error {
  constructor(readonly reason: EditorFailure) {
    super(reason);
  }
}

export function fail(reason: EditorFailure): never {
  throw new FileError(reason);
}

export function editorFailure(error: unknown): EditorFailure {
  if (error instanceof FileError) return error.reason;
  switch ((error as NodeJS.ErrnoException | undefined)?.code) {
    case 'ENOTDIR':
    case 'ENOENT':
      return 'missing';
    case 'EPERM':
    case 'EROFS':
    case 'EACCES':
      return 'permissions';
    case 'EEXIST':
      return 'exists';
    case 'EISDIR':
    case 'ENAMETOOLONG':
    case 'ELOOP':
      return 'restricted';
    case 'EBUSY':
      return 'busy';
    default:
      return 'io';
  }
}

const outputOrMetadata =
  /^(?:build|out|dist-electron|__pypackages__|site-packages|bower_components|jspm_packages|pods|deriveddata|cache|caches|tmp|temp|artifacts|gradle-cache|thumbs\.db|desktop\.ini|logs?)$|\.(?:asar(?:\.unpacked)?|app|framework|bundle|tsbuildinfo|log(?:\.\d+)?)$/i;
const credentials =
  /^private$|^(?:local\.settings\.json|(?:auth|accounts?|cookies?|sessions?|config\.local)\.(?:json|ya?ml|ini|txt|toml|xml))(?:[._-]|$)|(?:^|[._-])(?:passwords?|passwd|passphrases?|access[-_]?keys?|service[-_]?accounts?|client[-_]?secrets?|oauth[-_]?tokens?|id_(?:rsa|dsa|ecdsa|ed25519))(?:[._-]|$)|\.(?:p8|pkcs12|keychain(?:-db)?|mobileprovision)(?:[._-]|$)/i;

export function legalPart(name: string) {
  if (!safePart(name) || Buffer.byteLength(name) > 255 || Buffer.from(name).toString() !== name) return false;
  const normalized = name.normalize('NFKC');
  return !outputOrMetadata.test(normalized) && !credentials.test(normalized);
}

export const maxPath = 1024;
export const maxDepth = 40;
function parts(path: string) {
  if (typeof path !== 'string' || path.length > maxPath) fail('restricted');
  const components = path.split('/');
  if (components.length > maxDepth || !components.every(legalPart)) fail('restricted');
  return components;
}

export function identity(s: BigIntStats) {
  return [s.dev, s.ino, s.birthtimeNs].join(':');
}
export function stamp(s: BigIntStats) {
  return [identity(s), s.ctimeNs, s.mtimeNs, s.size, s.mode, s.nlink].join(':');
}

export function writable(path: string, s: BigIntStats) {
  if ((s.mode & 0o222n) === 0n || (s.isFile() && (s.mode & 0o7000n) !== 0n)) return false;
  try {
    accessSync(path, constants.W_OK | (s.isDirectory() ? constants.X_OK : 0));
    return true;
  } catch {
    return false;
  }
}

export function child(path: string, dev: bigint) {
  const s = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (!s) return;
  if (s.dev !== dev || !(s.isDirectory() || (s.isFile() && s.nlink === 1n)) || s.isSymbolicLink()) fail('restricted');
  // Also exclude DOS short-name aliases for hidden or otherwise excluded paths.
  if (process.platform === 'win32' && canonicalPath(path) !== path) fail('restricted');
  return s;
}

export function directory(root: string, folder: string) {
  if (typeof root !== 'string' || !isAbsolute(root) || root.includes('\0')) fail('restricted');
  const names = folder === '' ? [] : parts(folder);
  const resolved = resolve(root);
  let stats = lstatSync(resolved, { bigint: true });
  if (!stats.isDirectory() || stats.isSymbolicLink()) fail('restricted');
  let full = canonicalPath(resolved);
  let key = full + '\0' + identity(stats);
  for (const name of names) {
    full = join(full, name);
    stats = child(full, stats.dev) ?? fail('missing');
    if (!stats.isDirectory()) fail('restricted');
    key += '/' + identity(stats);
  }
  if (canonicalPath(full) !== full) fail('restricted');
  return { full, key, stats };
}

export function target(root: string, path: string) {
  const names = parts(path);
  const leaf = names.pop()!;
  const parent = directory(root, names.join('/'));
  const full = join(parent.full, leaf);
  const stats = child(full, parent.stats.dev);
  if (stats && (!stats.isFile() || canonicalPath(full) !== full)) fail('restricted');
  return { parent, full, path, stats };
}
export type Target = ReturnType<typeof target>;
