import { createHash } from 'node:crypto';
import { lstat, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { inspectDev, host } from '../devPreviewConfig.js';
import { nodeExecutable } from '../devServer.js';
import { bounded } from '../preview.js';
import { viteRunner } from '../viteRunner.js';
import type { RuntimeDetection } from '../../src/shared/runtime.js';
import type { RuntimeProvider } from './contract.js';

const nextEntry = 'node_modules/next/dist/bin/next';
const nodeScript = /^node ((?:server|index|app)\.(?:js|cjs|mjs))$/;

async function regular(root: string, name: string) {
  const file = join(root, name);
  const st = await lstat(file, { bigint: true });
  if (!st.isFile() || st.nlink !== 1n || (await realpath(file)) !== file) throw Error('仅支持项目内普通文件。');
  return [name, st.dev, st.ino, st.size, st.ctimeNs].join('/');
}

async function inspect(root: string) {
  const found: RuntimeDetection[] = [];
  let bytes: Buffer;
  let pkg;
  try {
    bytes = (await bounded(root, 'package.json', 512 * 1024)).bytes;
    pkg = JSON.parse(bytes.toString('utf8'));
  } catch {
    return found;
  }
  const deps = { ...pkg?.dependencies, ...pkg?.devDependencies };
  const script = pkg?.scripts?.dev ?? pkg?.scripts?.start;
  const digest = () => createHash('sha256').update(bytes);
  const { dev, fingerprint } = await inspectDev(root);
  if (dev && dev.framework !== 'Next.js' && (deps.vite || (!deps.next && !nodeScript.test(script)))) {
    found.push({
      kind: 'vite',
      title: dev.framework === 'Vite' ? 'Vite' : dev.framework + ' · Vite',
      entry: 'package.json',
      web: true,
      fingerprint: fingerprint ?? digest().digest('hex'),
      unavailable: dev.unavailable,
      details: [dev.command],
    });
  }
  if (deps.next) {
    const hash = digest();
    let unavailable: string | undefined;
    if (typeof script !== 'string' || !/^next dev(?: --(?:turbo|turbopack|webpack))?$/.test(script.trim()))
      unavailable = '请使用标准 next dev 开发脚本，不会执行自定义命令。';
    else
      try {
        hash.update(await regular(root, nextEntry));
        for (const file of ['next.config.js', 'next.config.ts', 'next.config.mjs', 'next.config.cjs']) {
          try {
            hash.update(file).update((await bounded(root, file, 1024 * 1024)).bytes);
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
          }
        }
      } catch {
        unavailable = '缺少项目本地 Next.js，或配置文件不是普通文件。请检查依赖后重新检测。';
      }
    found.push({
      kind: 'next',
      title: 'Next.js',
      entry: nextEntry,
      web: true,
      unavailable,
      fingerprint: hash.digest('hex'),
      details: ['next dev · 仅本机回环', '开发服务器可读取项目环境文件并写入 .next 缓存。'],
    });
  }
  const match =
    typeof script === 'string' && !deps.next && !deps.vite && !deps.electron && nodeScript.exec(script.trim());
  if (match) {
    const entry = match[1],
      hash = digest();
    let unavailable: string | undefined;
    try {
      hash.update((await bounded(root, entry, 2 * 1024 * 1024)).bytes);
    } catch {
      unavailable = '未找到可读取的 Node.js 服务入口。';
    }
    found.push({
      kind: 'node',
      title: 'Node.js 服务',
      web: true,
      entry,
      unavailable,
      fingerprint: hash.digest('hex'),
      details: ['仅支持读取 PORT 的本机 HTTP 服务。'],
    });
  }
  if (found.length) {
    try {
      await nodeExecutable(root);
    } catch (e) {
      for (const choice of found) choice.unavailable ??= (e as Error).message;
    }
  }
  return found;
}

// The standard Node adapter owns one TCP listener. Reject hard-coded ports,
// wildcard addresses and IPC sockets rather than forwarding arbitrary options.
const nodeGuard = String.raw`
const net = require('node:net');
const original = net.Server.prototype.listen;
net.Server.prototype.listen = function (first, ...rest) {
  const options = first && typeof first === 'object' ? first : {port:first,host:typeof rest[0]==='string'?rest[0]:undefined};
  if (Number(options.port)!==Number(process.env.PORT) || options.path ||
      (options.host && !['127.0.0.1','localhost'].includes(options.host))) {
    throw Error('Only the assigned 127.0.0.1 port is supported.');
  }
  const args=[{port:Number(process.env.PORT),host:'127.0.0.1',exclusive:true}];
  if(typeof rest.at(-1)==='function')args.push(rest.at(-1));
  return original.apply(this,args);
};
`;

export const webProvider: RuntimeProvider = {
  inspect,
  async prepare(ctx, detection) {
    const { root, home, port } = ctx;
    const executable = await nodeExecutable(root);
    const base = { executable, cwd: root, fingerprint: detection.fingerprint };
    if (detection.kind === 'vite') {
      const script = join(home, 'agent-hub-vite.mjs');
      await writeFile(script, viteRunner, { mode: 0o600, flag: 'wx' });
      return { ...base, ready: 'ipc', args: [script, '--host', host, '--port', String(port), '--strictPort'] };
    }
    if (detection.kind === 'next') {
      const pkg = JSON.parse((await bounded(root, 'package.json', 512 * 1024)).bytes.toString('utf8'));
      const flag = /^next dev (--(?:turbo|turbopack|webpack))$/.exec(
        (pkg.scripts?.dev ?? pkg.scripts?.start ?? '').trim(),
      );
      const env = {
        CI: '1',
        NEXT_TELEMETRY_DISABLED: '1',
        NEXT_IGNORE_INCORRECT_LOCKFILE: '1',
        NEXT_DISABLE_SWC_WASM: '1',
        npm_config_offline: 'true',
      };
      return {
        ...base,
        env,
        ready: 'http',
        timeoutMs: 90000,
        args: [join(root, nextEntry), 'dev', ...(flag ? [flag[1]] : []), '--hostname', host, '--port', String(port)],
      };
    }
    if (detection.kind === 'node' && nodeScript.test('node ' + detection.entry)) {
      const script = join(home, 'hub-listen.cjs');
      await writeFile(script, nodeGuard, { mode: 0o600, flag: 'wx' });
      return { ...base, ready: 'http', args: ['--require', script, join(root, detection.entry)] };
    }
    throw Error('不支持的服务类型。');
  },
};
