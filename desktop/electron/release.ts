import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';
import { z } from 'zod';
import type { UpdateChannel } from '../src/shared/updates.js';

const repository = 'David131131/agent-hub';
export const releases = 'https://github.com/' + repository + '/releases';
const feed = 'https://api.github.com/repos/' + repository + '/releases';
const cdn = new Set([
  'release-assets.githubusercontent.com',
  'objects.githubusercontent.com',
  'github-releases.githubusercontent.com',
]);
const maxZip = 512 * 1024 * 1024;
const payload = z.object({
  tag_name: z.string(),
  draft: z.literal(false),
  prerelease: z.boolean(),
  body: z.string().nullish(),
  assets: z.array(
    z.object({
      name: z.string(),
      state: z.string(),
      size: z.number(),
      digest: z.string().nullish(),
      browser_download_url: z.string(),
    }),
  ),
});

export interface Release {
  version: string;
  notes: string;
  asset?: { url: string; size: number; sha256: string };
}
// Limit the updater to a closed set of canonical tags. Compare numbers, never
// strings or release dates. A final release ranks above its RC and beta builds.
function tuple(v: string, previews = false) {
  const match = /^((?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2})(?:-(beta|rc)\.([1-9]\d{0,8}))?$/.exec(v);
  if (!match || (match[2] && !previews)) throw new Error('无法识别更新版本号。');
  return [...match[1].split('.').map(Number), match[2] === 'beta' ? 0 : match[2] === 'rc' ? 1 : 2, Number(match[3] ?? 0)];
}
export function newer(latest: string, current: string, channel: UpdateChannel = 'stable') {
  const a = tuple(latest, channel === 'beta'), b = tuple(current, true);
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}
export function parseRelease(
  data: unknown, arch: string, platform: NodeJS.Platform = process.platform, channel: UpdateChannel = 'stable',
): Release {
  const parsed = payload.safeParse(data);
  if (!parsed.success) throw new Error('未获取到有效的版本信息。');
  const r = parsed.data;
  if (!r.tag_name.startsWith('v')) throw new Error('无法识别 GitHub 版本。');
  const version = r.tag_name.slice(1);
  tuple(version, channel === 'beta');
  if (r.prerelease !== version.includes('-')) throw new Error('版本号与发布类型不一致。');
  const notes = (r.body ?? '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^[# ]+|\*\*/gm, '')
    .trim()
    .slice(0, 1600);
  const target = platform === 'win32' ? 'win' : 'mac';
  const name = 'Agent-Hub-' + version + '-' + target + '-' + arch + '.zip';
  const url = releases + '/download/v' + version + '/' + name;
  const matches = r.assets.filter((a) => a.name === name);
  const a = matches[0];
  if (
    matches.length !== 1 ||
    a.state !== 'uploaded' ||
    a.browser_download_url !== url ||
    !Number.isSafeInteger(a.size) ||
    a.size < 1 ||
    a.size > maxZip ||
    !a.digest ||
    !/^sha256:[a-f0-9]{64}$/.test(a.digest)
  )
    return { version, notes };
  return { version, notes, asset: { url, size: a.size, sha256: a.digest.slice(7) } };
}

// Never send credentials or arbitrary renderer URLs. Follow only GitHub's asset redirect.
async function request(url: string, signal: AbortSignal, download: boolean, fetcher: typeof fetch) {
  for (let i = 0; i <= 3; i++) {
    const res = await fetcher(url, {
      redirect: 'manual',
      signal,
      credentials: 'omit',
      headers: {
        Accept: download ? 'application/octet-stream' : 'application/vnd.github+json',
        'User-Agent': 'Agent-Hub-Desktop',
      },
    });
    if (res.status === 200 && res.body) return res;
    await res.body?.cancel();
    if (download && [301, 302, 303, 307, 308].includes(res.status)) {
      const next = new URL(res.headers.get('location') || '', url);
      if (next.protocol !== 'https:' || !cdn.has(next.host) || next.username || next.password)
        throw new Error('已拒绝不受信任的下载地址。');
      url = next.href;
      continue;
    }
    if (res.status === 403 || res.status === 429) throw new Error('GitHub 暂时限制了请求，请稍后重试。');
    throw new Error('GitHub 请求失败 (HTTP ' + res.status + ')。');
  }
  throw new Error('下载地址重定向过多。');
}

async function readChunks(res: Response, limit: number, consume: (b: Uint8Array, n: number) => Promise<void>) {
  const reader = res.body!.getReader();
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) throw new Error('响应超过允许的大小。');
      await consume(value, total);
    }
    return total;
  } finally {
    await reader.cancel().catch(() => {});
  }
}
// Only the opt-in channel consults the list. Ignore drafts, custom tags and
// mislabelled builds. Never downgrade to an earlier asset if the newest lacks a digest.
export function selectRelease(list: unknown, arch: string, platform: NodeJS.Platform = process.platform): Release {
  if (!Array.isArray(list) || list.length > 30) throw new Error('未获取到有效的版本信息。');
  let selected: Release | undefined;
  for (const item of list) {
    let release: Release;
    try { release = parseRelease(item, arch, platform, 'beta'); }
    catch { continue; }
    if (!selected || newer(release.version, selected.version, 'beta')) selected = release;
    else if (release.version === selected.version) selected = {version: selected.version, notes: ''};
  }
  if (!selected) throw new Error('未获取到有效的版本信息。');
  return selected;
}
export async function latestRelease(
  arch: string, signal: AbortSignal, fetcher: typeof fetch = fetch, channel: UpdateChannel = 'stable',
) {
  const beta = channel === 'beta';
  const res = await request(feed + (beta ? '?per_page=30' : '/latest'), signal, false, fetcher);
  const parts: Uint8Array[] = [];
  await readChunks(res, (beta ? 4 : 1) * 1024 * 1024, async (b) => {
    signal.throwIfAborted();
    parts.push(b);
  });
  signal.throwIfAborted();
  const data: unknown = JSON.parse(Buffer.concat(parts).toString('utf8'));
  return beta ? selectRelease(data, arch) : parseRelease(data, arch);
}
export async function downloadRelease(
  asset: NonNullable<Release['asset']>,
  target: string,
  signal: AbortSignal,
  progress: (n: number) => void,
  fetcher: typeof fetch = fetch,
) {
  const res = await request(asset.url, signal, true, fetcher);
  if (res.headers.has('content-length') && Number(res.headers.get('content-length')) !== asset.size) {
    await res.body?.cancel();
    throw new Error('安装包大小与发布记录不符。');
  }
  const hash = createHash('sha256');
  const file = await open(target, 'wx', 0o600);
  try {
    const size = await readChunks(res, asset.size, async (b, n) => {
      signal.throwIfAborted();
      await file.writeFile(b);
      hash.update(b);
      progress(n);
    });
    if (size !== asset.size || hash.digest('hex') !== asset.sha256)
      throw new Error('安装包 SHA-256 校验失败，已中止更新。');
  } finally {
    await file.close();
  }
}
