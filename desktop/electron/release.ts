import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';
import { z } from 'zod';

const repository = 'David131131/agent-hub';
export const releases = 'https://github.com/' + repository + '/releases';
const endpoint = 'https://api.github.com/repos/' + repository + '/releases/latest';
const cdn = new Set([
  'release-assets.githubusercontent.com',
  'objects.githubusercontent.com',
  'github-releases.githubusercontent.com',
]);
const maxZip = 512 * 1024 * 1024;
const payload = z.object({
  tag_name: z.string(),
  draft: z.literal(false),
  prerelease: z.literal(false),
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
function tuple(v: string) {
  if (!/^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/.test(v)) throw new Error('无法识别稳定版版本号。');
  return v.split('.').map(Number);
}
export function newer(latest: string, current: string) {
  // A beta can move to the stable release of the same version. Remote betas stay excluded.
  const base = current.replace(/-beta\.[1-9]\d*$/, '');
  const a = tuple(latest),
    b = tuple(base);
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return base !== current;
}
export function parseRelease(data: unknown, arch: string, platform: NodeJS.Platform = process.platform): Release {
  const parsed = payload.safeParse(data);
  if (!parsed.success) throw new Error('未获取到有效的正式版信息。');
  const r = parsed.data;
  if (!r.tag_name.startsWith('v')) throw new Error('无法识别 GitHub 版本。');
  const version = r.tag_name.slice(1);
  tuple(version);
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
export async function latestRelease(arch: string, signal: AbortSignal, fetcher: typeof fetch = fetch) {
  const res = await request(endpoint, signal, false, fetcher);
  const parts: Uint8Array[] = [];
  await readChunks(res, 1024 * 1024, async (b) => {
    parts.push(b);
  });
  return parseRelease(JSON.parse(Buffer.concat(parts).toString('utf8')), arch);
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
