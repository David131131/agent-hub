import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { DevServer, type DevAccess } from '../desktop/electron/devServer.js';
import { devResource, inspectDev, viteEntry } from '../desktop/electron/devPreviewConfig.js';
import { projectPreviews } from '../desktop/electron/projectPreview.js';
import { tempDir } from './helpers.js';

let parent: string, root: string, access: DevAccess, server: DevServer;
const confirm = vi.fn(async () => true);
const failure = vi.fn();
function manifest(framework: string, dev = 'vite') {
  writeFileSync(
    join(root, 'package.json'),
    JSON.stringify({
      dependencies: { [framework]: 'latest' },
      devDependencies: { vite: '^6' },
      scripts: { dev, predev: 'exit 1' },
    }),
  );
}
function install(body: string) {
  const entry = join(root, viteEntry);
  mkdirSync(dirname(entry), { recursive: true });
  writeFileSync(join(dirname(entry), 'package.json'), '{"type":"module"}');
  writeFileSync(entry, body);
}
beforeEach(() => {
  vi.clearAllMocks();
  parent = realpathSync(tempDir('hub-preview-'));
  root = join(parent, 'preview 空格 & demo');
  mkdirSync(root);
  manifest('react');
  access = { root: async () => root, permission: () => 'ask', confirm };
  server = new DevServer(failure);
});
afterEach(() => {
  server.stop();
  vi.unstubAllEnvs();
  rmSync(parent, { recursive: true, force: true });
});

// A real subprocess and TCP listener. No npm install, no external service.
const fakeVite = `
import { createServer as http } from 'node:http';
import { writeFileSync } from 'node:fs';
export async function createServer({server, envFile}) {
  writeFileSync('started', JSON.stringify({server,envFile, env:process.env}));
  console.log('Vite fixture ready');
  console.log('token=private-value');
  const httpServer = http((req,res) => res.end('preview ok'));
  return {
    httpServer, config: {base:'/'},
    listen(port) { return new Promise((resolve)=>httpServer.listen(port,server.host,resolve)); }
  };
}`;

it.each(['react', 'vue'])(
  'detects %s, reports missing dependencies and never runs scripts on scan',
  async (framework) => {
    manifest(framework);
    expect((await projectPreviews(root)).dev?.unavailable).toContain('依赖');
    install(fakeVite);
    const { dev } = await projectPreviews(root);
    expect(dev?.framework.toLowerCase()).toBe(framework);
    expect(dev?.command).toContain('127.0.0.1');
    expect(dev?.unavailable).toBeUndefined();
    expect(existsSync(join(root, 'started'))).toBe(false);
  },
);

it.each(['vite && other', 'vite --host 0.0.0.0', 'node app.js', 'vite; npm install'])(
  'rejects custom dev script %s',
  async (command) => {
    manifest('vue', command);
    install(fakeVite);
    await expect(server.start(access)).rejects.toThrow('自定义脚本');
    expect(confirm).not.toHaveBeenCalled();
  },
);

it('does not start when declined or closed while awaiting consent', async () => {
  install(fakeVite);
  confirm.mockResolvedValueOnce(false);
  await expect(server.start(access)).rejects.toThrow('已取消');
  const pending = new DevServer(failure);
  await expect(
    pending.start({
      ...access,
      confirm: async () => {
        pending.stop();
        return true;
      },
    }),
  ).rejects.toThrow('停止');
  expect(existsSync(join(root, 'started'))).toBe(false);
});

it.each(['identity', 'manifest', 'mode', 'vite config'])(
  'rechecks %s after confirmation and before execution',
  async (change) => {
    install(fakeVite);
    let mode = 'auto';
    await expect(
      server.start({
        ...access,
        permission: () => mode,
        confirm: async () => {
          if (change === 'identity') {
            renameSync(root, root + '-old');
            mkdirSync(root);
            manifest('react');
            install(fakeVite);
          } else if (change === 'manifest') manifest('vue');
          else if (change === 'vite config') writeFileSync(join(root, 'vite.config.ts'), 'export default {}');
          else mode = 'full';
          return true;
        },
      }),
    ).rejects.toThrow('变化');
    expect(existsSync(join(root, 'started'))).toBe(false);
  },
);

it('allows only this exact loopback service and its own HMR socket', () => {
  const origin = 'http://127.0.0.1:51051';
  for (const bad of [
    origin + '/.env',
    origin + '/%2egit/config',
    origin + '/@fs/etc/a',
    origin + '/__open-in-editor?file=x',
    'file:///tmp/secret',
    'http://localhost:51051/',
    origin + '@example.invalid/',
    origin + '1/',
    'http://127.0.0.1:51052/',
  ]) {
    expect(devResource(bad, 51051, false)).toBe(false);
  }
  expect(devResource(origin + '/@vite/client', 51051, false)).toBe(true);
  expect(devResource('ws://127.0.0.1:51051/?token=x', 51051, true)).toBe(true);
  expect(devResource('ws://127.0.0.1:51051/', 51051, false)).toBe(false);
});

it('starts on the chosen port with a private environment, answers HTTP and frees the listener on stop', async () => {
  install(fakeVite);
  vi.stubEnv('AGENT_HUB_API_KEY', 'not-for-project');
  vi.stubEnv('PRIVATE_TOKEN', 'not-for-project');
  vi.stubEnv('NODE_OPTIONS', '--require=/missing.js');
  const { url, port } = await server.start(access);
  expect(confirm).toHaveBeenCalledWith(
    expect.objectContaining({ root, mode: 'ask', command: expect.stringContaining('--port ' + port) }),
  );
  const start = JSON.parse(readFileSync(join(root, 'started'), 'utf8'));
  expect(start.server).toMatchObject({ host: '127.0.0.1', port, strictPort: true, open: false });
  expect(start.envFile).toBe(false);
  expect(JSON.stringify(start.env)).not.toContain('not-for-project');
  expect(start.env.HOME).not.toBe(process.env.HOME);
  expect(await (await fetch(url)).text()).toBe('preview ok');
  expect(server.status.phase).toBe('running');
  expect(server.status.logs.join('')).not.toContain('private-value');
  server.log('a'.repeat(1000) + '\n' + 'line\n'.repeat(200));
  expect(server.status.logs.length).toBeLessThanOrEqual(80);
  server.stop();
  server.stop();
  await vi.waitFor(async () => {
    await expect(fetch(url)).rejects.toThrow();
  });
  expect(failure).not.toHaveBeenCalled();
}, 15000);

it('stops a running server if another project takes its place', async () => {
  install(fakeVite);
  const { url } = await server.start(access);
  renameSync(root, root + '-moved');
  mkdirSync(root);
  await vi.waitFor(() => expect(failure).toHaveBeenCalledTimes(1), { timeout: 4000 });
  await expect(fetch(url)).rejects.toThrow();
}, 10000);

it('preserves startup diagnostics after the process exits', async () => {
  install("console.error('broken preview'); process.exit(9);");
  await expect(server.start(access)).rejects.toThrow('退出');
  expect(server.status.phase).toBe('error');
  expect(server.status.logs).toContain('broken preview');
});
it('rejects a missing project permission before asking to run', async () => {
  install(fakeVite);
  await expect(server.start({ ...access, permission: () => undefined })).rejects.toThrow('权限');
  expect(confirm).not.toHaveBeenCalled();
});

it('blocks launch when Vite is linked from outside the project', async () => {
  const file = join(root, viteEntry);
  mkdirSync(dirname(file), { recursive: true });
  const target = join(parent, 'entry.js');
  writeFileSync(target, fakeVite);
  linkSync(target, file);
  await expect(server.start(access)).rejects.toThrow('依赖');
  expect(confirm).not.toHaveBeenCalled();
});
