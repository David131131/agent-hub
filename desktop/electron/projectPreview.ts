import { lstat, opendir, realpath } from 'node:fs/promises';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { checkCandidate, reviewRecord } from '../../src/core/review.js';
import { previewType, previewRank, type PreviewIndex, type PreviewEntry } from '../src/shared/previews.js';
import { inspectDev } from './devPreviewConfig.js';
import { assertPreviewName, bounded } from './preview.js';

export const scheme = 'hub-preview';
export async function resolvePreviewRoot(root: string, runId?: string) {
  if (!runId) return root;
  const record = reviewRecord(runId);
  if (record.run.reviewRoot !== root || record.d.outcome !== 'pending')
    throw new Error('候选版本已变化，重新打开预览。');
  await checkCandidate(record);
  return realpath(record.target);
}

const skip =
  /^(?:node_modules|coverage|vendor|__pycache__|target|venv|Pods|DerivedData|dist-electron|bower_components|__MACOSX|cache|tmp|logs?|.*\.(?:app|framework|bundle|asar\.unpacked))$/i;
function visible(path: string) {
  try {
    assertPreviewName(path);
    return !path.split('/').some((p) => skip.test(p) || /[\x00-\x1f]/.test(p));
  } catch {
    return false;
  }
}
function supported(name: string) {
  if (!visible(name)) return '';
  const type = previewType(name);
  return /^(image\/|video\/|audio\/|model\/obj|text\/(html|markdown)$)/.test(type) ? type : '';
}

const MB = 1024 * 1024;
function limit(type: string) {
  return type === 'text/html'
    ? 4 * MB
    : type === 'model/obj' || type === 'text/markdown'
      ? 2 * MB
      : type.startsWith('image/')
        ? 24 * MB
        : 64 * MB;
}
function score(f: PreviewEntry) {
  return /^(?:dist|build|out|renderer|web\/dist|www)\/index\.html?$/i.test(f.name) ? -1 : previewRank(f.name);
}

// Enumerate on request, never on every log message. Avoid package trees and filesystem links.
export async function projectPreviews(root: string): Promise<PreviewIndex> {
  const entries: PreviewEntry[] = [];
  let visited = 0,
    limited = false,
    depthSkipped = false;
  const queue = [''];
  const seen = new Set<string>();
  const add = async (name: string) => {
    const type = supported(name);
    if (!type || seen.has(name)) return;
    const path = join(root, name);
    try {
      const info = await lstat(path);
      if (!info.isFile() || info.nlink !== 1 || (await realpath(path)) !== path) return;
      seen.add(name);
      entries.push({ name, type, size: info.size, modified: info.mtimeMs });
    } catch {
      /* file removed during scan */
    }
  };
  for (const name of [
    'index.html',
    'renderer/index.html',
    'dist/index.html',
    'build/index.html',
    'out/index.html',
    'www/index.html',
  ])
    await add(name);
  while (queue.length && !limited) {
    const dir = queue.shift()!;
    const path = join(root, dir);
    if ((await realpath(path).catch(() => null)) !== path) continue;
    const folder = await opendir(path).catch(() => null);
    if (!folder) continue;
    for await (const item of folder) {
      if (++visited > 12000 || entries.length >= 1000) {
        limited = true;
        break;
      }
      const name = dir ? dir + '/' + item.name : item.name;
      if (!visible(name)) continue;
      if (item.isDirectory()) {
        if (name.split('/').length < 7) queue.push(name);
        else depthSkipped = true;
      } else if (item.isFile()) await add(name);
    }
  }
  entries.sort((a, b) => score(a) - score(b) || b.modified - a.modified || a.name.localeCompare(b.name));
  const { electron, dev } = await inspectDev(root);
  return { entries, limited: limited || depthSkipped, electron, dev };
}

export async function projectMedia(root: string, name: string) {
  const type = supported(name);
  if (!type || type === 'text/html') throw new Error('请选择支持的图片、影音、模型或文档。');
  const { bytes } = await bounded(root, name, limit(type));
  return new Uint8Array(bytes);
}

const assets: Record<string, string> = {
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
};
function mime(name: string, interactive: boolean) {
  if (!visible(name)) return;
  const ext = extname(name).toLowerCase();
  if (Object.hasOwn(assets, ext)) return !interactive && assets[ext] === 'text/javascript' ? undefined : assets[ext];
  const type = previewType(name);
  return /^(image|audio|video)\//.test(type) ? type : undefined;
}
export function pageUrl(host: string, name: string) {
  return scheme + '://' + host + '/' + name.split('/').map(encodeURIComponent).join('/');
}
export function isPageOrigin(raw: string, host: string) {
  try {
    const u = new URL(raw);
    return u.protocol === scheme + ':' && u.host === host && !u.username && !u.password;
  } catch {
    return false;
  }
}

// A page sees only its own directory, with a fresh random origin and a narrow set of resource types.
// The main document is frozen at open. Never return source maps, JSON, preload scripts from parent folders or file URLs.
export function isPageResource(name: string) {
  return !!mime(name,true);
}
export async function pageResources(root: string, name: string, host: string, interactive: boolean,
  sources?: ReadonlyMap<string, Uint8Array>) {
  if (supported(name) !== 'text/html') throw new Error('请选择 HTML 页面。');
  const read = async (base: string, path: string, size: number) => {
    if (!sources) return (await bounded(base,path,size)).bytes;
    const bytes = sources.get(path);
    if (!bytes || bytes.length > size) throw Error('页面资源不可用。');
    return bytes;
  };
  const html = await read(root, name, limit('text/html'));
  const base = dirname(join(root, name));
  const filename = name.split('/').at(-1)!;
  const url = pageUrl(host, filename);
  const csp = [
    "default-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "media-src 'self' blob: data:",
    interactive ? "script-src 'self' 'unsafe-inline'" : "script-src 'none'",
    "connect-src 'none'",
    "worker-src 'none'",
  ].join('; ');
  let remaining = 80 * MB,
    requests = 0,
    reading = 0;
  return {
    url,
    async respond(request: Request) {
      const denied = () => new Response(null, { status: 403 });
      if (request.method !== 'GET' || !isPageOrigin(request.url, host) || ++requests > 400 || reading >= 16)
        return denied();
      reading++;
      try {
        const path = decodeURIComponent(new URL(request.url).pathname.slice(1));
        const page = path === filename;
        const type = page ? 'text/html' : mime(path, interactive);
        if (!type || !resolve(base, path).startsWith(base + sep)) return denied();
        const bytes = page ? html : await read(base, path, Math.min(remaining, 12 * MB));
        remaining -= bytes.length;
        if (remaining < 0) return denied();
        return new Response(new Uint8Array(bytes), {
          headers: {
            'Content-Type': type.startsWith('text/') ? type + '; charset=utf-8' : type,
            'Content-Security-Policy': csp,
            'X-Content-Type-Options': 'nosniff',
            'Cache-Control': 'no-store',
            'Referrer-Policy': 'no-referrer',
            'X-DNS-Prefetch-Control': 'off',
          },
        });
      } catch {
        return denied();
      } finally {
        reading--;
      }
    },
  };
}
