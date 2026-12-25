// npm --prefix desktop run build:renderer
// desktop/node_modules/.bin/electron desktop/test/reviewTransfer.electron.cjs [directory for screenshots]
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'review-transfer-'));
const output = process.argv[2] && path.resolve(process.argv[2]);
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
app.setPath('userData', tmp);
app.dock?.hide();
app.on('quit', () => fs.rmSync(tmp, { recursive: true, force: true }));
const timeout = setTimeout(() => app.exit(1), 60000);
app.on('will-quit', () => clearTimeout(timeout));
app
  .whenReady()
  .then(async () => {
    const assets = path.resolve(__dirname, '../dist/assets');
    fs.copyFileSync(
      path.join(
        assets,
        fs.readdirSync(assets).find((n) => n.endsWith('.css')),
      ),
      path.join(tmp, 'theme.css'),
    );
    await require('esbuild').build({
      entryPoints: [path.join(__dirname, 'reviewTransfer.fixture.jsx')],
      bundle: true,
      jsx: 'automatic',
      format: 'esm',
      outfile: path.join(tmp, 'view.js'),
      define: { 'process.env.NODE_ENV': '"production"' },
    });
    const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8').split('<body>')[0];
    fs.writeFileSync(
      path.join(tmp, 'index.html'),
      html +
        '<body><link rel="stylesheet" href="theme.css"><div id="root"></div><script type="module" src="./view.js"></script></body></html>',
    );
    const w = new BrowserWindow({
      width: 980,
      height: 640,
      show: false,
      frame: false,
      enableLargerThanScreen: true,
      webPreferences: { sandbox: true, nodeIntegration: false, contextIsolation: true, backgroundThrottling: false },
    });
    const wc = w.webContents;
    const errors = [];
    wc.on('console-message', (event) => {
      if (event.level === 'error') errors.push(event.message);
    });
    await w.loadFile(path.join(tmp, 'index.html'));
    const run = (js) => wc.executeJavaScript(js);
    const step = async (js) => {
      await run('(()=>{' + js + '})()');
      await delay(65);
    };
    const check = async (condition) => {
      if (!(await run('!!(' + condition + ')')))
        throw Error(condition + '\n' + (await run('document.body.innerText.slice(0,900)')) + ' ' + errors);
    };
    const wait = async (condition) => {
      for (let n = 0; n < 80; n++) {
        if (await run('!!(' + condition + ')')) return;
        await delay(45);
      }
      await check(condition);
    };
    const enter = async () => {
      for (const type of ['keyDown', 'char', 'keyUp']) wc.sendInputEvent({ type, keyCode: 'Enter' });
      await delay(90);
    };
    const click = async (label) => {
      const expression = 'btn(' + JSON.stringify(label) + ')';
      await wait(expression + ' && !' + expression + '.disabled');
      await step(expression + '.click()');
    };
    const shot = async (name) => {
      await delay(130);
      await check(
        '[...document.querySelectorAll("main, dialog[open], footer")].every(n=>n.scrollWidth<=n.clientWidth+1 && n.getBoundingClientRect().bottom<=innerHeight+1)',
      );
      if (output) {
        fs.mkdirSync(output, { recursive: true });
        fs.writeFileSync(
          path.join(output, name + '.png'),
          (await w.capturePage()).resize({ width: w.getContentSize()[0] }).toPNG(),
        );
      }
    };
    await wait('window.btn && btn("请其他成员复核")');
    await click('请其他成员复核');
    await step('set("选择复核成员","gemini:reviewer");set("复核选段","refund.month = charge.month")');
    await click('预览复核材料');
    await check('has("refund.month") && !all("create").length && !all("send").length');
    await click('创建独立咨询草稿');
    await wait('field("独立咨询草稿")?.value.includes("refund.month")');
    await check('!all("send").length && !all("run").length');
    assert.deepEqual(await run('all("create")[0].source'), {
      projectKey: 'project',
      sessionId: 'source',
      member: 'codex',
      fingerprint: 'worker',
      candidateId: 'candidate',
      head: '12345abcde987',
    });
    await click('发送给 Gemini');
    const back = '带回 Codex · 月报';
    const choose = async () => {
      await click('带回复核意见');
      await step('selectQuote()');
      await check('el("[data-excerpt]").textContent===chosen');
    };
    await wait('btn("带回复核意见")');
    await step('btn("带回复核意见").focus()');
    await enter();
    await wait('field("引用原文")');
    await check('btn("带给负责人").disabled && btn("带回 Codex · 月报").disabled');
    await step('selectQuote()');
    await shot('return-980-light');
    // The editor has not reached its autosave interval yet.
    await step('editWork("保留当前排版。"); const b=btn("带回 Codex · 月报"); b.click();b.click()');
    await wait('field("工作草稿")?.value.endsWith(chosen)');
    await check(
      'field("工作草稿").value==="保留当前排版。\\n\\n"+chosen && all("appendReview").length===1 && all("open")[0].id==="source" && state.sessions[0].draft==="旧草稿"',
    );
    await shot('appended-980-light');
    await step('go("topic")');
    await choose();
    await click(back);
    await wait('has("末尾已有这段意见")');
    await check('all("appendReview").length===1');
    await step('flags.staleProject=true');
    await click('带给负责人');
    await wait('has("原讨论或项目已变化")');
    await step('flags.staleProject=false');
    await click('带给负责人');
    await check('all("verifyReviewQuote").length===2 && all("verifyReviewQuote")[1].text===chosen');
    await wait('has("已有负责人草稿") && has(chosen) && !has("建议分别验证")');
    await step('session.rounds.push({id:"next",phase:"running"});session.draft="下一轮";refresh();go("topic")');
    await choose();
    await check('has("留给下一轮")');
    await click(back);
    await wait('field("工作草稿")?.value==="下一轮\\n\\n"+chosen');
    await check('!all("steer").length && !all("run").length && all("send").length===1');
    await step('session.rounds.pop();session.draft="保留新稿";refresh();go("topic")');
    await choose();
    await step('flags.saveError=true;editWork("不能丢失");btn("带回 Codex · 月报").click()');
    await wait('has("模拟保存失败")');
    await check('session.draft==="保留新稿" && all("appendReview").length===2');
    await step('flags.saveError=false;flags.slowSave=true;btn("带回 Codex · 月报").click()');
    await wait('has("正在核对")');
    await step('go("work")');
    await step('release();flags.slowSave=false');
    await check('session.draft==="不能丢失" && all("appendReview").length===2');
    await step('flags.hold=true;go("topic")');
    await choose();
    await click(back);
    await wait('all("appendReview").length===3');
    await step('go("work");editWork("同时输入的文字")');
    await step('release();flags.hold=false');
    await wait('session.draft==="同时输入的文字\\n\\n"+chosen');
    await check('all("open").length===2');
    await step(
      'session.rounds.push({...round,id:"new",head:"9876543210"});session.candidateId="new";refresh();go("topic");document.documentElement.dataset.theme="dark"',
    );
    await choose();
    await wait('has("这条意见针对上一版") && btn("带回 Codex · 月报").disabled');
    await check('!all("patch").length');
    await shot('stale-980-dark');
    await step('el("dialog summary").click()');
    await check('has("复核版") && has("当前版") && !all("patch").length');
    await step('el("dialog details details summary").click()');
    await step('set("选择变更文件","ledger.ts")');
    await click('读取差异');
    await wait('field("文件差异原文")?.value==="+chargeMonth"');
    await check('all("patch").length===1 && all("patch")[0].id==="candidate"');
    await click('关闭带回复核意见');
    await step('state.members[0]={...state.members[0],fingerprint:"changed"};refresh()');
    await choose();
    await check('has("成员或配置已变化") && btn("带回 Codex · 月报").disabled');
    await click('关闭带回复核意见');
    await step(
      'topic.note="咨询失败，请检查连接和本机日志。";topic.phase="failed";topic.messages.push({role:"user",id:"q2",text:"只看这个附件",at:3,files:["demo.txt"]});refresh()',
    );
    await wait('has("原问题还在") && has("未自动重发") && has("重新选择附件") && !has("检查连接和本机日志")');
    w.setSize(1440, 900);
    await shot('failure-1440-dark');
    await click('恢复问题到草稿');
    await wait('field("独立咨询草稿").value==="只看这个附件" && has("请重新选择附件")');
    await check('all("send").length===1 && !all("run").length && !all("steer").length');
    assert.deepEqual(errors, []);
    console.log(
      'PASS isolated review transfer, native keyboard, unflushed drafts, duplicate clicks, active worker, races, versions, attachments and recovery.',
    );
    w.destroy();
    app.quit();
  })
  .catch((e) => {
    console.error(e);
    app.exit(1);
  });
