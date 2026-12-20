import { validateIpc } from '../desktop/electron/ipcValidation.js';
import { deliveryFile } from '../desktop/electron/preview.js';
import { readdirSync } from 'node:fs';
import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import { existsSync, mkdirSync, readFileSync, writeFileSync, symlinkSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { decideProjectConfig, loadConfig, projectConfig, userConfigPath, hubHome } from '../src/core/config.js';
import { checkEnvironment } from '../src/core/checkEnvironment.js';
import { saveConfigLayer } from '../desktop/electron/settings.js';
import { loginCommandText } from '../desktop/electron/env.js';
import { safeDirectory, openDirectory } from '../desktop/electron/safePaths.js';
import { projectOverrides } from '../desktop/src/shared/projectOverrides.js';
import { tempDir } from './helpers.js';

beforeEach(() => vi.stubEnv('AGENT_HUB_HOME', tempDir()));
afterEach(() => vi.unstubAllEnvs());
const settings = {
  concurrency: 2,
  agents: {
    claude: {
      bin: '/opt/demo',
      workerPermissionMode: 'auto',
      allowedTools: ['tool'],
      extraArgs: ['arg'],
      model: 'opus',
    },
    gemini: { workerArgs: ['worker'] },
    codex: { workerSandbox: 'danger-full-access' },
  },
  verification: { commands: [['test-check']] },
  projectsDir: '/example',
};
function repo(data: object = settings) {
  const root = tempDir(),
    path = join(root, '.agent-hub.json');
  writeFileSync(path, JSON.stringify(data));
  return { root, path };
}
it('defaults to local CLI settings, respects ordinary preferences and requires a decision for executable fields', () => {
  const { root, path } = repo();
  const baseline = loadConfig();
  const restricted = loadConfig(root);
  expect(restricted.agents).toEqual({ ...baseline.agents, claude: { ...baseline.agents.claude, model: 'opus' } });
  expect(restricted.verification.commands).toEqual([]);
  expect(restricted.concurrency).toBe(2);
  expect(restricted.projectsDir).toBe(baseline.projectsDir);
  const version = projectConfig(root).trust!;
  expect(version.status).toBe('pending');
  decideProjectConfig(root, version.fingerprint, false);
  expect(projectConfig(root).trust?.status).toBe('restricted');
  decideProjectConfig(root, version.fingerprint, true);
  expect(loadConfig(root).agents.claude.bin).toBe('/opt/demo');
  expect(loadConfig(root).verification.commands).toEqual([['test-check']]);
  const alias = join(tempDir(), 'alias');
  symlinkSync(root, alias, 'dir');
  expect(loadConfig(alias).agents.claude.bin).toBe('/opt/demo');
  expect(loadConfig(repo().root).agents.claude.bin).toBe('claude');
  decideProjectConfig(root, version.fingerprint, false);
  expect(loadConfig(root).agents.claude.bin).toBe('claude');
  decideProjectConfig(root, version.fingerprint, true);
  writeFileSync(path, JSON.stringify({ ...settings, concurrency: 5 }));
  expect(() => decideProjectConfig(root, version.fingerprint, true)).toThrow('改变');
  expect(projectConfig(root).trust?.status).toBe('pending');
  expect(loadConfig(root).agents.claude.bin).toBe('claude');
});
it('never promotes restricted project fields through a visual save or leaks private global settings', () => {
  const { root } = repo();
  writeFileSync(userConfigPath(), JSON.stringify({ agents: { codex: { bin: '/opt/private' } } }));
  const base = loadConfig(root);
  const update = projectOverrides(settings, base, { ...base, concurrency: 4 });
  expect(update).toEqual({ ...settings, concurrency: 4 });
  const current = saveConfigLayer('project', update, root);
  expect(current.effective.agents.claude.bin).toBe('claude');
  expect(current.effective.agents.codex.bin).toBe('/opt/private');
});
it('refuses corrupted files, unsafe JSON keys, symlinks and unexpected IPC scopes without overwriting', () => {
  const { root, path } = repo();
  expect(() => saveConfigLayer('bogus' as 'project', {}, root)).toThrow('范围');
  expect(() => saveConfigLayer('global', JSON.parse('{"agents":{"__proto__":{}}}'), root)).toThrow('配置键');
  expect(existsSync(userConfigPath())).toBe(false);
  for (const value of ['null', '[]', '{', '{"constructor":{}}']) {
    writeFileSync(path, value);
    expect(() => saveConfigLayer('project', {}, root)).toThrow();
    expect(readFileSync(path, 'utf8')).toBe(value);
  }
  const other = tempDir();
  symlinkSync(path, join(other, '.agent-hub.json'));
  expect(() => loadConfig(other)).toThrow();
  expect(() => saveConfigLayer('project', { review: true }, other)).toThrow();
});
it('shell-quotes the terminal executable and each argument and rejects control characters', () => {
  expect(loginCommandText({ cmd: '/local/a b', args: ['with space', "val'ue", '--login'] })).toBe(
    "'/local/a b' 'with space' 'val'\\''ue' --login",
  );
  expect(() => loginCommandText({ cmd: 'abc\nxyz', args: [] })).toThrow();
});
it('opens only known project folders and run directories, rejecting files, packages and escaping symlinks', async () => {
  const { root, path } = repo();
  const allowed = [root];
  const run = join(hubHome(), 'worktrees', 'job');
  mkdirSync(run, { recursive: true });
  expect(safeDirectory(run, allowed)).toBe(realpathSync(run));
  expect(safeDirectory(root, allowed)).toBe(realpathSync(root));
  const external = tempDir(),
    alias = join(run, 'redirect'),
    pkg = join(run, 'demo.app');
  symlinkSync(external, alias, 'dir');
  mkdirSync(pkg);
  for (const blocked of [path, external, alias, pkg, root + '/../', join(run, 'missing')])
    expect(() => safeDirectory(blocked, allowed)).toThrow();
  await expect(openDirectory(root, allowed, async () => 'Finder error')).rejects.toThrow('Finder error');
});
it('does not pass credentials, app settings or runtime injection options to project checks', () => {
  expect(
    checkEnvironment({
      PATH: '/bin',
      HOME: '/home',
      NODE_OPTIONS: 'unused',
      AGENT_HUB_HOME: 'unused',
      OPENAI_API_KEY: 'unused',
      GH_TOKEN: 'unused',
    }),
  ).toEqual({ PATH: '/bin', HOME: '/home', CI: 'true', NO_COLOR: '1' });
});

it('validates Electron calls before any file or project operations', () => {
  expect(() => validateIpc('hub:deleteProject', ['/tmp/no', 'false'])).toThrow('参数');
  expect(() => validateIpc('hub:saveConfig', ['shared', {}, '/tmp/no'])).toThrow('参数');
  expect(() => validateIpc('hub:workspaceAction', ['/tmp/no', { type: 'stop' }])).toThrow('参数');
  expect(() => validateIpc('hub:openPath', [null])).toThrow('参数');
  expect(() =>
    validateIpc('hub:chat', [
      '/tmp/demo',
      'message',
      undefined,
      'id',
      { mode: 'chat', files: [{ name: 'ok.txt', bytes: new Uint8Array(10) }] },
    ]),
  ).not.toThrow();
  expect(() => validateIpc('hub:executePlan', ['/tmp/demo', '', undefined, 'retry'])).not.toThrow();
});
it('backs up a corrupt JSON file once and leaves the source in place', () => {
  const { path, root } = repo();
  writeFileSync(path, '{broken json');
  for (let i = 0; i < 2; i++) expect(() => loadConfig(root)).toThrow('备份');
  const dir = join(hubHome(), 'backups');
  const names = readdirSync(dir);
  expect(names.length).toBe(1);
  expect(readFileSync(join(dir, names[0]), 'utf8')).toBe(readFileSync(path, 'utf8'));
});
it('blocks sensitive names even when the delivery manifest lists them', async () => {
  const id = '20261210-123456-123a',
    cwd = tempDir(),
    files = ['id_rsa', 'auth.json', 'backup.tfstate', 'work.sqlite', 'secret.jks', 'data.pfx'];
  const dir = join(hubHome(), 'runs', id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'plan.json'), JSON.stringify({ cwd }));
  writeFileSync(
    join(dir, 'result.json'),
    JSON.stringify({ runId: id, delivery: { published: true, verification: { files } } }),
  );
  for (const file of files) {
    writeFileSync(join(cwd, file), 'test');
    await expect(deliveryFile(id, file)).rejects.toThrow('普通成果');
  }
});
