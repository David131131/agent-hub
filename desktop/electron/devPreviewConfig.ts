import { createHash } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import type { DevPreview } from '../src/shared/previews.js';
import { bounded } from './preview.js';

export const viteEntry = 'node_modules/vite/dist/node/index.js';
export const host = '127.0.0.1';
const command = 'node agent-hub-vite.mjs --host ' + host + ' --port <随机端口> --strictPort';
const missing = '未找到项目内的 Vite 依赖。请先在终端检查并安装可信依赖，再刷新预览。';

export async function inspectDev(root: string): Promise<{ dev?: DevPreview; fingerprint?: string; electron: boolean }> {
  let bytes: Buffer;
  let pkg;
  try {
    bytes = (await bounded(root, 'package.json', 512 * 1024)).bytes;
    pkg = JSON.parse(bytes.toString('utf8'));
  } catch {
    return { electron: false };
  }
  const deps = { ...pkg?.dependencies, ...pkg?.devDependencies };
  const electron = !!deps.electron;
  const script = pkg?.scripts?.dev ?? pkg?.scripts?.start;
  if (deps.next && !deps.vite) {
    return {
      electron,
      dev: {
        framework: 'Next.js',
        command: '',
        unavailable: '可在成果的运行面板启动 Next.js 服务，或在这里预览静态导出的 out/index.html。',
      },
    };
  }
  if (!deps.vite && !deps.react && !deps.vue && script !== 'vite') return { electron };
  const dev: DevPreview = { framework: deps.vue ? 'Vue' : deps.react ? 'React' : 'Vite', command };
  if (
    !deps.vite ||
    (script !== undefined && (typeof script !== 'string' || !/^vite(?: (?:dev|serve))?$/.test(script.trim())))
  ) {
    dev.unavailable = '仅支持项目本地的 Vite 和标准 vite 开发命令。不会执行自定义脚本，可改用静态构建产物。';
    return { electron, dev };
  }
  const hash = createHash('sha256').update(bytes);
  try {
    // The user is approving execution of this project's Vite config. Reject a
    // link or a config that changed while the permission prompt was visible.
    for (const extension of ['js', 'mjs', 'ts', 'cjs', 'mts', 'cts']) {
      const name = 'vite.config.' + extension;
      try {
        await lstat(join(root, name));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
        throw error;
      }
      const config = await bounded(root, name, 1024 * 1024);
      hash.update(name).update(config.bytes);
    }
  } catch {
    return { electron, dev: { ...dev, unavailable: '请使用项目内可读取的普通 Vite 配置文件（最多 1 MB）。' } };
  }
  try {
    const entry = join(root, viteEntry);
    const info = await lstat(entry, { bigint: true });
    if (!info.isFile() || info.nlink !== 1n || (await realpath(entry)) !== entry) throw Error();
    const fingerprint = hash.update([info.dev, info.ino, info.ctimeNs, info.size].join('/')).digest('hex');
    return { electron, dev, fingerprint };
  } catch {
    return { electron, dev: { ...dev, unavailable: missing } };
  }
}

// Only URLs on this preview's HTTP server and its HMR socket are eligible.
// In particular, never use an address printed by a project or supplied via IPC.
export function devResource(raw: string, port: number, socket: boolean) {
  const origin = (socket ? 'ws://' : 'http://') + host + ':' + port;
  if (!raw.startsWith(origin + '/')) return false;
  try {
    const url = new URL(raw);
    const path = decodeURIComponent(url.pathname).replaceAll('\\', '/');
    return (
      url.origin === origin &&
      !url.username &&
      !url.password &&
      !/(^|\/)(@fs|__open-in-editor|\.git|\.env(?:\.[^/]*)?|\.npmrc|\.ssh|\.\.)(\/|$)/i.test(path)
    );
  } catch {
    return false;
  }
}

export function devPolicy(port: number, next = false) {
  return [
    "default-src 'self'",
    "base-uri 'self'",
    "form-action 'none'",
    "frame-ancestors 'none'",
    "object-src 'none'",
    "frame-src 'none'",
    "worker-src 'none'",
    // Next uses eval for Turbopack Fast Refresh and Webpack source maps.
    "script-src 'self' 'unsafe-inline'" + (next ? " 'unsafe-eval'" : ''),
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "font-src 'self' data:",
    "connect-src 'self' ws://" + host + ':' + port,
  ].join('; ');
}
