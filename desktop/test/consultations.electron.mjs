// Full shell + preload + official adapter paths, offline stand-ins for vendor CLIs.
import { app, ipcMain } from 'electron';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { isolatedDesktop } from './isolatedDesktop.mjs';

const { data, projectsDir, agents } = isolatedDesktop({ review: false });
// The save dialog closes before account detection finishes. Do not remove its
// temporary project until the real handler has returned.
let detected = 0;
const register = ipcMain.handle.bind(ipcMain);
ipcMain.handle = (channel, handler) => {
  if (channel !== 'hub:detectAgents') return register(channel, handler);
  register(channel, async (...args) => {
    const result = await handler(...args);
    detected++;
    return result;
  });
};
const config = join(data, 'config.json');
writeFileSync(
  config,
  JSON.stringify({
    ...JSON.parse(readFileSync(config, 'utf8')),
    lead: 'codex',
    reviewer: 'codex',
    enabledAgents: ['codex', 'claude'],
  }),
);
const dir = join(projectsDir, 'alpha');
mkdirSync(dir, { recursive: true });
const beta = join(projectsDir, 'beta');
mkdirSync(beta, { recursive: true });
mkdirSync(join(projectsDir, 'gamma'));
const trace = join(data, 'calls');
const common = `#!/bin/sh
case "$1" in
  --version) echo 'test 1.0'; exit 0 ;;
  auth) echo '{"loggedIn":true}'; exit 0 ;;
  login) echo 'Logged in with fixture'; exit 0 ;;
esac
`;
writeFileSync(
  agents.codex.bin,
  common +
    `
[ "$1" = exec ] || exit 1
echo codex >> "$AGENT_HUB_HOME/calls"
while [ "$1" != "-o" ] && [ "$#" -gt 0 ]; do shift; done
while [ ! -e "$AGENT_HUB_HOME/release" ]; do sleep 0.1; done
echo '{"reply":"main reply","plan":null}' > "$2"
`,
  { mode: 0o755 },
);
writeFileSync(
  agents.claude.bin,
  common +
    `
case "$*" in
  *--json-schema*|*bypassPermissions*|*--allowedTools*) exit 5 ;;
  *"--permission-mode dontAsk"*) ;;
  *) exit 6 ;;
esac
case "$*" in
  *"--resume private-fixture"*) echo continued >> "$AGENT_HUB_HOME/calls";;
  *) echo claude >> "$AGENT_HUB_HOME/calls";;
esac
case "$*" in *DELAY*) sleep 12 ;; esac
echo '{"type":"result","subtype":"success","result":"建议保留当前项目，避免列表跳动。","session_id":"private-fixture","usage":{"input_tokens":12,"output_tokens":4}}'
`,
  { mode: 0o755 },
);

const timer = setTimeout(() => app.exit(1), 60000);
app.once('browser-window-created', (_, win) => {
  win.hide();
  const js = (code) => win.webContents.executeJavaScript(code);
  const until = async (condition) => {
    for (let i = 0; i < 250; i++) {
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
  const input = async (value, selector = 'textarea[aria-label=独立咨询草稿]') => {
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
      await until("!!document.querySelector('button[aria-label=新建会话]')");
      const order = '[...document.querySelectorAll("aside button[aria-label^=展开项目]")].map(b=>b.ariaLabel.slice(5)).join(",")';
      const select = async (name, path) => {
        await js('[...document.querySelectorAll("aside button")].find(b=>b.title===' + JSON.stringify(path) + ').click()');
        await until('localStorage.getItem("agent-hub-last-project")===' + JSON.stringify(path));
        assert.ok(await js('document.querySelector("button[aria-label=新建会话]").parentElement.innerText.includes(' + JSON.stringify(name) + ')'));
      };
      const checkOrder = async (expected, underlying = expected) => {
        assert.equal(await js(order), expected);
        assert.equal(await js("agentHub.projectIndex().then(rows=>rows.map(r=>r.name).join(','))"), underlying);
        assert.equal(await js("agentHub.projectOverview().then(o=>o.projects.map(r=>r.name).join(','))"), underlying);
      };
      await checkOrder('alpha,beta,gamma');
      await select('beta', beta);
      await checkOrder('alpha,beta,gamma');
      const toggleProject = async (name, action) => {
        const label = '项目「' + name + '」更多操作';
        await js('[...document.querySelectorAll("aside button")].find(b=>b.ariaLabel===' + JSON.stringify(label) + ').click()');
        await click(action);
      };
      const desks = "document.querySelector('section[aria-label=像素工位]')";
      const toggleDesks = "document.querySelector('button[aria-label^=切换像素工位显示]')";
      await until(desks + "?.querySelectorAll('.studio-character').length===2");
      await js(toggleDesks + ".click()");
      await until('!' + desks); // Only while running.
      await js(toggleDesks + ".click()");
      await until(toggleDesks + ".ariaLabel.endsWith('关')");
      await js(toggleDesks + ".click()");
      await until(desks + "?.querySelector('.studio-character') != null");
      await js("[...document.querySelectorAll('nav button')].find(b=>b.innerText.startsWith('总览')).click()");
      await until(visible('前往对话'));
      await until(desks + "?.querySelectorAll('.studio-character').length===2");
      await js(desks + ".querySelector('button[aria-expanded]').click()");
      await click('前往对话');
      await until("!!document.querySelector('[data-consultations]')");
      await until(desks + "?.querySelector('button[aria-expanded=false]')!=null");
      await toggleProject('gamma', '置顶项目');
      await checkOrder('gamma,alpha,beta', 'alpha,beta,gamma');
      const reload = async () => {
        const loaded = new Promise(resolve => win.webContents.once('did-finish-load', resolve));
        win.webContents.reload();
        await loaded;
        await until("!!document.querySelector('button[aria-label=新建会话]')");
      };
      await reload();
      assert.equal(await js('localStorage.getItem("agent-hub-last-project")'), beta);
      await checkOrder('gamma,alpha,beta', 'alpha,beta,gamma');
      await until(desks + "?.querySelector('button[aria-expanded=false]')!=null");
      await js(desks + ".querySelector('button[aria-expanded]').click()");
      await until(desks + "?.querySelectorAll('.studio-character').length===2");
      assert.ok(!existsSync(trace), 'desk display and navigation must not invoke a model');
      console.log('PASS pixel team on an empty board, visibility modes and collapsed state across reload');
      console.log('PASS selecting or restoring a project leaves both lists in place');
      await js('window.fixtureDir=' + JSON.stringify(beta));
      const list = "agentHub.consultations(fixtureDir,{type:'list'})";
      const read = () => js(list);
      const ws = 'agentHub.getOpenWorkspaces().then(all=>all.find(s=>s.path===fixtureDir))';
      const cid = (await js(ws)).conversationId;
      await input('保留草稿', '[data-consultations] textarea');
      await js(`void (window.primary=agentHub.chat(fixtureDir,'分析项目',undefined,${JSON.stringify(cid)}))`);
      await until(ws + ".then(s=>s.activity==='thinking')");
      await js(toggleDesks + ".click()");
      await until(desks + "?.innerText.includes('1 位工作中')");
      await js(toggleDesks + ".click()");
      await until('!' + desks);
      await js(toggleDesks + ".click()");
      await until(desks + "?.innerText.includes('1 位工作中')");
      for (let i = 0; i < 150 && !existsSync(trace); i++) await wait(30);
      assert.ok(existsSync(trace));
      await js("document.querySelector('button[aria-label=新建会话]').click()");
      const newChat = "[...document.querySelectorAll('button')].find(b=>!b.disabled&&b.ariaLabel?.includes('Claude')&&b.ariaLabel.endsWith('单独讨论'))";
      await until('!!('+newChat+')');
      await js('('+newChat+').click()');
      const switchTo=async kind=>{
        const selector='[data-session-dock] button[aria-label^="切换到'+kind+' · "]';
        await until('!!document.querySelector('+JSON.stringify(selector)+')');
        await js('document.querySelector('+JSON.stringify(selector)+').click()');
      };
      await until("!!document.querySelector('textarea[aria-label=独立咨询草稿]')");
      await input('切换项目时怎么避免跳动？');
      await checkOrder('gamma,alpha,beta', 'alpha,beta,gamma');
      await click('发送给 Claude Code');
      await until(visible('建议保留当前项目'));
      await until(order + "==='gamma,beta,alpha'");
      await checkOrder('gamma,beta,alpha', 'beta,alpha,gamma');
      await toggleProject('alpha', '置顶项目');
      await checkOrder('alpha,gamma,beta', 'beta,alpha,gamma');
      const reply = await read();
      assert.equal(reply.topics[0].phase, 'idle');
      assert.equal(JSON.stringify(reply).includes('private-fixture'), false);
      assert.equal((await js(ws)).activity, 'thinking');
      console.log('PASS independent consultation with Lead still busy');
      const pinnedTopic = "document.querySelector('[data-session-dock] button')?.innerText.includes('切换项目时')";
      await js("document.querySelector('[data-session-dock] button[aria-label^=\"置顶 切换项目时\"]').click()");
      await until(pinnedTopic);
      await capture('light', 'light');
      await capture('dark', 'dark');
      await click('选段带给负责人');
      await click('选取全文');
      await capture('excerpt', 'dark');
      await click('带给负责人');
      await until(
        "[...document.querySelectorAll('textarea')].some(t=>t.value.includes('保留草稿')&&t.value.includes('建议保留当前项目'))",
      );
      assert.equal(readFileSync(trace, 'utf8'), 'codex\nclaude\n');
      await switchTo('单独讨论');
      await click('用这段建议开始修改');
      await click('选取全文');
      await click('新建工作草稿');
      await until("document.querySelector('textarea[aria-label=工作草稿]')?.value==='建议保留当前项目，避免列表跳动。'");
      assert.equal(readFileSync(trace, 'utf8'), 'codex\nclaude\n');
      await switchTo('单独讨论');
      console.log('PASS discussion excerpt opens a fresh, unsent work draft with the same member');
      await input('DELAY');
      await click('发送给 Claude Code');
      await until(visible('停止咨询'));
      await until(desks + "?.innerText.includes('2 位工作中')");
      await capture('parallel', 'dark');
      assert.ok(!await js(visible('停止主对话')), 'only the active session can be stopped from its header');
      for (let i = 0; i < 150 && !readFileSync(trace, 'utf8').includes('continued'); i++) await wait(20);
      assert.match(readFileSync(trace, 'utf8'), /continued/);
      await click('停止咨询');
      await until(list + ".then(s=>s.topics[0].phase==='stopped')");
      assert.equal((await js(ws)).activity, 'thinking');
      await until(desks + "?.innerText.includes('1 位工作中')");
      console.log('PASS isolated resume, stop and unsent Lead excerpt');
      await input('未发送的咨询草稿');
      await until(list + ".then(s=>s.topics[0].draft==='未发送的咨询草稿')");
      writeFileSync(join(data, 'release'), 'ok');
      await js('window.primary');
      assert.equal((await js(ws)).activity, 'idle');
      await until(desks + " && !" + desks + ".innerText.includes('位工作中')");
      const ledger = await js('agentHub.getUsage(fixtureDir)');
      assert.deepEqual(
        ledger.records.map((r) => r.kind),
        ['lead', 'consultation', 'consultation'],
      );
      assert.equal(ledger.records.at(-1).result, 'cancelled');
      assert.equal(readFileSync(trace, 'utf8'), 'codex\nclaude\ncontinued\n');
      await reload();
      await checkOrder('alpha,gamma,beta', 'beta,alpha,gamma');
      await until(pinnedTopic);
      await js("document.querySelector('[data-session-dock] button[aria-label^=\"取消置顶 切换项目时\"]').click()");
      await until("!" + pinnedTopic);
      await toggleProject('gamma', '取消置顶项目');
      await toggleProject('alpha', '取消置顶项目');
      await checkOrder('beta,alpha,gamma');
      console.log('PASS replies only promote below pins, multiple pins survive reload, unpin restores reply order');
      await until(
        "[...document.querySelectorAll('textarea')].some(t=>t.value.includes('保留草稿')&&t.value.includes('建议保留当前项目'))",
      );
      await switchTo('单独讨论');
      await until("document.querySelector('textarea[aria-label=独立咨询草稿]')?.value==='未发送的咨询草稿'");
      console.log('PASS production IPC, metering, renderer restart and both drafts');
      await switchTo('主线');
      const savedLead = 'agentHub.leadDraft(' + JSON.stringify(beta) + ',' + JSON.stringify(cid) + ')';
      await input('', '[data-consultations] textarea');
      await until(savedLead + ".then(t=>t==='')");
      await input('普通草稿不写入咨询存储', '[data-consultations] textarea');
      await wait(450);
      assert.equal(await js(savedLead), '');
      console.log('PASS clearing a quote ends Lead draft persistence');
      await switchTo('单独讨论');
      const dialog = "document.querySelector('dialog[aria-label=项目团队][open]')";
      await js("document.querySelector('button[aria-label=设置]').click()");
      await js("document.querySelector('button[title^=项目团队]').click()");
      await until('!!' + dialog);
      await js(dialog + ".querySelector('button[title^=Claude][aria-pressed=true]').click()");
      const before = detected;
      await click('保存团队');
      await until('!' + dialog);
      await until(visible('原成员已移除'));
      for (let i = 0; i < 300 && detected === before; i++) await wait(25);
      assert.ok(detected > before);
      await until(visible('原成员已移除'));
      assert.equal(readFileSync(trace, 'utf8'), 'codex\nclaude\ncontinued\n');
      console.log('PASS real team update invalidates the old consultation without extra calls');
      await select('alpha', dir);
      await checkOrder('beta,alpha,gamma');
      await js('window.fixtureDir=' + JSON.stringify(dir));
      const lead = (await js(ws)).conversationId;
      await js(`agentHub.chat(fixtureDir,'回复后再排到最前面',undefined,${JSON.stringify(lead)})`);
      await until(order + "==='alpha,beta,gamma'");
      await checkOrder('alpha,beta,gamma');
      console.log('PASS a completed Lead reply moves the project up');

      // When a previous project's expanded children disappear above the
      // viewport the clicked project should remain in view, not jump to #1.
      for (let i=10; i<40; i++) mkdirSync(join(projectsDir, 'project-'+i));
      await reload();
      await until("!!document.querySelector('[data-session-dock]')");
      const target = "document.querySelector('button[aria-label=\"展开项目 project-30\"]')";
      await js(target + ".scrollIntoView({block:'center'})");
      await wait(100);
      const top = () => js(target + '.getBoundingClientRect().top');
      const beforeClick = await top();
      const beforeOrder = await js(order);
      await select('project-30', join(projectsDir, 'project-30'));
      await until("!!document.querySelector('[data-session-dock]')");
      await wait(150);
      assert.equal(await js(order), beforeOrder);
      const afterClick = await top();
      console.log('Clicked row y', {beforeClick, afterClick});
      assert.ok(Math.abs(afterClick-beforeClick)<2, 'preserved the clicked row on screen');
      await js('window.fixtureDir=' + JSON.stringify(join(projectsDir, 'project-30')));
      const longLead = (await js(ws)).conversationId;
      await js('agentHub.chat(fixtureDir,"回复后再置顶",undefined,' + JSON.stringify(longLead) + ')');
      await until(order + ".startsWith('project-30,')");
      assert.ok(await top() < win.getContentSize()[1], 'reply brings the promoted project into view');
      // Let the usual delayed usage refresh finish before deleting this fixture.
      await wait(500);
      assert.equal(await js('agentHub.getUsage(fixtureDir).then(r=>r.records.length)'), 1);
      console.log('PASS scroll position in a long project list and promotion on reply');
      clearTimeout(timer);
      app.exit(0);
    } catch (error) {
      console.error(error, await js('document.body.innerText.slice(-650)').catch(() => null));
      app.exit(1);
    }
  });
});
await import('../dist-electron/main.mjs');
