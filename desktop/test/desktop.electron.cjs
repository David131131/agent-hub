// Also exercised by assistance.electron.cjs with its isolated, offline renderer.
const { app, BrowserWindow, dialog } = require('electron');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');

async function nativeChecks(tmp, wait) {
  const out = path.join(tmp, 'desktop.cjs');
  await require('esbuild').build({
    entryPoints: [path.join(__dirname, '../electron/desktopShell.ts')],
    platform: 'node',
    format: 'cjs',
    bundle: true,
    external: ['electron'],
    outfile: out,
  });
  const { DesktopShell } = require(out);
  const ws = {
    path: '/demo',
    conversationId: 'demo',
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
    test.setBounds({ x: 40, y: 60, width: 1010, height: 650 });
    await wait(400);
    assert.deepEqual(shell.store.placement.bounds, test.getNormalBounds());
    if (process.platform === 'darwin') {
      test.close();
      await wait(180);
      assert(!test.isDestroyed() && !test.isVisible(), 'close hides the macOS window while tasks run');
      assert.equal(ws.activity, 'running');
    } else test.hide();
    shell.changed();
    assert(!test.isDestroyed());
    assert.equal((await shell.command('status')).problem, undefined);
  } finally {
    dialog.showMessageBox = original;
    shell.dispose();
    test.destroy();
  }
  assert.equal(JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'desktop-health.json'))).open, false);
  console.log('PASS native tray, bounds, quota prompt, progress IPC, graceful close');
}

module.exports = async ({ win, tmp, step, wait, button, check, click, capture, layout }) => {
  if (win.isSimpleFullScreen()) win.setSimpleFullScreen(false);
  else if (win.isFullScreen()) win.setFullScreen(false);
  await wait(500);
  win.setContentSize(1360, 860);
  await step("document.documentElement.removeAttribute('data-fullscreen');demo.update({requests:[]})", 200);
  await button('配置');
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
  await button('账号');
  await click('[aria-label="查询 Claude 订阅额度"]');
  await check("demo.status().claude===false && !document.body.innerText.includes('58%')");
  await step('demo.problem()');
  await check("document.body.innerText.includes('上次没有正常退出')");
  await capture('diagnostic-dark');
  await button('知道了');
  await step("demo.menu({path:demo.home,conversationId:'portfolio',taskId:'api',tab:'board'})", 300);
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
  await button('显示更早的消息');
  await check("!document.body.innerText.includes('消息 2999') && document.body.innerText.includes('消息 2879')");
  await button('回到最新');
  await check("document.body.innerText.includes('消息 2999')");
  console.log('PASS desktop switches, crash notice, quiet task, task navigation, new task and 3,000-message paging');
  await check("localStorage.getItem('agent-hub-last-project')===demo.other");
  await win.loadFile(path.join(tmp, 'index.html'));
  await wait(700);
  await check("document.querySelector('header').innerText.includes('研究笔记') && demo.resets.length===0");
  console.log('PASS restore last project without dispatch');
  await nativeChecks(tmp, wait);
};
