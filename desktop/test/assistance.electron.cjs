// From desktop/ after npm run build:renderer:
// node_modules/.bin/electron test/assistance.electron.cjs [screenshot-directory]
// The renderer has a mock HubClient, no preload, no account access and no network.
const { app, BrowserWindow, screen } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-renderer-'));
const output = path.resolve(process.argv[2] || 'dist/assistance-shots');
const dist = path.resolve(__dirname, '../dist');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
app.setPath('userData', tmp);
app.dock?.hide();
app.on('quit', () => fs.rmSync(tmp, { recursive: true, force: true }));

app
  .whenReady()
  .then(async () => {
    fs.mkdirSync(output, { recursive: true });
    const css = require('./rendererStyle.cjs')(path.join(dist, 'assets'));
    fs.copyFileSync(path.join(dist, 'assets', css), path.join(tmp, 'ui.css'));
    fs.cpSync(path.join(dist, 'mascots'), path.join(tmp, 'mascots'), { recursive: true });
    await require('esbuild').build({
      entryPoints: [path.join(__dirname, 'assistance.fixture.tsx')],
      bundle: true,
      jsx: 'automatic',
      format: 'esm',
      define: { 'process.env.NODE_ENV': '"production"' },
      outfile: path.join(tmp, 'test.js'),
    });
    fs.writeFileSync(
      path.join(tmp, 'index.html'),
      `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'self';style-src 'self' 'unsafe-inline';connect-src 'none';">
    <link rel="stylesheet" href="./ui.css"><div id="root"></div><script type="module" src="./test.js"></script></html>`,
    );
    const win = new BrowserWindow({
      show: false,
      frame: false,
      width: 1360,
      height: 860,
      enableLargerThanScreen: true,
      webPreferences: { sandbox: true, nodeIntegration: false, contextIsolation: true, backgroundThrottling: false },
    });
    const errors = [];
    win.webContents.on('console-message', (event) => {
      if (event.level === 'error') {
        errors.push(event.message);
        console.error(event.message);
      }
    });
    const run = (script) => win.webContents.executeJavaScript(script);
    const step = async (script, ms = 100) => {
      await run(script + ';void 0');
      await wait(ms);
    };
    const check = async (script) => {
      try { assert(await run('Boolean(' + script + ')'), script); }
      catch (error) { throw new Error('Failed UI check '+script, {cause:error}); }
    };
    const click = (selector) => step('el(' + JSON.stringify(selector) + ').click()');
    const button = (name, ms) => step('btn(' + JSON.stringify(name) + ').click()', ms);
    const capture = async (name) => {
      await wait(220);
      // An animated sprite can change frames while decode() is pending.
      // Keep a real missing image fatal and ignore only a replaced frame.
      await run(`Promise.all([...document.images].map(async img=>{
        const src=img.src;
        try { await img.decode() }
        catch { if(img.isConnected && img.src===src && !img.naturalWidth) throw Error('Broken image '+src) }
      })).then(()=>true)`);
      const img = await win.capturePage();
      assert(!img.isEmpty());
      fs.writeFileSync(path.join(output, name + '.png'), img.toPNG());
    };
    const layout = async () => {
      await check(
        'document.documentElement.scrollWidth<=innerWidth && document.documentElement.scrollHeight<=innerHeight',
      );
      await check(
        "Array.from(document.querySelectorAll('main, .help-panel article, .help-panel footer, [data-task]')).every(x=> x.scrollWidth<=x.clientWidth+1 && x.getBoundingClientRect().bottom<=innerHeight+1 || x.hasAttribute('data-task') && x.scrollWidth<=x.clientWidth+1)",
      );
      await check(
        "!document.querySelector('.help-panel') || el('footer').getBoundingClientRect().top > el('article').getBoundingClientRect().top+30",
      );
    };
    const updatesOnly = process.argv.includes('--updates');
    await win.loadFile(path.join(tmp, 'index.html'), {search: updatesOnly ? 'updates' : ''});
    await wait(550);
    await step(`window.el=s=>{const n=document.querySelector(s); if(!n)throw Error('Missing '+s);return n};
    window.btn=t=>{const n=[...document.querySelectorAll('button')].find(b=>b.getClientRects().length && b.textContent.trim().startsWith(t));
      if(!n)throw Error('Missing button '+t); return n};
    window.key=(k,init={})=>document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:k,bubbles:true,...init}));
    window.type=t=>{const n=el('article textarea');n.focus();Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(n,t);n.dispatchEvent(new Event('input',{bubbles:true}))};
    window.drop=(name,text)=>{const dataTransfer=new DataTransfer();dataTransfer.items.add(new File([text],name));
      el('article').dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer}))};
    window.theme=dark=>{if((document.documentElement.dataset.theme==='dark')!==dark)el('button[title^="切换到"]').click()};
    window.last=()=>demo.sent.at(-1);
    theme(false)`);
    await check("el('article h3').innerText.includes('作品集')");
    if (updatesOnly) {
      win.setContentSize(980,640);
      await step(`window.updateBtn=()=>el('aside button[aria-label^="软件更新"]');
        window.dot=()=>updateBtn().querySelector('span[aria-hidden]');
        window.positioned=()=>{const r=updateBtn().getBoundingClientRect();return r.left<25 && r.top>innerHeight-55 &&
        r.right<=updateBtn().nextElementSibling.getBoundingClientRect().left && r.bottom<=innerHeight}`);
      await check("positioned() && !dot() && updateBtn().innerText==='v0.8.1'");
      for (const mode of ['light','dark']) {
        await step("theme("+String(mode==='dark')+");release({})",250);
        await check("positioned() && updateBtn().innerText==='有更新' && dot().getBoundingClientRect().width>=5 && getComputedStyle(dot()).backgroundColor!=='rgba(0, 0, 0, 0)'");
        await capture('update-'+mode);
        await step("updateBtn().click()");
        await check("el('dialog[open]').innerText.includes('发现新版 v0.8.2') && updateCalls.every(x=>x==='status')");
        await step("el('button[aria-label=关闭软件更新]').click()");
        await check("!!dot() && positioned()");
        await step("release({phase:'downloading',received:37,size:100})");
        await check("positioned() && !dot() && updateBtn().innerText==='37%'");
        await step("release({phase:'ready'})");
        await check("positioned() && !!dot() && updateBtn().innerText==='待安装'");
        await step("release({phase:'current',latest:'0.8.1'})");
        await check("positioned() && !dot()");
      }
      assert.deepEqual(errors, []);
      console.log('PASS update notification, location, modal, progress, install and both themes');
      setImmediate(()=>app.quit());
      return;
    }
    await step("el('article').focus();key('2')");
    await check('el(\'[data-choice="1"]\').checked');
    await step("type('保留一段简短的自我介绍。');key('1');key('Enter',{metaKey:true,isComposing:true})");
    await check('demo.sent.length===0 && el(\'[data-choice="1"]\').checked');
    await step("el('main details summary').click()", 200);
    await check("document.body.innerText.includes('已应用到页面模板')");
    await layout();
    await capture('chat-light');
    await step('theme(true)');
    await capture('chat-dark');
    await button('总览');
    await button('按状态');
    await step('demo.requests([demo.cards[0],demo.cards[2]])');
    await check(
      "document.querySelectorAll('[data-task]').length===5 && el('[data-task=copy]').innerText.includes('等待你处理')",
    );
    await check("el('[data-task=review]').innerText.includes('等待前置')");
    await check(
      "el('.studio-character[aria-label*=Claude] img').src.includes('thinking') && el('.studio-character[aria-label*=Codex] img').src.includes('typing')",
    );
    await layout();
    await capture('board-dark');
    await step('theme(false)');
    await capture('board-light');
    await step('demo.requests([demo.cards[0],demo.cards[2],demo.cards[1]])');
    await check(
      "document.querySelectorAll('[data-task]').length===5 && el('[data-task=api]').innerText.includes('等待你处理')",
    );
    await step('demo.requests([demo.cards[0],demo.cards[2]])');
    await click('.studio-character[aria-label*=Gemini]');
    await check("el('article h3').innerText.includes('资料') && document.activeElement===el('article')");
    await step("drop('案例.md','分镜与摄影')");
    await check("el('article').innerText.includes('案例.md')");
    await button('案例.md');
    await check("el('article pre').innerText.includes('分镜与摄影')");
    await capture('attachment-light');
    await step("drop('过大.md','文'.repeat(2700))");
    await check("el('article [role=alert]').innerText.includes('8,000')");
    await step("drop('文件.bin','test')");
    await check("el('article [role=alert]').innerText.includes('TXT')");
    await click('[aria-label="移除资料"]');
    await step("drop('案例.csv','名称,简介')");
    await button('研究笔记', 300);
    await button('去设置');
    await step(`{
      const save = window.agentHub.saveTeam;
      window.agentHub.saveTeam = async () => {
        window.agentHub.saveTeam = save;
        throw new Error('模拟保存失败');
      };
    }`);
    await button('保存团队');
    await check("el('dialog[open]').innerText.includes('模拟保存失败') && !!el('[aria-label=关闭团队提醒]')");
    await button('保存团队');
    for (let attempt=0; attempt<40 && await run("!!document.querySelector('dialog[open]')"); attempt++) await wait(50);
    await check("!document.querySelector('dialog[open], [aria-label=关闭团队提醒]') && !!el('button[title^=项目团队]')");
    await button('我的网站', 300);
    await button('研究笔记', 300);
    await check("!document.querySelector('[aria-label=关闭团队提醒]') && !!el('button[title^=项目团队]')");
    await click('button[aria-label=设置]');
    await click('button[title^=项目团队]');
    await check("!btn('保存团队').disabled");
    await step("el('dialog[open]').close()");
    console.log('PASS team hint, failed save, retry, project switch and reopened team picker');
    await require('./memory.electron.cjs')({ win, step, check, button, click, capture, layout });
    await require('./connections.electron.cjs')({ win, step, check, button, click, capture, layout });
    await require('./usage.electron.cjs')({ win, step, check, button, click, capture });
    await button('我的网站', 300);
    await click('button[aria-label=设置]');
    await button('用量');
    await check("inDialog('均衡').getAttribute('aria-pressed')==='true' && el('#daily-budget').value===''");
    await click('[aria-label="关闭用量中心"]');
    await check("el('article').innerText.includes('案例.csv')");
    await click('[aria-label="上一项请求"]');
    await check("el('[data-choice=\"1\"]').checked && el('article textarea').value.includes('自我介绍')");
    await button('停止此项');
    await step("key('Escape')");
    await check('demo.sent.length===0');
    await button('总览');
    await click('[data-task=assets]');
    await step("key('Enter',{ctrlKey:true});key('Enter',{ctrlKey:true})", 170);
    await check("demo.sent.length===1 && last().file.name==='案例.csv' && last().id==='q2'");
    console.log(
      'PASS queue, drafts across projects, keyboard, task groups, mixed sprites, files, focus and duplicate submit',
    );
    await step('demo.requests([demo.cards[3]])');
    await step("el('article').focus();key('1')");
    await step("key('3')");
    await step("key('Enter',{metaKey:true})", 180);
    await check("last().selection.join(',')==='0,2'");
    await step("demo.requests([{...demo.cards[1],phase:'checking',autoVerify:true}])");
    await click('article input[type=checkbox]');
    await check("last().action==='unwatch'");
    await step('demo.requests([demo.cards[1]])');
    await click('article input[type=checkbox]');
    await check("last().action==='watch'");
    await click('article input[type=checkbox]');
    await check("last().action==='unwatch'");
    await button('验证并继续', 150);
    await check("el('article footer button:last-child').disabled");
    await wait(300);
    await check("el('article [role=alert]').innerText.includes('写入权限')");
    await step('theme(true)');
    await capture('verification-dark');
    await button('重新验证', 420);
    await check("demo.sent.filter(x=>x.action==='verify').length===2");
    await step(
      "demo.requests([{...demo.cards[1],verified:true,verification:{status:'verified',retryable:false,message:'请手动验证当前分支。'}}])",
    );
    await check("el('article').innerText.includes('待手动核对')");
    await button('手动验证并继续', 430);
    await check("last().action==='verify'");
    await step('demo.requests([{...demo.cards[1],repo:undefined,verified:true}])');
    await button('确认继续', 160);
    await check("last().action==='answer' && last().id==='q1'");
    await step(
      "demo.requests([{...demo.cards[1],verification:{status:'failed',code:'checkout_changed',retryable:false,message:'请手动验证。'}}])",
    );
    await check("!btn('手动验证并继续').disabled && !el('article input[type=checkbox]').checked");
    await button('仅保留本地成果', 160);
    await check("last().action==='skip'");
    await step('demo.requests([demo.cards[0]])');
    await step("type('保留这段草稿')");
    await step('demo.recover()');
    await capture('recovery-scoped-dark');
    await button('恢复任务');
    await step('demo.reject();btn("确认恢复").click()', 200);
    await check("el('article [role=alert]').innerText.includes('检查点')");
    await button('放弃全部');
    await button('取消');
    await button('恢复任务');
    await button('确认恢复', 250);
    await check("el('article textarea').value==='保留这段草稿'");
    await click('[data-choice="3"]');
    await step("type('用图文结合的形式')");
    await click('[data-choice="1"]');
    await check("el('article textarea').value==='保留这段草稿'");
    await click('[data-choice="3"]');
    await check("el('article textarea').value==='用图文结合的形式'");
    await step("key('Enter',{metaKey:true})", 160);
    await check("last().action==='answer' && last().id==='new' && last().selection.length===0");
    await step("demo.requests([{...demo.cards[0],phase:'resuming'}])");
    await check("el('article').getAttribute('aria-busy')==='true' && el('article footer button:last-child').disabled");
    await step("demo.requests([{...demo.cards[0],phase:'waiting'}])");
    await button('停止此项');
    await button('确认停止', 180);
    await check("last().action==='decline'");
    await step('demo.recover()');
    await button('放弃本项');
    await button('确认放弃', 180);
    await check("last().action==='dismiss' && demo.all[demo.home].requests.length===1");
    await step('demo.recover()');
    await button('放弃全部');
    await button('确认放弃', 180);
    await check("last().action==='dismissAll'");
    await step(
      "demo.requests([{...demo.cards[0],phase:'interrupted',recovery:{scope:'request',requestIds:['q0'],taskIds:['copy'],canResume:false,reason:'当前目录已改变'}}])",
    );
    await check("btn('恢复任务').disabled && el('article').innerText.includes('当前目录已改变')");
    await step('demo.recover(true)');
    await check("btn('放弃全部 2 项恢复')");
    await step('theme(false)');
    await capture('recovery-light');
    await button('放弃全部');
    await button('确认放弃', 180);
    await check("last().action==='dismiss' && demo.all[demo.home].requests.length===0");
    console.log('PASS watch, unwatch, failed verification, retry, resume, decline scope, legacy recovery');
    await step(`window.beforeTransfer=demo.sent.length;
      window.oldRespond=agentHub.respond;
      window.transfers=[];
      agentHub.helpRecipient=async()=>({original:'claude',candidate:'codex',candidateModel:'review-beta',
        requiresConfirmation:true,confirmation:'a'.repeat(64)});
      agentHub.respond=async(...args)=>{window.transfers.push(args);return oldRespond(...args)};
      demo.requests([{...demo.cards[0],planning:true,phase:'interrupted'}])`, 250);
    await check("el('article').innerText.includes('review-beta') && btn('确认接收方')");
    await button('确认接收方');
    await button('暂不转交');
    await check('demo.sent.length===beforeTransfer && !transfers.length');
    await button('确认接收方');
    await button('确认转交', 320);
    await check("transfers.length===1 && transfers[0][3]==='a'.repeat(64) && last().action==='resume' && !last().text && !last().file");
    await step("agentHub.respond=oldRespond; delete agentHub.helpRecipient;demo.requests([])");
    console.log('PASS changed planning recipient waits for explicit confirmation without forwarding a draft');
    await step("demo.notify(demo.other,'archive','q2')", 360);
    await check("!demo.changes.length && demo.all[demo.other].conversationId==='notes' && document.body.innerText.includes('提醒对应的工作已变化')");
    await button('关闭');
    await step("demo.update({conversationId:'archive',runId:demo.state.runId,requests:[demo.cards[3],demo.cards[2]]},demo.other)");
    await step("demo.notify(demo.other,'archive','q2')", 360);
    await check("!demo.changes.length && el('article h3').innerText.includes('资料')");
    await step("demo.notify(demo.other,'archive','expired')", 180);
    await check("document.body.innerText.includes('提醒对应的工作已变化')");
    await button('关闭');
    await step('demo.update({...demo.state,requests:[demo.cards[2],demo.cards[0]]})');
    await step("demo.notify(demo.home,'portfolio','q0')", 320);
    await check("el('article h3').innerText.includes('作品集') && !document.body.innerText.includes('提醒对应的工作已变化')");
    await step(
      "demo.update({...demo.state,requests:[{...demo.cards[0],query:{...demo.cards[0].query,question:'很长的问题'.repeat(130),options:['甲'.repeat(100),'乙'.repeat(100)]}},demo.cards[2]]})",
    );
    win.setContentSize(980, 640);
    await wait(300);
    await check('innerWidth===980 && innerHeight===640');
    await layout();
    await check("el('article>div').scrollHeight>el('article>div').clientHeight");
    await step('demo.requests([demo.cards[0],demo.cards[2]])');
    await capture('minimum-light');
    await step('theme(true)');
    await layout();
    await capture('minimum-dark');
    await button('总览');
    await button('按状态');
    await layout();
    await capture('minimum-board');
    await click('[data-task=copy]');
    const { width, height } = screen.getPrimaryDisplay().size;
    if (process.platform === 'darwin') win.setSimpleFullScreen(true);
    else win.setFullScreen(true);
    await wait(600);
    const full = win.isSimpleFullScreen() || win.isFullScreen();
    if (!full) win.setContentSize(width, height);
    await step("document.documentElement.setAttribute('data-fullscreen','')", 230);
    console.log('Fullscreen', full, await run('[innerWidth,innerHeight]'), 'display', width, height);
    await layout();
    await capture('fullscreen-dark');
    await step('theme(false)');
    await layout();
    await capture('fullscreen-light');
    await require('./desktop.electron.cjs')({win,tmp,step,wait,button,check,click,capture,layout});
    assert.deepEqual(errors, []);
    console.log('PASS conversation notification, expired request, long text, layout and both themes', output);
    // Let macOS finish tearing down the temporary tray and its window first.
    // A synchronous app.exit() can re-enter JS during native window destruction.
    setImmediate(() => app.quit());
  })
  .catch(async (err) => {
    console.error(err);
    const win = BrowserWindow.getAllWindows()[0];
    if (win) {
      console.error(await win.webContents.executeJavaScript('document.body.innerText.slice(-750)'));
      fs.writeFileSync(path.join(output, 'failure.png'), (await win.capturePage()).toPNG());
    }
    app.exit(1);
  });
