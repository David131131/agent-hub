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
    enabledAgents: ['codex', 'gemini'],
  }),
);
const dir = join(projectsDir, 'ProjectFilter');
mkdirSync(dir, { recursive: true });
const git = (...args) => execFileSync('git', args, { cwd: dir });
git('init', '-b', 'main');
writeFileSync(join(dir, 'README.md'), '# Ledger\n');
git('add', '-A');
git('commit', '-m', 'initial');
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
case "$*" in
 *"回归测试"*)
  thread=0197ea63-4dc7-7b61-9480-f1370d996a81
  echo 'import { visible } from "./filter.js";' > filter.test.js
  echo 'if (!visible(false,true)) throw Error("selection lost");' >> filter.test.js ;;
 *)
  thread=0197ea63-4dc7-7b61-9480-f1370d996a80
  echo 'export const visible = (active,selected) => active || selected;' > filter.js
  echo '<!doctype html><meta charset="utf-8"><h1>我的项目</h1><button>当前选中 · 已完成</button>' > index.html ;;
esac
echo '{"type":"thread.started","thread_id":"'$thread'"}'
while [ "$1" != "-o" ] && [ "$#" -gt 0 ]; do shift; done
echo '已完成分配的修改，等待组合检查。' > "$2"
sleep 1
echo '{"type":"turn.completed","usage":{"input_tokens":18,"output_tokens":8}}'
`,
  { mode: 0o755 },
);
writeFileSync(
  agents.gemini.bin,
  `#!/bin/sh
case "$1" in
  --version) echo 'agy 1.6.3' ;;
  login) [ "$#" = 2 ] && [ "$2" = '--status' ] || exit 3 ;;
  usage) echo '{"status":"success"}' ;;
  -p|--prompt) echo REVIEW_DISPATCHED >> "$AGENT_HUB_HOME/calls"; exit 1 ;;
  *) echo "$1" >> "$AGENT_HUB_HOME/probes"; exit 1 ;;
esac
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
      await until("!!document.querySelector('[data-session-dock]')");
      await js('window.fixtureDir=' + JSON.stringify(dir));

      win.setSize(980, 640);
      win.showInactive();
      await js("document.querySelector('button[aria-label=新建会话]').click()");
      const workChoice="[...document.querySelectorAll('button strong')].find(b=>b.textContent==='工作')?.closest('button')";
      await until('!!('+workChoice+')');
      await js('('+workChoice+').click()');
      const pick = 'document.querySelector(\'button[aria-label^="选择 Codex"]\')';
      await until('!!' + pick);
      await js(pick + '.click()');
      const list = "agentHub.workSessions(fixtureDir,{type:'list'})";

      const select = async (label, match = 'Codex') => {
        const select = 'document.querySelector(' + JSON.stringify('select[aria-label="' + label + '"]') + ')';
        await until('!!' + select);
        await js(`(()=>{const el=${select};
          const option=Array.from(el.options).find(o=>o.value&&!o.disabled&&o.textContent.includes(${JSON.stringify(match)}));
          if(!option)throw Error(el.innerText);
          el.value=option.value;el.dispatchEvent(new Event('change',{bubbles:true}));})()`);
      };
      await click('邀请协作');
      await click('新建会话');
      await select('协作成员');
      await input('项目筛选逻辑，保留当前选中的项目', 'textarea[aria-label="A 的任务"]');
      await input('为项目状态切换写回归测试', 'textarea[aria-label="B 的任务"]');
      await click('确认组队');
      await click('协作详情');
      await click('分工放入 A 草稿');
      await click('分工放入 B 草稿');
      await until(list + '.then(s=>s.sessions.every(m=>m.draft))');
      await capture('pair-light', 'light');
      if (existsSync(join(data,'probes'))) console.log('Gemini metadata probes',readFileSync(join(data,'probes'),'utf8').trim());
      assert.ok(!existsSync(calls));
      await click('定位 A');
      await click('开始工作');
      await click('协作详情');
      await click('定位 B');
      await click('开始工作');
      await until('agentHub.currentWork().then(p=>!!p[fixtureDir]?.others?.length)');
      await capture('working-light', 'light');
      await until(list + '.then(s=>s.sessions.every(m=>m.rounds[0]?.ended))');
      const state = await js(list);
      assert.equal(state.sessions.length, 2);
      for (const item of state.sessions) assert.equal(item.rounds[0].phase, 'pending', item.rounds[0].message);
      assert.ok(!JSON.stringify(state).includes('0197ea63-4dc7'));
      const dirs = readFileSync(calls, 'utf8').trim().split('\n');
      assert.ok(!dirs.includes(dir) && new Set(dirs).size === 2);
      await click('协作详情');
      await click('组合并检查');
      const result = list + '.then(s=>s.groups[0].combination)';
      await until(result + '.then(r=>r&&r.phase!=="checking")');
      const combo = await js(result);
      assert.equal(combo.phase, 'pending', combo.message);
      assert.deepEqual(combo.files.sort(), ['filter.js', 'filter.test.js', 'index.html']);
      assert.ok(!existsSync(join(dir, 'filter.js')));
      const changes = await js('agentHub.changeList(' + JSON.stringify(combo.id) + ')');
      assert.equal(changes.tasks.length, 2);
      await until(visible('审阅组合差异'));
      await js(
        "Array.from(document.querySelectorAll('button')).find(el=>el.innerText==='审阅组合差异')?.scrollIntoView({block:'center'})",
      );
      await capture('combined-dark', 'dark');
      await click('预览组合版本');
      await until("document.querySelector('[aria-label=检查版本]')?.selectedOptions[0].textContent.includes('组合')");
      await click('打开候选预览');
      await click('附到聊天');
      await until(visible('把截图带回哪个工作会话'));
      const recipient = "document.querySelector('dialog[aria-label^=把截图] button:not([aria-label]):not(:disabled)')";
      await until('!!' + recipient);
      await js(recipient + '.click()');
      await until("!!document.querySelector('img[alt=本轮截图]')");
      await capture('evidence-dark', 'dark');
      await js("document.querySelector('button[aria-label=移除本轮截图]').click()");
      await click('协作详情');
      await click('独立评审');
      await select('选择评审成员', 'Gemini');
      await input('检查状态从进行中变为完成时，选中的项目是否保留', 'textarea[aria-label="交接文字"]');
      await click('预览内容');
      await click('创建只读评审草稿');
      const topics = "agentHub.consultations(fixtureDir,{type:'list'}).then(s=>s.topics)";
      await until(topics + '.then(t=>t[0]?.draft.includes("选中的项目"))');
      assert.equal((await js(topics))[0].member.id, 'gemini');
      assert.equal((await js(topics))[0].calls, 0);
      assert.equal(readFileSync(calls, 'utf8').trim().split('\n').length, 2);
      const decide = (action) =>
        js('agentHub.decideReview(' + [combo.id, combo.head, action].map((v) => JSON.stringify(v)).join(',') + ')');
      await decide('accept');
      assert.ok(existsSync(join(dir, 'filter.js')) && existsSync(join(dir, 'filter.test.js')));
      execFileSync(process.execPath, ['--input-type=module', '-e', readFileSync(join(dir, 'filter.test.js'), 'utf8')], {
        cwd: dir,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      });
      await decide('undo');
      assert.ok(!existsSync(join(dir, 'filter.js')) && !existsSync(join(dir, 'filter.test.js')));
      console.log(
        'PASS invitation, separate native turns, grouped progress, combined diff, independent unsent review, acceptance, behavior and undo',
      );
      await until(list + ".then(s=>s.groups[0].combination.phase==='reverted')");
      await wait(600);
      clearTimeout(timer);
      app.exit(0);
    } catch (error) {
      console.error(error, await js('document.body.innerText.slice(-1100)').catch(() => null));
      app.exit(1);
    }
  });
});
await import('../dist-electron/main.mjs');
