// macOS CI smoke test. Use the production renderer, preload, IPC validation and main process.
import { app, session, dialog } from 'electron';
import { checkDelivery, checkSnapshot } from './centerChecks.mjs';
import { isolatedDesktop } from './isolatedDesktop.mjs';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import assert from 'node:assert/strict';
const profile = process.env.AGENT_HUB_BRIDGE_PROFILE;
const restarted = !!profile && process.argv.includes('--check-restart');
const { projectsDir, agents } = isolatedDesktop({ profile, restarted, review: false });
const cli = `#!/bin/sh
case "$1" in
  --version) echo 'codex-cli 1.0' ;;
  login) echo 'Logged in using fixture' ;;
  exec)
    case " $* " in
      *" --sandbox workspace-write "*)
        case "$PWD" in
          "$HOME"/*) printf '%s\\n' 'bridge fixture' > bridge.txt ;;
          *) exit 45 ;;
        esac
        reply='created bridge.txt' ;;
      *" --output-schema "*) reply='{"reply":"fixture handshake completed","plan":{"goal":"fixture","summary":"create bridge.txt","tasks":[{"id":"write","agent":"codex","type":"backend","title":"create bridge.txt","instructions":"write bridge.txt","dependsOn":[]}]}}' ;;
      *) reply='OK' ;;
    esac
    while [ "$#" -gt 1 ]; do
      if [ "$1" = "-o" ]; then
        printf '%s\\n' "$reply" > "$2"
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
      if (await run('(async()=>Boolean(await (' + expression + ')))()')) return;
      await wait(100);
    }
    throw Error('Timed out: ' + expression);
  };
  win.webContents.once('did-finish-load', async () => {
    try {
      if (restarted) {
        const dir = join(projectsDir, 'sample');
        await until("document.body.innerText.includes('fixture handshake completed')");
        assert.equal(await run("localStorage.getItem('agent-hub-setup')"), 'done');
        assert.equal(await run("localStorage.getItem('agent-hub-last-project')"), dir);
        const { workspace } = await run('agentHub.openProject(' + JSON.stringify(dir) + ')');
        assert.equal(workspace.messages.filter((m) => m.delivery?.outcome === 'reverted').length, 1);
        assert.equal(existsSync(join(dir, 'bridge.txt')), false);
        console.log('PASS cold restart reopened the saved project and preserved the undo');
        clearTimeout(timeout);
        app.exit(0);
        return;
      }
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
      assert.ok(await run('agentHub.gitAvailable()'));
      const sample = await run(
        "agentHub.createProject({name:'sample',initGit:true},{enabledAgents:['codex'],lead:'codex'})",
      );
      assert.equal(sample.path, join(projectsDir, 'sample'));
      const target = JSON.stringify(sample.path);
      const open = () => run('agentHub.openProject(' + target + ')');
      const first = await open();
      assert.equal(first.leadReady, false);
      assert.deepEqual(first.config.effective.enabledAgents, ['codex']);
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
      const confirmed = [];
      dialog.showMessageBox = async (_win, options) => {
        if (!['确认执行与验收', '确认采纳本次改动？', '确认撤销本次改动？'].includes(options.message))
          throw Error('unexpected prompt ' + options.message);
        confirmed.push(options.message);
        return { response: 0 };
      };
      await until("button('执行计划')");
      await run("button('执行计划').click()");
      await until("document.querySelector('button [aria-label=待审阅]') && !button('验收与总结').disabled");
      await run("button('验收与总结').click()");
      await until("button('审阅改动')");
      const file = join(sample.path, 'bridge.txt');
      assert.equal(existsSync(file), false);
      const [record] = await run('agentHub.listRuns(' + target + ')');
      const id = JSON.stringify(record.runId);
      const diff = await run('agentHub.changeList(' + id + ')');
      assert.deepEqual(
        diff.files.map((item) => item.name),
        ['bridge.txt'],
      );
      assert.match((await run('agentHub.filePatch(' + id + ',"bridge.txt")')).text, /bridge fixture/);
      const decide = (action) =>
        run('agentHub.decideReview(' + id + ',' + JSON.stringify(diff.head) + ',' + JSON.stringify(action) + ')');
      await checkDelivery({run,until,open,record,dir:sample.path});
      assert.equal(existsSync(file),false);
      await decide('accept');
      assert.equal(readFileSync(file, 'utf8'), 'bridge fixture\n');
      await decide('undo');
      assert.equal(existsSync(file), false);
      await checkSnapshot({run,record,dir:sample.path});
      assert.equal(confirmed.length, 3);
      const finished = new Promise((resolve) => win.webContents.once('did-finish-load', resolve));
      win.webContents.reload();
      await finished;
      await until("document.body.innerText.includes('fixture handshake completed')");
      assert.equal(
        (await open()).workspace.messages.some((m) => m.delivery?.outcome === 'reverted'),
        true,
      );
      const prior = (await open()).workspace;
      for (const method of ['startDevPage', 'devPageStatus', 'capturePage', 'controlTask']) {
        assert.equal(await run('typeof agentHub.' + method), 'function');
      }
      writeFileSync(join(sample.path, 'index.html'), '<!doctype html><h1>preview fixture</h1>');
      await until("document.querySelector('button[title^=预览项目]')");
      await run("document.querySelector('button[title^=预览项目]').click()");
      await until("document.querySelector('button[title^=截图附到]')");
      await run("document.querySelector('button[title^=截图附到]').click()");
      await until("!document.querySelector('dialog[open]') && document.querySelector('button[title^=移除][title$=png]')");
      const afterShot = (await open()).workspace;
      assert.equal(afterShot.conversationId, prior.conversationId);
      assert.equal(afterShot.messages.length, prior.messages.length);
      assert.equal(afterShot.activity, 'idle');
      console.log('PASS real preview capture attached to the active draft without sending');
      session.defaultSession.flushStorageData();
      console.log('PASS real IPC plan, isolated edit, diff, acceptance, undo, reload');
      clearTimeout(timeout);
      app.exit(0);
    } catch (error) {
      console.error(error, await run('document.body.innerText.slice(0,1100)').catch(() => null));
      app.exit(1);
    }
  });
});
await import('../dist-electron/main.mjs');
