import { createHash } from 'node:crypto';
import { lstat, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { inspectDev, host } from '../devPreviewConfig.js';
import { nodeExecutable } from './nodeHost.js';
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

// Next may otherwise try to download a missing compiler on first launch.
// Only standard npm installs with this host's native package are eligible.
export function nextCompiler() {
  const os = process.platform;
  const abi =
    os === 'win32'
      ? '-msvc'
      : os === 'linux'
        ? 'glibcVersionRuntime' in (process.report.getReport() as { header: object }).header
          ? '-gnu'
          : '-musl'
        : '';
  const target = os + '-' + process.arch + abi;
  return 'node_modules/@next/swc-' + target + '/next-swc.' + target + '.node';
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
  if (
    dev &&
    dev.framework !== 'Next.js' &&
    (deps.vite || (!deps.next && !(typeof script === 'string' && nodeScript.test(script))))
  ) {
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
        hash.update(await regular(root, 'node_modules/next/package.json'));
        hash.update(await regular(root, nextCompiler()));
        for (const file of ['next.config.js', 'next.config.ts', 'next.config.mjs', 'next.config.cjs']) {
          try {
            hash.update(file).update((await bounded(root, file, 1024 * 1024)).bytes);
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
          }
        }
      } catch {
        unavailable = '缺少项目本地 Next.js 或本机 SWC 编译器，或配置不是普通文件。请检查依赖后重新检测。';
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
const port = Number(process.env.PORT);
net.Server.prototype.listen = function (first, ...rest) {
  const options = first && typeof first === 'object' ? first : {port:first,host:typeof rest[0]==='string'?rest[0]:undefined};
  if (Number(options.port)!==port || options.path ||
      (options.host && !['127.0.0.1','localhost'].includes(options.host))) {
    throw Error('Only the assigned 127.0.0.1 port is supported.');
  }
  const args=[{port,host:'127.0.0.1',exclusive:true}];
  if(typeof rest.at(-1)==='function')args.push(rest.at(-1));
  return original.apply(this,args);
};
`;

// Next dev checks npm for updates even when npm_config_offline is set.
// Keep its built-in fetch on the assigned loopback server, including workers.
// Project code still runs as the user. This is not an OS network sandbox.
const nextGuard = String.raw`
const local = 'http://127.0.0.1:' + process.env.PORT;
const original = globalThis.fetch;
globalThis.fetch = async function(input, init) {
  if (new URL(input?.url ?? input).origin !== local) throw Error('Local preview fetch only.');
  return original(input,{...init,redirect:'error'});
};
`;

export const webProvider: RuntimeProvider = {
  inspect,
  async prepare(ctx, detection) {
    const { root, home, port } = ctx;
    ctx.signal.throwIfAborted();
    const executable = await nodeExecutable(root);
    const base = { executable, cwd: root, fingerprint: detection.fingerprint };
    if (detection.kind === 'vite') {
      const script = join(home, 'agent-hub-vite.mjs');
      await writeFile(script, viteRunner, { mode: 0o600, flag: 'wx', signal: ctx.signal });
      return { ...base, ready: 'ipc', args: [script, '--host', host, '--port', String(port), '--strictPort'] };
    }
    if (detection.kind === 'next') {
      const pkg = JSON.parse((await bounded(root, 'package.json', 512 * 1024)).bytes.toString('utf8'));
      const flag = /^next dev (--(?:turbo|turbopack|webpack))$/.exec(
        (pkg.scripts?.dev ?? pkg.scripts?.start ?? '').trim(),
      );
      const guard = join(home, 'hub-next.cjs');
      await writeFile(guard, nextGuard, { mode: 0o600, flag: 'wx', signal: ctx.signal });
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
        args: [
          '--require',
          guard,
          join(root, nextEntry),
          'dev',
          ...(flag ? [flag[1]] : []),
          '--hostname',
          host,
          '--port',
          String(port),
        ],
      };
    }
    if (detection.kind === 'node' && nodeScript.test('node ' + detection.entry)) {
      const script = join(home, 'hub-listen.cjs');
      await writeFile(script, nodeGuard, { mode: 0o600, flag: 'wx', signal: ctx.signal });
      return { ...base, ready: 'http', args: ['--require', script, join(root, detection.entry)] };
    }
    throw Error('不支持的服务类型。');
  },
};
