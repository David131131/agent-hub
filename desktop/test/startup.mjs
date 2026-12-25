// Run after desktop:build on macOS. Only the native window is simulated.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { existsSync, readFileSync, mkdtempSync, mkdirSync, realpathSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, handlers, sender } from './electron-stub.mjs';

const main = resolve('desktop/dist-electron/main.mjs');
assert.ok(existsSync(main), '请在仓库根目录先运行 npm run desktop:build');
assert.equal(process.platform, 'darwin', '这份桌面外壳模拟针对 macOS');
const root = realpathSync(mkdtempSync(join(tmpdir(), 'agent-hub-smoke-')));
const data = join(root, 'data');
const projectsDir = join(root, 'projects');
const agents = Object.fromEntries(
  ['claude', 'codex', 'gemini', 'kimi', 'dsh'].map((id) => [id, { bin: join(root, 'no-cli-' + id) }]),
);
for (const key of Object.keys(process.env)) {
  if (!['PATH', 'TMPDIR', 'LANG', 'LC_ALL'].includes(key)) delete process.env[key];
}
Object.assign(process.env, { HOME: root, AGENT_HUB_HOME: data, npm_config_offline: 'true' });
globalThis.fetch = async () => {
  throw Error('测试禁止使用外部连接');
};
mkdirSync(data);
writeFileSync(join(data, 'config.json'), JSON.stringify({ agents, projectsDir }));
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'electron') {
      return { shortCircuit: true, url: new URL('./electron-stub.mjs', import.meta.url).href };
    }
    return nextResolve(specifier, context);
  },
});
const services = ['compatible', 'qwen', 'minimax', 'glm', 'grok', 'doubao'];
const invoke = (name, ...args) => handlers.get('hub:' + name)({ sender, senderFrame: sender.mainFrame }, ...args);
const check = async (name, test) => {
  try {
    await test();
    console.log('PASS', name);
  } catch (err) {
    process.exitCode = 1;
    console.error('FAIL', name, err.message);
  }
};
try {
  await import(pathToFileURL(main).href);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal((await invoke('getMeta')).projectsDir, projectsDir);
  assert.equal((await invoke('listProjects')).length, 0);
  await check('首次检测返回 CLI、本地模型和自定义接口', async () => {
    const statuses = await invoke('detectAgents', false, undefined);
    for (const id of [...Object.keys(agents), 'ollama', 'lmstudio', ...services]) {
      const item = statuses.find((s) => s.id === id);
      assert.ok(item, '缺少 ' + id);
      assert.notEqual(item.auth, 'ok');
      if (!agents[id]) assert.equal(item.loginCommandText, '');
      else assert.ok(item.loginCommandText);
    }
  });
  await check('未登录也可以新建并进入项目', async () => {
    const p = await invoke('createProject', { name: 'sample', initGit: false });
    const result = await invoke('openProject', p.path);
    assert.equal(result.project.path, p.path);
    const overview = await invoke('projectOverview');
    assert.deepEqual(overview.runs, []);
    assert.deepEqual(
      overview.projects.map((item) => item.path),
      [p.path],
    );
    assert.equal(result.leadReady, false);
  });
  await check('没有 API 配置时返回未连接状态', async () => {
    for (const id of services) {
      const status = await invoke('testAgent', id, undefined);
      assert.equal(status.id, id);
      assert.equal(status.loginCommandText, '');
      assert.notEqual(status.auth, 'ok');
    }
  });
  await check('单个 CLI 可用时，实际测试与免调用检测分开', async () => {
    writeFileSync(
      agents.codex.bin,
      `#!/bin/sh
case "$1" in
  --version) echo 'codex-cli 1.0' ;;
  login) echo 'Logged in using fixture' ;;
  exec)
    cat >/dev/null
    while [ "$#" -gt 1 ]; do
      if [ "$1" = "-o" ]; then echo 'OK' > "$2"; exit 0; fi
      shift
    done
    exit 1 ;;
  *) exit 1 ;;
esac
`,
      { mode: 0o700 },
    );
    const detected = await invoke('detectAgents', false);
    const codex = detected.find((s) => s.id === 'codex');
    assert.equal(codex.auth, 'ok');
    assert.ok(!codex.pingPassed);
    const tested = await invoke('detectAgents', true);
    assert.deepEqual(
      tested.filter((s) => s.pingPassed).map((s) => s.id),
      ['codex'],
    );
    assert.ok((await invoke('openProject', join(projectsDir, 'sample'))).leadReady);
  });
  await check('全局关闭后不检测、不测试、不查额度，重新开启不改项目团队', async () => {
    const path = join(projectsDir, 'sample');
    const before = (await invoke('openProject', path)).config.effective;
    const changes = [];
    const original = sender.send;
    sender.send = (topic,...args) => { if (topic === 'hub:connectionChange') changes.push(args); };
    try {
      assert.ok((await invoke('connectionAction','codex','disable')).ok);
      assert.equal((await invoke('openProject',path)).leadReady,false);
      assert.equal((await invoke('detectAgents',true,path)).find(s=>s.id==='codex').disabled,true);
      await assert.rejects(invoke('testAgent','codex',path),/已关闭/);
      assert.deepEqual(await invoke('getQuotas', true, path, ['codex']), []);
      assert.equal((await invoke('connectionAction','codex','inspect')).status.auth,'ok');
      assert.equal(await invoke('connectionProgress','codex'),null);
      await assert.rejects(invoke('connectionAction','codex@person','enable'), /参数/);
      assert.ok((await invoke('connectionAction','codex','enable')).ok);
      const restored = await invoke('openProject',path);
      assert.equal(restored.leadReady,true);
      assert.deepEqual(restored.config.effective,before);
      assert.deepEqual(changes,[['codex',true],['codex',false]]);
      assert.equal((await invoke('testAgent','codex',path)).pingTarget,'codex');
    } finally { sender.send = original; }
  });
  await check('Git 初始化中断后允许原目录续建一次，保留用户内容与团队', async () => {
    const previousPath = process.env.PATH;
    writeFileSync(join(root, 'git'), '#!/bin/sh\n[ "$1" = "--version" ] || exit 13\necho "git version 2.43.0"\n', {
      mode: 0o700,
    });
    process.env.PATH = root + ':' + previousPath;
    const team = { lead: 'codex', enabledAgents: ['codex'] };
    try {
      const partial = await invoke('createProject', { name: 'partial', initGit: true, context: 'note' }, team);
      assert.match(partial.setupError, /Git/);
      assert.equal(partial.path, join(projectsDir, 'partial'));
      const note = join(partial.path, 'PROJECT.md');
      assert.match(readFileSync(note, 'utf8'), /note/);
      writeFileSync(note, 'user content');
      const input = { name: 'partial', existingDir: partial.path, initGit: false };
      const project = await invoke('createProject', input, team);
      assert.equal(project.path, partial.path);
      assert.equal(readFileSync(note, 'utf8'), 'user content');
      await assert.rejects(invoke('createProject', input, team), /保留原团队/);
      assert.deepEqual((await invoke('openProject', project.path)).config.effective.enabledAgents, ['codex']);
    } finally {
      process.env.PATH = previousPath;
    }
  });
} finally {
  app.emit('will-quit');
  rmSync(root, { recursive: true, force: true });
}
