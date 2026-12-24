// Exercise the production renderer, bridge, permissions, CLI adapter and review path offline.
import { app, dialog } from 'electron';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { isolatedDesktop } from './isolatedDesktop.mjs';

const { data, projectsDir, agents } = isolatedDesktop({ review: false });
const config = join(data, 'config.json');
writeFileSync(
  config,
  JSON.stringify({
    ...JSON.parse(readFileSync(config, 'utf8')),
    lead: 'codex',
    reviewer: 'codex',
    enabledAgents: ['codex'],
  }),
);
const dir = join(projectsDir, 'Ledger');
mkdirSync(dir, { recursive: true });
const git = (...args) => execFileSync('git', args, { cwd: dir });
git('init', '-b', 'main');
writeFileSync(join(dir, 'README.md'), '# Ledger\n');
git('add', '-A');
git('commit', '-m', 'initial');
const native = '0197ea63-4dc7-7b61-9480-f1370d996a80';
const calls = join(data, 'calls');
writeFileSync(
  agents.codex.bin,
  `#!/bin/sh
case "$1" in
 --version) echo 'codex-cli 0.179.0'; exit 0 ;;
 login) echo 'Logged in with fixture'; exit 0 ;;
 exec) ;;
 *) exit 1 ;;
esac
echo "$PWD" >> "$AGENT_HUB_HOME/calls"
echo '{"type":"thread.started","thread_id":"${native}"}'
case "$*" in
 *"resume ${native}"*)
  [ -f summary.md ] || exit 2
  echo '净收入 = 本月收入 - 本月支出' > balance.md
  summary='已在上次成果上补充净收入计算说明。' ;;
 *)
  [ ! -f summary.md ] || exit 3
  echo '# 每月收支汇总' > summary.md
  summary='已添加每月收支汇总说明。' ;;
esac
while [ "$1" != "-o" ] && [ "$#" -gt 0 ]; do shift; done
echo "$summary" > "$2"
echo '{"type":"turn.completed","usage":{"input_tokens":18,"output_tokens":8}}'
`,
  { mode: 0o755 },
);
const approvals = [];
dialog.showMessageBox = async (...args) => {
  const { buttons, message } = args.at(-1);
  approvals.push(message);
  if (buttons[1] === '确认执行' || buttons[1] === '允许这一次') return { response: 1 };
  if (buttons[0] === '采纳改动' || buttons[0] === '撤销改动') return { response: 0 };
  throw Error('Unexpected confirmation ' + message);
};
const timer = setTimeout(() => app.exit(1), 90000);
app.once('browser-window-created', (_, win) => {
  const js = (code) => win.webContents.executeJavaScript(code);
  const until = async (condition) => {
    for (let i = 0; i < 750; i++) {
      if (await js(condition)) return;
      await wait(30);
    }
    throw Error('Timeout ' + condition);
  };
  const click = async (label) => {
    const query =
      '[...document.querySelectorAll("button")].find(b=>!b.disabled && b.offsetWidth && b.innerText.trim()===' +
      JSON.stringify(label) +
      ')';
    await until('Boolean(' + query + ')');
    await js(query + '.click()');
  };
  const input = async (value, selector = 'textarea[aria-label=工作草稿]') => {
    await until('!!document.querySelector(' + JSON.stringify(selector) + ')');
    await js(`(()=>{const el=document.querySelector(${JSON.stringify(selector)});
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(el,${JSON.stringify(value)});
      el.dispatchEvent(new Event('input',{bubbles:true}))})()`);
  };
  const capture = async (name, theme) => {
    const folder = process.argv[2];
    if (!folder) return;
    mkdirSync(folder, { recursive: true });
    if ((await js('document.documentElement.dataset.theme')) !== theme) {
      await js("document.querySelector('button[title^=切换到][title$=模式]').click()");
      await until('document.documentElement.dataset.theme===' + JSON.stringify(theme));
    }
    await wait(300);
    const shot = await win.webContents.capturePage();
    assert.ok(!shot.isEmpty());
    writeFileSync(join(folder, name + '.png'), shot.toPNG());
  };
  const visible = (text) => 'document.body.innerText.includes(' + JSON.stringify(text) + ')';
  win.webContents.once('did-finish-load', async () => {
    try {
      await until(visible('独立问问'));
      await js('window.fixtureDir=' + JSON.stringify(dir));

      win.setSize(980, 640);
      win.showInactive();
      await click('工作会话');
      const pick = 'document.querySelector(\'button[aria-label^="选择 Codex"]\')';
      await until('!!' + pick);
      await js(pick + '.click()');
      const list = "agentHub.workSessions(fixtureDir,{type:'list'})";
      const rounds = () => js(list + '.then(s=>s.sessions[0].rounds)');
      const done = async (n) => {
        await until(list + '.then(s=>s.sessions[0].rounds.length===' + n + ' && !!s.sessions[0].rounds.at(-1)?.ended)');
        const result = await rounds();
        assert.ok(!JSON.stringify(result).includes(native));
        const latest = result.at(-1);
        assert.equal(latest.phase, 'pending', latest.message);
        assert.equal(latest.calls, 1);
        assert.deepEqual(await js('agentHub.currentWork()'), {});
        return latest;
      };
      await input('给记账项目加一份每月收支汇总说明');
      await click('开始工作');
      const first = await done(1);
      assert.equal(first.continuity, 'new');
      await until(visible('已添加每月收支汇总说明'));
      await capture('work-light', 'light');
      assert.ok(!existsSync(join(dir, 'summary.md')));
      console.log('PASS approved work created a pending candidate with an opaque native binding');
      await new Promise((resolve) => {
        win.webContents.once('did-finish-load', resolve);
        win.webContents.reload();
      });
      console.log('PASS reloaded window');
      await js('window.fixtureDir=' + JSON.stringify(dir));
      await click('工作会话');
      await until(visible('已添加每月收支汇总说明'));
      await input('再加一份净收入的计算说明，保留之前的内容');
      await click('继续修改');
      const second = await done(2);
      assert.equal(second.continuity, 'verified');
      assert.equal(second.from, first.head);
      const [one, two, ...extra] = readFileSync(calls, 'utf8').trim().split('\n');
      assert.equal(one, two);
      assert.notEqual(one, dir);
      assert.equal(extra.length, 0);
      assert.ok(!existsSync(join(dir, 'balance.md')));
      await until(visible('补充净收入计算说明'));
      await capture('work-dark', 'dark');
      const changes = await js('agentHub.changeList(' + JSON.stringify(second.id) + ')');
      assert.deepEqual(changes.files.map((f) => f.name).sort(), ['balance.md', 'summary.md']);
      console.log('PASS reloaded renderer resumed exact CLI ID on same worktree with cumulative diff');
      await js(
        '[...document.querySelectorAll("button")].filter(b=>b.innerText.trim()==="查看差异与审阅").at(-1).click()',
      );
      await until(visible('审阅改动'));
      await click('审阅改动');
      await until(visible('balance.md'));
      await capture('work-review', 'dark');
      const decide = (action) =>
        js('agentHub.decideReview(' + [second.id, second.head, action].map((v) => JSON.stringify(v)).join(',') + ')');
      await decide('accept');
      assert.ok(existsSync(join(dir, 'summary.md')) && existsSync(join(dir, 'balance.md')));
      await decide('undo');
      assert.ok(!existsSync(join(dir, 'summary.md')) && !existsSync(join(dir, 'balance.md')));
      assert.equal(approvals.filter((t) => t.includes('独立工作')).length, 2);
      console.log('PASS full review, explicit acceptance and undo');
      await until(list + ".then(s=>s.sessions[0].rounds.at(-1)?.phase==='reverted')");
      await wait(450);
      clearTimeout(timer);
      app.exit(0);
    } catch (error) {
      console.error(error, await js('document.body.innerText.slice(-1100)').catch(() => null));
      app.exit(1);
    }
  });
});
await import('../dist-electron/main.mjs');
