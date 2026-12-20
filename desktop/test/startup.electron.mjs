// macOS CI smoke test. Use the production renderer, preload, IPC validation and main process.
import { app, session } from 'electron';
import { mkdtempSync, realpathSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as wait } from 'node:timers/promises';
import assert from 'node:assert/strict';
const home = realpathSync(mkdtempSync(join(tmpdir(), 'hub-bridge-')));
const data = join(home, 'data');
const projectsDir = join(home, 'projects');
mkdirSync(data);
for (const key of Object.keys(process.env)) {
  if (!['PATH', 'TMPDIR', 'LANG', 'LC_ALL'].includes(key)) delete process.env[key];
}
Object.assign(process.env, {
  HOME: home,
  AGENT_HUB_HOME: data,
  npm_config_offline: 'true',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_COMMITTER_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_EMAIL: 'test@example.invalid',
});
app.setPath('home', home);
app.setPath('userData', home);
app.commandLine.appendSwitch('disable-background-networking');
app.on('ready', () => {
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_, cb) =>
    cb({ cancel: true }),
  );
});
globalThis.fetch = async () => {
  throw Error('no network in startup tests');
};
const agents = Object.fromEntries(
  ['claude', 'codex', 'gemini', 'kimi', 'dsh'].map((id) => [id, { bin: join(home, id) }]),
);
writeFileSync(join(data, 'config.json'), JSON.stringify({ agents, projectsDir }));
const cli = `#!/bin/sh
case "$1" in
  --version) echo 'codex-cli 1.0' ;;
  login) echo 'Logged in using fixture' ;;
  exec)
    while [ "$#" -gt 1 ]; do
      if [ "$1" = "-o" ]; then
        printf '%s\n' '{"reply":"fixture handshake completed","plan":null}' > "$2"
        exit 0
      fi
      shift
    done
    exit 1 ;;
  *) exit 1 ;;
esac
`;
const timeout = setTimeout(() => {
  console.error('window startup timed out');
  app.exit(1);
}, 75000);
app.once('browser-window-created', (_, win) => {
  win.hide();
  const run = (expression) => win.webContents.executeJavaScript(expression);
  const until = async (expression) => {
    for (let i = 0; i < 180; i++) {
      if (await run('Boolean(' + expression + ')')) return;
      await wait(100);
    }
    throw Error('Timed out: ' + expression);
  };
  win.webContents.once('did-finish-load', async () => {
    try {
      await until("document.querySelector('#setup-title')");
      assert.equal(await run('typeof window.require'), 'undefined');
      assert.equal(await run('typeof agentHub.openProject'), 'function');
      assert.equal(await run('Object.isFrozen(agentHub)'), true);
      const accounts = await run('agentHub.detectAgents(false)');
      assert.ok(accounts.some((s) => s.id === 'ollama' && !s.loginCommandText));
      for (const id of ['compatible', 'qwen', 'minimax', 'glm', 'grok', 'doubao']) {
        const snapshot = await run('agentHub.testAgent(' + JSON.stringify(id) + ')');
        assert.equal(snapshot.auth, 'missing');
        assert.equal(snapshot.loginCommandText, '');
      }
      const sample = await run("agentHub.createProject({name:'sample',initGit:false})");
      assert.equal(sample.path, join(projectsDir, 'sample'));
      const target = JSON.stringify(sample.path);
      const open = () => run('agentHub.openProject(' + target + ')');
      assert.equal((await open()).leadReady, false);
      writeFileSync(agents.codex.bin, cli, { mode: 0o700 });
      await run("localStorage.setItem('agent-hub-last-project'," + target + ')');
      const reloaded = new Promise((resolve) => win.webContents.once('did-finish-load', resolve));
      win.webContents.reload();
      await reloaded;
      await until("document.querySelector('#setup-title')");
      await run(
        "window.button=t=>[...document.querySelectorAll('button')].find(b=>b.innerText.startsWith(t));button('稍后设置').click()",
      );
      await until("button('测试连接 (Ping)')");
      assert.equal(await run("localStorage.getItem('agent-hub-setup')"), 'pending');
      await run("button('测试连接 (Ping)').click()");
      await until("localStorage.getItem('agent-hub-setup')==='done'");
      assert.deepEqual(JSON.parse(await run("localStorage.getItem('agent-hub-quota-providers')")), ['codex']);
      await run("button('对话').click()");
      await until("document.querySelector('textarea:not(:disabled)')");
      await run(
        "const box=document.querySelector('textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(box,'first message');box.dispatchEvent(new Event('input',{bubbles:true}))",
      );
      await until("document.querySelector('button[aria-label=发送]:not(:disabled)')");
      await run("document.querySelector('button[aria-label=发送]').click()");
      await until("document.body.innerText.includes('fixture handshake completed')");
      console.log('PASS production preload and IPC, no CLI, 6 API slots, create, reload, defer, test, first reply');
      clearTimeout(timeout);
      app.exit(0);
    } catch (error) {
      console.error(error, await run('document.body.innerText.slice(0,900)').catch(() => null));
      app.exit(1);
    }
  });
});
app.once('quit', () => rmSync(home, { recursive: true, force: true }));
await import('../dist-electron/main.mjs');
