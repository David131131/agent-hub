// Also exercised by assistance.electron.cjs with its isolated, offline renderer.
const { app, BrowserWindow, dialog } = require('electron');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');

async function nativeChecks(tmp, wait) {
  const out = path.join(tmp, 'desktop.cjs');
  await require('esbuild').build({
    stdin: {
      contents: `export { DesktopShell } from '../electron/desktopShell';
        export { meteredAdapters, usageReport, saveUsageSettings } from '../../src/core/usageStore';`,
      resolveDir: __dirname,
      loader: 'ts',
    },
    platform: 'node',
    format: 'cjs',
    bundle: true,
    external: ['electron'],
    outfile: out,
  });
  const { DesktopShell, meteredAdapters, usageReport, saveUsageSettings } = require(out);
  const previousHome = process.env.AGENT_HUB_HOME;
  process.env.AGENT_HUB_HOME = path.join(tmp, 'meter');
  const project = path.join(tmp, 'project');
  fs.mkdirSync(project);
  const ws = {
    path: project,
    conversationId: 'demo',
    revision: 2,
    jobId: 'job',
    activity: 'running',
    messages: [],
    requests: [{ id: 'ask', phase: 'waiting', participants: [{ title: '请选择', agent: 'codex' }] }],
    liveTasks: [],
  };
  const test = new BrowserWindow({ show: false, width: 1040, height: 670 });
  const shell = new DesktopShell(
    () => [ws],
    () => test,
    () => {},
    () => {},
  );
  const original = dialog.showMessageBox;
  try {
    shell.attach(test, () => false);
    if (process.platform === 'darwin') {
      assert(shell.tray && !shell.tray.isDestroyed(), 'macOS menu bar tray');
      assert.equal(shell.tray.getTitle(), '! 1');
      ws.requests = [];
      shell.refresh();
      assert.equal(shell.tray.getTitle(), '1');
    }
    assert.equal((await shell.command('status')).launchSupported, false);
    assert.equal((await shell.command('languageEn')).language, 'en');
    await assert.rejects(shell.command('launchOn'), /Only installed builds/);
    assert.equal((await shell.command('languageZh')).language, 'zh-CN');
    await assert.rejects(shell.command('launchOn'), /安装版/);
    assert.equal((await shell.command('status')).claude, false);
    await assert.rejects(shell.command('enableClaude'), /主窗口/);
    // Stub just the OS confirmation. No launch item is registered, no quota is fetched.
    dialog.showMessageBox = async () => ({ response: 0 });
    test.showInactive();
    await wait(150);
    assert.equal((await shell.command('enableClaude')).claude, false);
    dialog.showMessageBox = async () => ({ response: 1 });
    assert.equal((await shell.command('enableClaude')).claude, true);
    assert.equal((await shell.command('disableClaude')).claude, false);
    let finishPrompt;
    dialog.showMessageBox = () =>
      new Promise((resolve) => {
        finishPrompt = resolve;
      });
    const pending = shell.command('enableClaude');
    await shell.command('disableClaude');
    finishPrompt({ response: 1 });
    assert.equal((await pending).claude, false, 'revocation wins over a late native prompt');
    const sent = [];
    const view = { send: (kind, payload) => sent.push({ kind, payload }) };
    shell.send(view, { state: ws, reason: 'change' });
    shell.send(view, { state: { ...ws, revision: 3 }, reason: 'change' });
    assert.equal(sent[0].kind, 'hub:workspace');
    assert.equal(sent[1].kind, 'hub:progress');
    assert(!('messages' in sent[1].payload));
    shell.send(view, { state: { ...ws, revision: 5 }, reason: 'change' });
    assert.equal(sent[2].kind, 'hub:workspace', 'a missed revision requires a complete snapshot');
    assert.deepEqual(sent[2].payload.state.messages, ws.messages);
    test.setBounds({ x: 40, y: 60, width: 1010, height: 650 });
    await wait(400);
    assert.deepEqual(shell.store.placement.bounds, test.getNormalBounds());
    // Use the same on-disk meter as the CLI, with two in-flight, offline workers.
    saveUsageSettings(project, { mode: 'balanced', dailyLimit: 2 });
    let complete;
    const work = new Promise(resolve => { complete = resolve; });
    const fake = (id, tokens) => ({
      id, async run() { await work; return { ok: true, durationMs: 250, tokens }; },
    });
    const team = meteredAdapters(project, { claude: fake('claude', 75), codex: fake('codex', 35) });
    const calls = Object.values(team).map(adapter => adapter.run('fixture', {
      cwd: project, mode: 'worker', usageTag: { kind: 'task', runId: 'parallel', taskId: adapter.id },
    }));
    assert.equal((await usageReport(project)).today, 2);
    if (process.platform === 'darwin') {
      test.close();
      await wait(180);
      assert(!test.isDestroyed() && !test.isVisible(), 'close hides the macOS window while tasks run');
      assert.equal(ws.activity, 'running');
    } else test.hide();
    assert.equal(test.isVisible(), false);
    complete();
    await Promise.all(calls);
    const hidden = await usageReport(project);
    assert.equal(hidden.records.reduce((total, r) => total + r.tokens, 0), 110);
    test.showInactive();
    await wait(150);
    const reopened = await usageReport(project);
    assert.equal(reopened.today, 2);
    assert.deepEqual(reopened.records, hidden.records);
    await assert.rejects(team.codex.run('over budget', { mode: 'worker', cwd: project }), /预算不足/);
    console.log('PASS two concurrent CLI fixtures, window hidden, both finish, reopen without losing or double-counting usage');
    shell.changed();
    assert(!test.isDestroyed());
    assert.equal((await shell.command('status')).problem, undefined);
  } finally {
    dialog.showMessageBox = original;
    shell.dispose();
    test.destroy();
    if (previousHome === undefined) delete process.env.AGENT_HUB_HOME;
    else process.env.AGENT_HUB_HOME = previousHome;
  }
  assert.equal(JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'desktop-health.json'))).open, false);
  console.log('PASS native tray, bounds, quota prompt, progress IPC, graceful close');
}

// Run in the offline renderer after loading the same 3,000-message conversation.
// Measure to the next animation frame, without the driver's polling delay.
async function measureChatFrames() {
  const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
  const messages = demo.all[demo.other].messages.slice();
  messages[2998] = {
    ...messages[2998], role: 'system', assistance: {
      kind: 'login', participants: [{ agent: 'codex', title: '桌面修复' }],
      question: '请在本机登录', decision: '已确认', result: '已处理', outcome: 'answered', resolvedAt: Date.now(),
    },
  };
  demo.update({ messages }, demo.other);
  await frame();
  await frame();
  const input = document.querySelector('textarea[aria-label="消息"]');
  const card = [...document.querySelectorAll('details > summary')].find(n => n.textContent.includes('账号登录'));
  if (!input || !card) throw Error('Missing chat controls');
  let list = card.parentElement;
  while (list && getComputedStyle(list).overflowY !== 'auto') list = list.parentElement;
  if (!list || list.scrollHeight <= list.clientHeight) throw Error('Missing scrollable conversation');
  const type = value => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const times = {};
  for (const [name, act] of Object.entries({
    input: i => type('测试输入' + i),
    scroll: i => { list.scrollTop = list.scrollHeight - list.clientHeight - (i % 2 ? 0 : 160); },
    expand: () => card.click(),
  })) {
    const samples = [];
    for (let i = 0; i < 30; i++) {
      await frame();
      const start = performance.now();
      act(i);
      await frame();
      samples.push(performance.now() - start);
      if (name === 'input' && input.value !== '测试输入' + i) throw Error('Draft did not update');
      if (name === 'expand') {
        if (!card.parentElement.open) throw Error('History did not expand');
        card.click();
      }
    }
    samples.sort((a,b) => a-b);
    times[name] = { median: (samples[14] + samples[15]) / 2, p95: samples[28] };
  }
  type('');
  return times;
}

module.exports = async ({ win, tmp, step, wait, button, check, click, capture, layout }) => {
  if (win.isSimpleFullScreen()) win.setSimpleFullScreen(false);
  else if (win.isFullScreen()) win.setFullScreen(false);
  await wait(500);
  win.setContentSize(1360, 860);
  await step("document.documentElement.removeAttribute('data-fullscreen');demo.update({requests:[]})", 200);
  await click('button[aria-label=设置]');
  await button('路由与配置');
  await layout();
  await check("document.querySelector('[aria-label=桌面偏好]')");
  await check("el('[aria-label=桌面偏好] button[aria-label^=查询]').getAttribute('aria-checked')==='false'");
  await check("!document.body.innerText.includes('58%')");
  await capture('preferences-light');
  await click('[aria-label="登录电脑时启动 Agent Hub"]');
  await click('[aria-label="查询 Claude 订阅额度"]');
  await step('theme(true)');
  await check(
    "Array.from(document.querySelectorAll('[aria-label=桌面偏好] [role=switch]')).filter(x=>x.getAttribute('aria-checked')==='true').length===2",
  );
  await check("document.body.innerText.includes('58%')");
  await capture('preferences-dark');
  await click('button[aria-label=设置]');
  await button('账号与工具');
  await click('[aria-label="查询 Claude 订阅额度"]');
  await check("demo.status().claude===false && !document.body.innerText.includes('58%')");
  await step('demo.problem()');
  await check("document.body.innerText.includes('上次没有正常退出')");
  await capture('diagnostic-dark');
  await button('知道了');
  await button('工作台');
  await click('button[aria-label=设置]');
  await button('用量', 200);
  await check("!!el('#usage-title')");
  await step("demo.menu({path:demo.home,conversationId:'portfolio',taskId:'api',tab:'board'})", 300);
  await check("!document.querySelector('#usage-title')");
  await check("el('aside h3').innerText.includes('接口')");
  await step("key('Escape')");
  await step('demo.quiet()');
  await check("document.body.innerText.includes('「实现作品数据接口与缓存」')");
  await capture('quiet-dark');
  await button('查看日志');
  await check("el('aside h3').innerText.includes('接口')");
  await step("key('Escape')");
  await step('demo.update({requests:[],messages:demo.state.messages},demo.other)');
  await step("demo.menu({action:'new-task'})");
  await win.webContents.executeJavaScript(`new Promise((resolve,reject)=>{
    const start=Date.now();
    const check=()=>{
      if(document.querySelector('dialog[aria-label=新建任务][open]')) resolve(true);
      else if(Date.now()-start>2500) reject(Error('New task dialog did not open'));
      else setTimeout(check,25);
    };
    check();
  })`);
  await capture('new-task-dark');
  await step("el('dialog[aria-label=新建任务] button:not(:disabled)').click()", 400);
  await check('demo.resets.length===1 && demo.resets[0]===demo.other');
  await step('demo.longChat()');
  await check("document.body.innerText.includes('消息 2999') && !document.body.innerText.includes('消息 2711')");
  if (process.argv.includes('--benchmark')) {
    const times = await win.webContents.executeJavaScript('(' + measureChatFrames.toString() + ')()');
    console.log('Chat next frame (ms), 3,000 messages, 30 samples', JSON.stringify(times));
  }
  await button('显示更早的消息');
  await check("!document.body.innerText.includes('消息 2999') && document.body.innerText.includes('消息 2879')");
  await button('回到最新');
  await check("document.body.innerText.includes('消息 2999')");
  await step("window.dispatchEvent(new KeyboardEvent('keydown',{key:'k',ctrlKey:true,altKey:true,cancelable:true}))");
  await step(`{
    const input = el('dialog[aria-label="对话历史"] input');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '旧版预算核对');
    input.dispatchEvent(new Event('input',{bubbles:true}));
  }`, 400);
  await click('dialog[aria-label="对话历史"] [aria-live] button');
  await check("document.body.innerText.includes('旧版预算核对') && !document.body.innerText.includes('消息 2999')");
  await check("!document.body.innerText.includes('费用估算 $0.017')");
  await step("[...document.querySelectorAll('summary')].find(el=>el.innerText.includes('用量详情')).click()");
  await check("document.body.innerText.includes('费用估算 $0.017') && document.body.innerText.includes('实际费用以服务商账单为准')");
  await check("demo.all[demo.other].messages.length===3000");
  await capture('history-cost-dark');
  await button('回到最新');
  await check("document.body.innerText.includes('消息 2999')");
  console.log('PASS search jumps to message 35 with the cost estimate and keeps the entire transcript');
  console.log('PASS desktop switches, crash notice, quiet task, task navigation, new task and 3,000-message paging');
  await check("localStorage.getItem('agent-hub-last-project')===demo.other");
  await win.loadFile(path.join(tmp, 'index.html'));
  await wait(700);
  await check("localStorage.getItem('agent-hub-last-project')===demo.other && document.querySelector('button[aria-label=\"展开项目 研究笔记\"][aria-expanded=true]') && demo.resets.length===0");
  console.log('PASS restore last project without dispatch');
  const strip = 'button[aria-label^="团队状态和剩余额度"]';
  const summary = `document.querySelector('${strip}').ariaLabel`;
  await check(`${summary}.includes('Claude') && ${summary}.includes('Codex') && !${summary}.includes('Gemini')`);
  // Both CLIs are already logged in. Only Codex is explicitly bound by the guide.
  await step("localStorage.setItem('agent-hub-setup','pending');localStorage.setItem('agent-hub-last-project',demo.home)");
  await win.loadFile(path.join(tmp, 'index.html'), { search: '?setup=1' });
  await wait(750);
  await check(`document.querySelector('#setup-title') && !document.querySelector('${strip}')`);
  await step(`window.el=s=>document.querySelector(s);
    window.btn=t=>[...document.querySelectorAll('dialog[open] button')].find(b=>b.innerText.startsWith(t));
    btn('Codex').click()`);
  await button('测试连接');
  await button('开始测试', 900);
  await button('进入对话');
  await check(`${summary}.includes('Codex') && !${summary}.includes('Claude') && !${summary}.includes('Gemini')`);
  await check(`el('${strip}').innerText.includes('Codex') && el('${strip}').innerText.includes('43%')`);
  await click(strip);
  await check("el('#team-detail').innerText.includes('Codex') && !el('#team-detail').innerText.includes('Claude')");
  await capture('connected-quota');
  await win.loadFile(path.join(tmp, 'index.html'));
  await wait(750);
  await check(`${summary}.includes('Codex') && !${summary}.includes('Claude')`);
  await step(`window.el=s=>document.querySelector(s);
    window.btn=t=>[...document.querySelectorAll('button')].find(b=>b.innerText.startsWith(t));
    window.originalDetect=agentHub.detectAgents;
    agentHub.detectAgents=async (...args)=>(await originalDetect(...args)).map(s=>({...s,auth:'missing'}))`);
  await click('button[aria-label=设置]');
  await button('账号与工具');
  await button('重新检测', 550);
  await check(`!document.querySelector('${strip}') && !document.querySelector('#team-detail')`);
  await step('agentHub.detectAgents=originalDetect');
  await button('重新检测', 550);
  await check(`${summary}.includes('Codex') && !${summary}.includes('Claude')`);
  await step("document.querySelector('#connection-claude [role=switch]').click()");
  await button('确认关闭', 550);
  await check("document.querySelector('#connection-claude [role=switch]').ariaChecked==='false'");
  await step("document.querySelector('#connection-claude [role=switch]').click()", 550);
  await check(`${summary}.includes('Claude') && ${summary}.includes('Codex') && !${summary}.includes('Gemini')`);
  console.log('PASS sidebar quota bindings, setup, reload, logout and reconnect');
  await step("localStorage.setItem('agent-hub-setup','pending')");
  await win.loadFile(path.join(tmp,'index.html'), { search:'?setup=1' });
  await wait(780);
  await step(`window.btn=t=>[...document.querySelectorAll('dialog[open] button, button')].find(b=>b.innerText.startsWith(t));
    btn('稍后设置').click()`);
  await button('重新检测', 640);
  await check("localStorage.getItem('agent-hub-setup')==='pending'");
  await step(`window.freeDetect=agentHub.detectAgents;
    window.testedNative=[];
    agentHub.testAgent=async id=>{
      testedNative.push(id);
      return {...(await freeDetect(false)).find(s=>s.id===id),
        pingPassed:testedNative.length>1,pingTarget:testedNative.length===2?'claude':id};
    }`);
  for (let attempt=1;attempt<=3;attempt++) {
    await step("[...document.querySelectorAll('#connection-codex button')].find(b=>b.innerText==='测试连接').click()");
    await button('开始测试', 640);
    await check("testedNative.length==="+attempt+" && testedNative.every(id=>id==='codex')");
    if (attempt<3) await check("localStorage.getItem('agent-hub-setup')==='pending'");
  }
  await check("localStorage.getItem('agent-hub-setup')==='done' && localStorage.getItem('agent-hub-quota-providers')===JSON.stringify(['codex'])");
  await button('工作台');
  await check("document.querySelector('textarea:not(:disabled)')");
  console.log('PASS deferred setup requires a successful explicit Ping and unlocks the composer');
  await step("localStorage.removeItem('agent-hub-setup');localStorage.removeItem('agent-hub-quota-providers')");
  await win.loadFile(path.join(tmp, 'index.html'), { search: '?setup=cloud' });
  await wait(850);
  await check("document.querySelector('#setup-title').innerText.includes('你的第一个')");
  await capture('cloud-onboarding');
  await step(`window.btn=t=>[...document.querySelectorAll('dialog[open] button, button')].find(b=>b.getClientRects().length && b.textContent.trim().startsWith(t));
    [...document.querySelectorAll('dialog[open] button')].find(b=>b.innerText.includes('云端 API')).click()`, 250);
  await check("document.querySelector('[aria-label=云端服务商] button[aria-pressed=true]').ariaLabel==='Qwen'");
  await button('测试已保存的连接', 650);
  await check(`localStorage.getItem('agent-hub-setup')==='done' && localStorage.getItem('agent-hub-quota-providers')==='[]' && !document.querySelector('${strip}')`);
  await check("document.querySelector('form.elevated-panel')");
  console.log('PASS first-time cloud setup, no unrelated subscription and project creation');
  await nativeChecks(tmp, wait);
};
