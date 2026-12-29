import { assertProject } from '../../src/core/projectIdentity.js';
import { invalidWindowsName } from '../../src/core/windowsPaths.js';
import { checkCandidate, deliveryRecord, reviewRecord } from '../../src/core/review.js';
import { lstat, open, realpath } from 'node:fs/promises';
import { constants } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import { previewType, type ProjectPreview } from '../src/shared/previews.js';

export function assertPreviewName(name: string) {
  if (
    !name ||
    name.includes('\\') ||
    (process.platform === 'win32' && invalidWindowsName(name)) ||
    name.includes('\0') ||
    name
      .split('/')
      .some(
        (p) =>
          !p ||
          p.startsWith('.') ||
          /^(?:node_modules|credentials|secrets?|auth|id_rsa|id_ed25519|id_ecdsa|id_dsa)(?:\.|$)/i.test(p) ||
          /\.(?:key|pem|p12|pfx|jks|sqlite3?|db|tfstate(?:\.backup)?)$/i.test(p),
      )
  )
    throw new Error('仅可预览项目中的普通成果文件。');
}

export async function safeFile(root: string, name: string) {
  assertPreviewName(name);
  const path = resolve(root, name);
  if (!path.startsWith(root + sep) || (await realpath(path)) !== path) throw new Error('无法预览链接或项目外的文件。');
  const st = await lstat(path);
  if (!st.isFile() || st.nlink > 1) throw new Error('仅支持普通文件。');
  return { path, st };
}
export async function bounded(root: string, name: string, limit: number, allowPartial = false) {
  const { path, st } = await safeFile(root, name);
  if (st.size > limit && !allowPartial) throw new Error('文件较大，请在文件夹中查看。');
  const f = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const check = await f.stat();
    const changed = () => new Error('文件已变化，请刷新。');
    if (!check.isFile() || check.nlink !== 1 || check.ino !== st.ino || check.dev !== st.dev ||
        check.size !== st.size || check.ctimeMs !== st.ctimeMs || (await realpath(path)) !== path) throw changed();
    const buf = Buffer.alloc(Math.min(limit, st.size));
    const { bytesRead } = await f.read(buf, 0, buf.length, 0);
    const after = await f.stat();
    if (bytesRead !== buf.length || after.nlink !== 1 || after.ctimeMs !== check.ctimeMs ||
        after.size !== check.size) throw changed();
    return { bytes: buf, truncated: st.size > limit };
  } finally {
    await f.close();
  }
}

// Old report and gallery buttons must use the same versioned files as the
// deliverables view. A published manifest alone cannot identify today's bytes.
async function deliveryEntry(runId: string, name: string) {
  assertPreviewName(name);
  const { cwd, identity, d } = deliveryRecord(runId);
  const files = d.verification?.files;
  const pending = d.outcome === 'pending';
  if ((!d.published && !pending) || !Array.isArray(files) || !files.includes(name))
    throw new Error('只能查看本次已交付的成果。');
  // The artifact service also uses staticPreview below to resolve dependencies.
  const { artifacts } = await import('./artifacts/index.js');
  const index = await artifacts.list({ dir: cwd, runId });
  const source = pending ? 'candidate' : 'snapshot';
  const item = index.items.find(i => i.name === name && i.source === source && i.runId === runId);
  if (!item || item.availability !== 'available')
    throw new Error(item?.reason ?? '未保存可核实的历史版本。请从当前项目查看现有文件。');
  return { artifacts, item, cwd, identity, files, pending };
}

export async function deliveryFile(runId: string, name: string) {
  const { artifacts, item, cwd, identity, files, pending } = await deliveryEntry(runId, name);
  const expected = await artifacts.bytes(item);
  // Edit/reveal need an actual working path. Never open the private snapshot
  // store in an editor and never point an old result at a newer local file.
  const candidate = pending ? reviewRecord(runId) : undefined;
  if (candidate) {
    if (candidate.d.outcome !== 'pending') throw new Error('候选状态已改变。');
    await checkCandidate(candidate);
  }
  const root = await realpath(candidate?.target ?? cwd);
  const file = await safeFile(root, name);
  if (file.st.size !== expected.byteLength || !(await bounded(root, name, expected.byteLength)).bytes.equals(expected))
    throw new Error('本地文件与交付版本不同，请从当前项目查看现有文件。');
  assertProject(cwd, identity);
  return { root, files: new Set(files), ...file };
}

export async function previewFile(runId: string, name: string): Promise<ProjectPreview> {
  const { artifacts, item } = await deliveryEntry(runId, name);
  return artifacts.read(item);
}

// Resolve HTML dependencies against the exact same version as the selected page.
export async function staticPreview(
  name: string,
  load: (file: string, limit: number, partial?: boolean) => Promise<{ bytes: Buffer; truncated: boolean }>,
): Promise<ProjectPreview> {
  const root = resolve(sep, 'preview');
  const path = resolve(root, name);
  const type = previewType(name);
  if (!type) throw new Error('此类型请在文件夹中查看。');
  const binary = /^(?:image|audio|video)\//.test(type);
  const { bytes, truncated } = await load(
    name,
    binary ? 16 * 1024 * 1024 : type === 'model/obj' ? 1024 * 1024 : 240000,
    type.startsWith('text/') && type !== 'text/html',
  );
  if (binary) return { type, body: bytes.toString('base64') };
  if (bytes.includes(0)) throw new Error('二进制内容无法作为文本预览。');
  const body = bytes.toString('utf8');
  if (type !== 'text/html') return { type, body, truncated };

  // Only local styles and raster images. Keep page scripts, remote URLs and forms inert.
  const resources: Record<string, string> = Object.create(null);
  let budget = 3_000_000;
  let count = 0;
  for (const match of body.matchAll(/<(?:img|link)\b[^>]*?\b(?:src|href)\s*=\s*["']([^"'#?]+)(?:[?#][^"']*)?["']/gi)) {
    if (count++ >= 36 || budget <= 0) break;
    const ref = match[1];
    if (/^(?:[a-z]+:|\/\/)/i.test(ref) || Object.hasOwn(resources, ref)) continue;
    try {
      const location = ref.startsWith('/') ? resolve(root, ref.slice(1)) : resolve(dirname(path), ref);
      const local = relative(root, location).split(sep).join('/');
      assertPreviewName(local);
      const css = /\.css$/i.test(local);
      if (!css && !/\.(?:png|jpe?g|webp|gif)$/i.test(local)) continue;
      const { bytes } = await load(local, Math.min(budget, css ? 200000 : 1500000));
      budget -= bytes.length;
      resources[ref] = css
        ? bytes.toString('utf8')
        : 'data:' + previewType(local) + ';base64,' + bytes.toString('base64');
    } catch {
      /* missing, large or untrusted resource */
    }
  }
  return { type, body, resources };
}
