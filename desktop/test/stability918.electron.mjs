import { execFileSync } from 'node:child_process';
import { app, dialog } from 'electron';
import { isolatedDesktop } from './isolatedDesktop.mjs';
import { editorActions } from './editorActions.mjs';
import { communityIndex } from './communityIndex.mjs';
import { existsSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import assert from 'node:assert/strict';
app.dock?.hide();
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');
if (process.platform === 'darwin') process.argv.push('--background');

const [profile, action, out] = process.argv.slice(2);
const restarted = action === 'recover';
const { agents, projectsDir, data } = isolatedDesktop({ profile, restarted });
const config = join(data, 'config.json');
writeFileSync(
  config,
  JSON.stringify({
    ...JSON.parse(readFileSync(config)),
    projectsDir,
    lead: 'codex',
    reviewer: 'codex',
    enabledAgents: ['codex', 'gemini', 'claude'],
  }),
);
for (const id of Object.keys(agents))
  writeFileSync(
    agents[id].bin,
    `#!/bin/sh
case "$1" in
 --version) echo '${id === 'codex' ? 'codex-cli 0.179.0' : id === 'gemini' ? 'agy 1.6.4' : '2.1.0'}' ;;
 login|auth) echo 'Logged in with fixture' ;;
 usage|models|app-server) exit 1 ;;
 --profile) test "$2 $3 $# " = "headless --help 3 " || echo unexpected >> "$AGENT_HUB_HOME/calls"; exit 1 ;;
 *) echo '${id}' "$1" >> "$AGENT_HUB_HOME/calls"; exit 1 ;;
esac
`,
    { mode: 0o755 },
  );

const dir = join(projectsDir, 'Orbit');
if (!restarted) {
  mkdirSync(dir, { recursive: true });
  for (const name of ['rules.ts', 'state.ts']) writeFileSync(join(dir, name), '\nexport const count = 1;\n');
  for (const args of [
    ['init', '-q', '-b', 'main'],
    ['add', '.'],
    ['commit', '-qm', 'Start'],
  ])
    execFileSync('git', args, { cwd: dir });
}
app.on('web-contents-created', (_, c) => c.setBackgroundThrottling(false));
const guard = setTimeout(() => {
  console.error('Launch timed out');
  app.exit(1);
}, 56000);
dialog.showMessageBox = async (...args) => ({ response: args.at(-1).cancelId ?? 0 });
dialog.showMessageBoxSync = (...args) => args.at(-1).cancelId ?? 0;
dialog.showErrorBox = (_title, body) => {
  console.error(body);
  app.exit(1);
};
app.once('browser-window-created', (_, win) => {
  assert(!win.isVisible());
  win.setFocusable(false);
  win.setIgnoreMouseEvents(true);
  win.setOpacity(0);
  win.hide();
  win.show = win.showInactive = win.focus = () => {};
  win.isFocused = win.isVisible = () => true;
  win.setContentSize(1440, 870);
  const wc = win.webContents,
    api = editorActions(wc);
  const { js, until, button, click } = api;

  const { get, open, selectLine } = api;
  const nav = (key) =>
    js(`window.dispatchEvent(new KeyboardEvent('keydown',{metaKey:true,key:${JSON.stringify(key)},bubbles:true}))`);
  const shot = async (name) => {
    if (!out) return;
    mkdirSync(out, { recursive: true });
    await wait(200);
    writeFileSync(join(out, name + '.png'), (await wc.capturePage()).toPNG());
  };
  const storage = () => js('window.agentHub.performanceSettings({type:"storage"}).then(r=>r.storage)');
  const cache = communityIndex(profile);
  const inspect = async () => {
    const report = await js('window.agentHub.communityStorage({type:"inspect"})');
    const recovery = report.groups.find((g) => g.group === 'recovery');
    assert.equal(recovery.count, 2);
    assert(!recovery.token);
    assert.doesNotMatch(JSON.stringify(report), /PRIVATE|rules\.ts|state\.ts/);
    return { busy: report.busy, index: report.groups.find((g) => g.group === 'index') };
  };
  const drafts = async (n) => {
    for (let i = 0; i < 90; i++) {
      if ((await storage()).drafts === n) return;
      await wait(55);
    }
    assert.equal((await storage()).drafts, n);
  };
  const inEditor = (text) => until(get('.hub-code .cm-content') + '?.innerText.includes(' + JSON.stringify(text) + ')');
  wc.once('did-finish-load', async () => {
    try {
      await until('!!' + get('[aria-label="设置"]'));
      if (!restarted) {
        assert.deepEqual(await js('window.agentHub.performanceSettings({type:"settings"})'), {
          mode: 'auto',
          recovery: false,
        });
        await button('设置');
        await js(
          `[...document.querySelectorAll('[data-project-tools] button')].find(b=>b.innerText.includes('路由与配置')).click()`,
        );
        await button('性能与存储');
        await click('[data-workspace-mode="economy"]');
        await until(`document.documentElement.dataset.performance==='economy'`);
        await click('[data-editor-recovery]');
        await until('window.agentHub.performanceSettings({type:"settings"}).then(r=>r.recovery)');
        await js(get('[data-workspace-performance]') + '.scrollIntoView({block:"center"})');
        await shot('01-settings');
        await nav('1');
        await button('项目文件');
        for (const [i, name] of ['rules.ts', 'state.ts'].entries()) {
          await open(name);
          await selectLine(0);
          await wc.insertText('// Draft = ' + (i + 20) + ';');
          await inEditor(' = ' + (i + 20) + ';');
        }
        await drafts(2);
        const result = await js('window.agentHub.performanceSettings({type:"clearIndex"})');
        assert.equal(result.storage.bytes, 0);
        assert.equal(result.storage.drafts, 2);
        cache.seed();
        const { busy, index } = await inspect();
        assert(busy && index.count > 0 && !index.token);
        assert(existsSync(cache.index));
        console.log('PASS unsaved edits block the community cleaner before the interruption.');
        assert.equal(readFileSync(join(dir, 'state.ts'), 'utf8'), '\nexport const count = 1;\n');
        console.log('Off by default, local edit copies enabled, two buffers retained after clearing search cache.');
      } else {
        assert.deepEqual(await js('window.agentHub.performanceSettings({type:"settings"})'), {
          mode: 'economy',
          recovery: true,
        });
        await drafts(2);
        // No live buffer after a crash. Even a confirmed cleanup must preserve the two pending recoveries.
        const { busy, index } = await inspect();
        assert(!busy && index?.token && existsSync(cache.index));
        const previous = dialog.showMessageBox;
        let asked = 0;
        try {
          dialog.showMessageBox = async (...args) => {
            const options = args.at(-1);
            assert.match(options.message, /清理本机文件名索引/);
            assert.equal(options.defaultId, 0);
            assert.equal(options.cancelId, 0);
            asked++;
            return { response: 1 };
          };
          const command = JSON.stringify({ type: 'clean', token: index.token });
          const { result } = await js('window.agentHub.communityStorage(' + command + ')');
          assert.equal(asked, 1);
          assert.equal(result.group, 'index');
          assert(result.removed > 0 && !existsSync(cache.index));
          assert.equal(readFileSync(cache.keep, 'utf8'), 'KEEP');
          assert(!(await inspect()).index?.token);
          await drafts(2);
          console.log('PASS confirmed index cleanup after restart preserves both recovery copies.');
        } finally {
          dialog.showMessageBox = previous;
        }
        await button('项目文件');
        await click('[data-recovery-shelf] button');
        await until(get('[data-recovery-shelf]') + '?.innerText.includes("rules.ts")');
        await shot('02-recovery');
        const resume = async (name, value) => {
          const b =
            get('[data-recovery-shelf] [title="' + name + '"]') + '.parentElement.querySelector("button:last-child")';
          await until('!!' + b + '&&!' + b + '.disabled');
          await js(b + '.click()');
          await inEditor(value);
        };
        await resume('state.ts', ' = 21;');
        assert.equal(readFileSync(join(dir, 'state.ts'), 'utf8'), '\nexport const count = 1;\n');
        await button('保存');
        await drafts(1);
        assert.equal(readFileSync(join(dir, 'state.ts'), 'utf8'), '// Draft = 21;\nexport const count = 1;\n');
        await resume('rules.ts', ' = 20;');
        await until('!!' + get('[data-editor-workspace] [role="alert"]'));
        assert.equal(
          await js(
            `[...document.querySelectorAll('[data-editor-workspace] button')].find(b=>b.innerText==='保存').disabled`,
          ),
          true,
        );
        await shot('03-conflict');
        assert.equal(readFileSync(join(dir, 'rules.ts'), 'utf8'), 'export const count = 501;\n');
        console.log('Real process restart, restored only on request, checked write, changed revision blocks save.');
      }
      assert(!existsSync(join(data, 'calls')));
      clearTimeout(guard);
      // Exit without renderer close/discard callbacks, as after an interrupted process.
      app.exit(0);
    } catch (e) {
      console.error(e);
      console.error(await js('document.body.innerText.slice(-570)').catch(() => null));
      await shot('error-' + action);
      app.exit(1);
    }
  });
});
await import('../dist-electron/main.mjs');
