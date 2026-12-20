import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { RuntimeManager, webProvider } from '../desktop/electron/runtime/manager.js';
import type { RuntimeOptions, RuntimeProvider, RuntimeLaunchPlan } from '../desktop/electron/runtime/contract.js';
import type { RuntimeDetection, RuntimeStatus } from '../desktop/src/shared/runtime.js';
import { devPolicy } from '../desktop/electron/devPreviewConfig.js';
import { nextCompiler } from '../desktop/electron/runtime/web.js';
import { tempDir } from './helpers.js';

let root: string, manager: RuntimeManager, options: RuntimeOptions;
let homes: string[];
const service = `
require('node:http').createServer((req,res)=>{
  res.statusCode=req.url==='/docs'?200:404;
  res.end(JSON.stringify({path:req.url,env:process.env,ipc:!!process.send,args:process.argv.slice(2)}));
}).listen(+process.env.PORT,process.env.HOST);
`;
const detection: RuntimeDetection = {
  kind: 'fastapi',
  title: 'API',
  entry: 'fixture.cjs',
  web: true,
  fingerprint: '1',
};
function fixture(overrides: Partial<RuntimeLaunchPlan> = {}, item = detection): RuntimeProvider {
  return {
    async inspect() {
      return [item];
    },
    async prepare(ctx, det) {
      homes.push(ctx.home);
      return {
        executable: process.execPath,
        args: [join(ctx.root, det.entry)],
        cwd: ctx.root,
        ready: 'http',
        docsPath: '/docs',
        fingerprint: det.fingerprint,
        ...overrides,
      };
    },
  };
}
function put(file: string, body: string, dir = root) {
  const path = join(dir, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, body);
}
function manifest(script = 'node server.js', deps: Record<string, string> = {}) {
  put('package.json', JSON.stringify({ scripts: { start: script, prestart: 'exit 99' }, dependencies: deps }));
}
async function start(dir = root) {
  const [item] = await manager.detect({ dir });
  expect(item?.unavailable).toBeUndefined();
  return (await manager.start({ dir, kind: item.kind, fingerprint: item.fingerprint })).id;
}
async function phase(id: string, expected: RuntimeStatus['phase']) {
  await vi.waitFor(
    () => {
      const s = manager.status(id);
      expect(s.phase, s.error ?? s.logs.join('\n')).toBe(expected);
    },
    { timeout: 5000, interval: 20 },
  );
  return manager.status(id);
}
beforeEach(() => {
  root = realpathSync(tempDir('hub-runtime-'));
  homes = [];
  put(detection.entry, service);
  options = { providers: [fixture()], root: async (s) => s.dir, permission: () => 'ask', confirm: async () => true };
  manager = new RuntimeManager(options);
});
afterEach(async () => {
  await manager.dispose();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
  await vi.waitFor(() => expect(homes.filter((home) => existsSync(home))).toEqual([]));
});

it('keeps simultaneous projects independent, releases listeners and removes temporary profiles', async () => {
  const other = join(root, 'second');
  put(detection.entry, service, other);
  const [a, b] = await Promise.all([start(), start(other)]);
  await Promise.all([phase(a, 'running'), phase(b, 'running')]);
  const first = manager.webEndpoint(a),
    second = manager.webEndpoint(b, true);
  expect(first.port).not.toBe(second.port);
  expect((await fetch(first.url)).status).toBe(404);
  expect(second.url).toBe('http://127.0.0.1:' + second.port + '/docs');
  expect(new Set(homes).size).toBe(2);
  await expect(start()).rejects.toThrow('启动中');
  await Promise.all([manager.stop(a), manager.stopProject(root), manager.stop(a)]);
  expect(first.signal.aborted).toBe(true);
  expect(() => manager.webEndpoint(a)).toThrow();
  await expect(fetch(first.url)).rejects.toThrow();
  expect((await fetch(second.url)).ok).toBe(true);
  expect(homes.filter((h) => existsSync(h))).toHaveLength(1);
  await manager.dispose();
  expect(second.signal.aborted).toBe(true);
  expect(homes.some((h) => existsSync(h))).toBe(false);
  await expect(fetch(second.url)).rejects.toThrow();
  await expect(start()).rejects.toThrow('关闭');
});
it('returns a cancellable ID before approval and ignores late acceptance', async () => {
  let approve!: (value: boolean) => void;
  options.confirm = () =>
    new Promise((r) => {
      approve = r;
    });
  put(detection.entry, "require('fs').writeFileSync('started','yes')");
  const id = await start();
  expect(manager.status(id).phase).toBe('checking');
  await phase(id, 'confirming');
  await manager.stopProject(root);
  expect(homes.some((h) => existsSync(h))).toBe(false);
  approve(true);
  await delay(100);
  expect(manager.status(id).phase).toBe('stopped');
  expect(existsSync(join(root, 'started'))).toBe(false);
});
it.each(['deny', 'permission', 'identity', 'entry'])(
  'prevents launch on a change during approval (%s)',
  async (change) => {
    options.providers = [webProvider];
    manifest();
    put('server.js', "require('node:fs').writeFileSync('started','yes')");
    options.confirm = async () => {
      if (change === 'permission') options.permission = () => undefined;
      if (change === 'identity') {
        renameSync(root, root + '-old');
        mkdirSync(root);
        renameSync(root + '-old', join(root, 'old'));
      }
      if (change === 'entry') put('server.js', service);
      return change !== 'deny';
    };
    const state = await phase(await start(), 'failed');
    expect(state.error).toContain(change === 'deny' ? '取消' : '变化');
    expect(state.startedAt).toBeUndefined();
    expect(existsSync(join(root, 'started'))).toBe(false);
  },
);
it('invalidates an existing endpoint if access is revoked', async () => {
  const id = await start();
  await phase(id, 'running');
  const endpoint = manager.webEndpoint(id);
  options.permission = () => undefined;
  expect(() => manager.webEndpoint(id)).toThrow('权限');
  expect(endpoint.signal.aborted).toBe(true);
  await manager.stop(id);
  await expect(fetch(endpoint.url)).rejects.toThrow();
});
it('provides a fresh home and restricted environment without inheriting IPC or secrets', async () => {
  vi.stubEnv('PRIVATE_TOKEN', 'do-not-inherit');
  vi.stubEnv('NODE_OPTIONS', '--require=/missing.cjs');
  options.providers = [
    fixture({
      env: {
        NODE_OPTIONS: '--require=/missing.cjs',
        HOME: '/fake',
        FLASK_SKIP_DOTENV: '1',
        FLASK_DEBUG: '0',
        GRADIO_SERVER_NAME: '0.0.0.0',
        GRADIO_SHARE: 'True',
        SECRET: 'do-not-inherit',
      },
    }),
  ];
  const id = await start();
  const { port } = await phase(id, 'running');
  const { env, ipc } = await (await fetch(manager.webEndpoint(id).url)).json();
  expect(ipc).toBe(false);
  expect(env).toMatchObject({
    FLASK_SKIP_DOTENV: '1',
    FLASK_DEBUG: '0',
    GRADIO_SERVER_NAME: '127.0.0.1',
    GRADIO_SERVER_PORT: String(port),
    GRADIO_SHARE: 'False',
    GRADIO_ANALYTICS_ENABLED: 'False',
    HOME: homes[0],
    TMPDIR: homes[0],
    TEMP: homes[0],
    TMP: homes[0],
  });
  expect(JSON.stringify(env)).not.toContain('do-not-inherit');
  if (process.platform === 'darwin') expect(env.CFFIXED_USER_HOME).toBe(homes[0]);
  if (process.platform === 'linux') expect(env.XDG_CACHE_HOME.startsWith(homes[0])).toBe(true);
  if (process.platform === 'win32') expect(env.USERPROFILE).toBe(homes[0]);
});
it.each(['//other', '/../docs', '/%2fother', '/a?secret=1', '/\\other', '/.git/config'])(
  'refuses unsafe docs path %s before consent',
  async (docsPath) => {
    options.providers = [fixture({ docsPath })];
    options.confirm = vi.fn(async () => false);
    const result = await phase(await start(), 'failed');
    expect(result.error).toContain('本地路径');
    expect(options.confirm).not.toHaveBeenCalled();
  },
);
it('rejects a non-Vite IPC channel before confirmation', async () => {
  options.providers = [fixture({ ready: 'ipc' })];
  expect((await phase(await start(), 'failed')).error).toContain('运行方式');
});
it.each(['http', 'exit'] as const)('kills a hung %s process and cleans up', async (ready) => {
  options.providers = [
    fixture(
      { ready, timeoutMs: 200 },
      { ...detection, kind: ready === 'exit' ? 'python' : 'fastapi', web: ready === 'http' },
    ),
  ];
  put(detection.entry, 'setInterval(()=>{},1000)');
  const id = await start();
  expect((await phase(id, 'failed')).error).toContain('超时');
  await manager.stop(id);
  expect(existsSync(homes[0])).toBe(false);
});
it.each([0, 9])('preserves sanitized, bounded output and exit code %i', async (code) => {
  options.providers = [fixture({ ready: 'exit' }, { ...detection, kind: 'python', web: false })];
  put(
    detection.entry,
    `
   console.log('line\\n'.repeat(90));
   console.log('a'.repeat(8192));
   console.log('-----BEGIN PRIVATE KEY-----\\nprivate-value\\n-----END PRIVATE KEY-----');
   console.log('https://user:private-value@example.invalid/test?q=private-value');
   console.log(JSON.stringify({api_key:'private-value'}));
   console.log('Authorization: Bearer private-value');
   process.stdout.write('to');
   setTimeout(()=>{console.log('ken=private-value');console.log('end');process.exitCode=${code}},30);`,
  );
  const id = await start();
  const result = await phase(id, code === 0 ? 'exited' : 'failed');
  expect(result.exitCode).toBe(code);
  expect(() => manager.webEndpoint(id)).toThrow();
  expect(result.logs).toContain('end');
  expect(result.logs.length).toBeLessThanOrEqual(80);
  expect(result.logs.every((l) => l.length <= 600)).toBe(true);
  expect(result.logs.join('')).not.toContain('private-value');
  result.logs.push('modified');
  expect(manager.status(id).logs).not.toContain('modified');
});
it('runs a desktop process without exposing an HTTP endpoint and cleans up on stop', async () => {
  options.providers = [fixture({ ready: 'process' }, { ...detection, kind: 'electron', web: false })];
  put(detection.entry, 'setInterval(()=>{},500)');
  const id = await start();
  expect((await phase(id, 'running')).web).toBe(false);
  expect(() => manager.webEndpoint(id)).toThrow();
  await manager.stop(id);
  expect(manager.status(id).phase).toBe('stopped');
});
it('launches only a fixed Node entry with the allocated port', async () => {
  options.providers = [webProvider];
  manifest();
  put('server.js', service);
  const id = await start();
  const state = await phase(id, 'running');
  expect(state.command).toContain('server.js');
  expect((await fetch(manager.webEndpoint(id).url)).status).toBe(404);
  expect(() => manager.webEndpoint(id, true)).toThrow('文档');
});
it.each(['.listen(0)', ".listen(+process.env.PORT, '0.0.0.0')"])(
  'blocks unsupported Node listen arguments %s',
  async (listen) => {
    options.providers = [webProvider];
    manifest();
    put('server.js', "require('node:http').createServer()" + listen);
    const state = await phase(await start(), 'failed');
    expect(state.logs.join('')).toContain('assigned 127.0.0.1');
  },
);
it('refuses arbitrary commands and unavailable Next dependencies', async () => {
  options.providers = [webProvider];
  manifest('node server.js && echo no');
  expect(await manager.detect({ dir: root })).toEqual([]);
  manifest('next dev --hostname 0.0.0.0', { next: '16' });
  expect((await manager.detect({ dir: root }))[0].unavailable).toContain('自定义命令');
  manifest('next dev', { next: '16' });
  put('node_modules/next/dist/bin/next', service);
  expect((await manager.detect({ dir: root }))[0].unavailable).toContain('依赖');
});

it('runs a Next CLI fixture on the allocated loopback origin with fixed flags and offline settings', async () => {
  options.providers = [webProvider];
  manifest('next dev --webpack', { next: '16' });
  put('node_modules/next/dist/bin/next', service);
  put('node_modules/next/package.json', '{"name":"next","version":"16.3.5"}');
  put(nextCompiler(), 'fixture');
  const id = await start();
  const { port } = await phase(id, 'running');
  const endpoint = manager.webEndpoint(id);
  const { env, ipc, args } = await (await fetch(endpoint.url)).json();
  expect(endpoint.kind).toBe('next');
  expect(args).toEqual(['dev', '--webpack', '--hostname', '127.0.0.1', '--port', String(port)]);
  expect(env).toMatchObject({ NEXT_TELEMETRY_DISABLED: '1', CI: '1', npm_config_offline: 'true' });
  expect(ipc).toBe(false);
});
it('rechecks the selected root after consent', async () => {
  options.confirm = async () => {
    options.root = async () => dirname(root);
    return true;
  };
  const state = await phase(await start(), 'failed');
  expect(state.error).toContain('变化');
  expect(state.startedAt).toBeUndefined();
});
it('stops during temporary profile setup without racing leftover writes', async () => {
  const provider = fixture();
  let entered!: () => void;
  const preparing = new Promise<void>((done) => {
    entered = done;
  });
  options.providers = [
    {
      ...provider,
      prepare: async (ctx, item) => {
        entered();
        await delay(40);
        put('late', 'ok', ctx.home);
        return provider.prepare(ctx, item);
      },
    },
  ];
  const id = await start();
  await preparing;
  await manager.stop(id);
  expect(homes).toHaveLength(1);
  expect(existsSync(homes[0])).toBe(false);
  expect(manager.status(id).phase).toBe('stopped');
});
it('restricts evaluation to the isolated Next page and preserves the other page policies', () => {
  expect(devPolicy(51200)).not.toContain('unsafe-eval');
  expect(devPolicy(51200, true)).toContain("script-src 'self' 'unsafe-inline' 'unsafe-eval'");
  for (const next of [true, false]) {
    expect(devPolicy(51200, next)).toContain("connect-src 'self' ws://127.0.0.1:51200");
    expect(devPolicy(51200, next)).toContain("frame-src 'none'");
  }
});
it('rejects a stale request and an unavailable adapter without opening a prompt', async () => {
  options.confirm = vi.fn(async () => true);
  const id = (await manager.start({ dir: root, kind: detection.kind, fingerprint: 'stale' })).id;
  expect((await phase(id, 'failed')).error).toContain('变化');
  options.providers = [fixture({}, { ...detection, unavailable: '依赖缺失' })];
  const unavailable = (await manager.start({ dir: root, kind: detection.kind, fingerprint: detection.fingerprint })).id;
  expect((await phase(unavailable, 'failed')).error).toContain('依赖缺失');
  expect(options.confirm).not.toHaveBeenCalled();
});
it('returns the same readiness result to concurrent callers and aborts in-flight HTTP checks', async () => {
  put(detection.entry, 'setInterval(()=>{},1000)');
  const id = await start();
  const results = Promise.allSettled([manager.waitForWeb(id), manager.waitForWeb(id)]);
  await phase(id, 'starting');
  await manager.dispose();
  expect((await results).map((r) => r.status)).toEqual(['rejected', 'rejected']);
  expect(manager.status(id).phase).toBe('stopped');
});
it('reports a failed spawn without waiting for the startup deadline', async () => {
  options.providers = [fixture({ executable: join(root, 'not-installed') })];
  const id = await start();
  const state = await phase(id, 'failed');
  expect(state.error).toContain('ENOENT');
  await manager.stop(id);
  expect(existsSync(homes[0])).toBe(false);
});
