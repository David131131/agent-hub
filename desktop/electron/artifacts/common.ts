import { createHash } from 'node:crypto';
import { extname } from 'node:path';
import { invalidWindowsName } from '../../../src/core/windowsPaths.js';
import { assertPreviewName } from '../preview.js';
import type { Artifact, ArtifactRef, ArtifactType } from '../../src/shared/artifacts.js';
import { previewType } from '../../src/shared/previews.js';

export const MB = 1024 * 1024;
export const fileLimit = 50 * MB;
export const projectLimit = 500 * MB;
export const globalLimit = 2048 * MB;
export const maxItems = 1000;
export const pattern = /^\d{8}-\d{6}-[a-f0-9]{4}$/;
export const digest = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
export const changed = () => new Error('成果文件或项目已改变，请刷新后重试。');

export function allowed(name: string) {
  if (typeof name !== 'string' || name.length > 1024 || invalidWindowsName(name) || /[\ufffd\x7f]/.test(name))
    return false;
  try {
    assertPreviewName(name);
  } catch {
    return false;
  }
  return !name.split('/').some((part) =>
    /^(?:coverage|vendor|__pycache__|target|venv|pods|deriveddata|dist-electron|bower_components|__macosx|cache|tmp|logs?|.*\.(?:app|framework|bundle|asar\.unpacked))$/i.test(part) ||
    /(?:^|[._-])(?:credentials?|passwords?|passwd|secrets?|tokens?|auth|private[-_]?key|api[-_]?keys?|service[-_]?account|cookies?|kubeconfig|dotenv|env)(?:[._-]|$)/i.test(part) ||
    /\.(?:kdbx|keystore|p8|der|crt|ovpn|mobileprovision|log|sqlite3?-(?:wal|shm)|db-(?:wal|shm))$/i.test(part));
}

function classify(name: string, mime: string): ArtifactType {
  const ext = extname(name).toLowerCase();
  if (mime === 'text/html') return 'web';
  if (/\.(?:exe|dmg|msi|apk|ipa|appimage|deb|pkg)$/.test(ext)) return 'app';
  if (mime.startsWith('image/') || /\.(?:tiff?|bmp|ico|heic)$/.test(ext)) return 'image';
  if (mime.startsWith('video/') || /\.(?:mkv|avi|m4v)$/.test(ext)) return 'video';
  if (mime.startsWith('audio/') || /\.(?:aiff?|opus)$/.test(ext)) return 'audio';
  if (/\.(?:md|markdown|txt|rtf|pdf|docx?|odt|pptx?|pages|keynote)$/.test(ext)) return 'document';
  if (/\.(?:csv|tsv|xlsx?|ods|numbers)$/.test(ext)) return 'table';
  if (/\.(?:obj|stl|blend|glb|gltf|fbx|usdz|3ds|ply)$/.test(ext)) return 'model';
  if (/\.(?:zip|tar|gz|bz2|xz|rar|7z|tgz)$/.test(ext)) return 'archive';
  return mime === 'text/plain' || /\.(?:cs|tsx?|jsx?|gradle|scala|r|lua|tex|ipynb)$/.test(ext) ? 'code' : 'other';
}

export function artifact(ref: ArtifactRef, details: Partial<Artifact> = {}): Artifact {
  const mime = previewType(ref.name) || undefined;
  const id = digest(JSON.stringify([ref.dir, ref.runId, ref.source, ref.name]));
  return { ...ref, id, type: classify(ref.name, mime ?? ''), mime, availability: 'available', ...details };
}
export interface Entry {
  item: Artifact;
  load?: () => Promise<Buffer>;
  reveal?: () => Promise<string>;
}
