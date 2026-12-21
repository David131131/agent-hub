// From the repository root after npm run build:renderer --prefix desktop:
// desktop/node_modules/.bin/electron desktop/test/desktopChecksUI.electron.cjs [screenshot-directory]
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'desktopChecksUI-'));
const output = process.argv[2] && path.resolve(process.argv[2]);
const timeout=setTimeout(()=>{console.error('desktopChecksUI timed out');app.exit(1);},90000);
app.on('will-quit',()=>clearTimeout(timeout));
app.setPath('userData',tmp);
app.dock?.hide();
app.on('quit',()=>fs.rmSync(tmp,{recursive:true,force:true}));
const delay=ms=>new Promise(r=>setTimeout(r,ms));

app.whenReady().then(async()=>{
  const assets=path.resolve(__dirname,'../dist/assets');
  const style=fs.readdirSync(assets).find(n=>n.endsWith('.css'));
  fs.copyFileSync(path.join(assets,style),path.join(tmp,'theme.css'));
  await require('esbuild').build({
    entryPoints:[path.join(__dirname,'desktopChecksUI.fixture.jsx')],bundle:true,jsx:'automatic',format:'esm',
    outfile:path.join(tmp,'app.js'),define:{'process.env.NODE_ENV':'"production"'},
  });
  const html=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8').split('<body>')[0];
  fs.writeFileSync(path.join(tmp,'index.html'),html+'<body><link rel="stylesheet" href="theme.css"><div id="root"></div><script type="module" src="./app.js"></script></body></html>');
  const w = new BrowserWindow({width:980,height:640,frame:false,show:false,enableLargerThanScreen:true,
    webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true,backgroundThrottling:false}});
  const run=async js=>w.webContents.executeJavaScript(js).catch(async error=>{
    console.error('Failed script:',js,errors,await w.webContents.executeJavaScript('document.body.innerText.slice(0,500)'));
    throw error;
  });
  const errors=[];
  w.webContents.on('console-message',event=>{if(event.level==='error' && !event.message.includes('favicon')) errors.push(event.message);});
  await w.loadFile(path.join(tmp,'index.html'));
  const step=async js=>{
    await run('(()=>{'+js+'})()');
    await run('new Promise(resolve=>{setTimeout(()=>resolve(true),120);requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true)))})');
  };
  const check=async js=>{
    if(!await run('!!('+js+')')) throw Error(js+'\n'+await run('document.body.innerText.slice(0,650)'));
  };
  const wait=async js=>{
    for(let n=0;n<120;n++){
      if(await run('!!('+js+')')) return;
      await delay(40);
    }
    await check(js);
  };
  const click=async label=>{
    const name=JSON.stringify(label);
    await wait('btn('+name+') && !btn('+name+').matches(":disabled")');
    await step('btn('+name+').click()');
  };
  const key=async key=>{
    w.webContents.sendInputEvent({type:'keyDown',keyCode:key});
    w.webContents.sendInputEvent({type:'char',keyCode:key});
    w.webContents.sendInputEvent({type:'keyUp',keyCode:key});
    await delay(90);
  };
  const shot=async name=>{
    await delay(130);
    await check(`!el('button button') && [...document.querySelectorAll('dialog[open],[data-desktop-checks], [data-desktop-checks] section, [data-desktop-checks] footer')]
      .every(n=>n.scrollWidth<=n.clientWidth+1 && n.getBoundingClientRect().bottom<=innerHeight+1)`);
    if(!output)return;
    fs.mkdirSync(output,{recursive:true});
    fs.writeFileSync(path.join(output,name+'.png'),(await w.capturePage()).resize({width:w.getContentSize()[0]}).toPNG());
  };

  const launch=async()=>{
    await wait('window.ready && box("启用桌面验收") && !btn("试运行应用").disabled');
    await check('!box("启用桌面验收").checked');
    await step('box("启用桌面验收").click()');
    await click('试运行应用');
    await wait('has("进程已启动") && btn("手动检查") && !btn("手动检查").disabled');
    await check('all("launch").at(-1).desktop===true');
  };
  const start=async()=>{
    await click('开始验收');
    await wait('has("正在验收") && btn("暂停")');
  };
  const stop=async()=>{
    const count=await run('all("quit").length');
    await click('停止验收');
    await wait('has("已停止") && btn("复跑全部")');
    await check('all("control").at(-1).command==="stop" && all("quit").length==='+count+' && has("进程已启动")');
  };
  const close=async()=>{
    await click('关闭运行控制台');
    await wait('!el("dialog[open]")');
  };

  await wait('window.ready && btn("试运行应用")');
  await click('试运行应用');
  await check('!("desktop" in all("launch")[0]) && !btn("开始验收")');
  await click('桌面验收');
  await click('手动检查');
  await step('el("section input").click()');
  await check('has("不计入自动通过") && !has("检查通过") && !all("start").length');
  await click('返回编辑');
  await click('收起验收');
  await check('btn("反馈到草稿")');
  await click('停止运行');
  await step('flags.window="waiting"');
  await launch();
  await check('has("等待窗口就绪") && !btn("开始验收")');
  await step('flags.window="manual"');
  await wait('has("无法确认窗口") && !btn("开始验收")');
  await step('flags.window="ready"');
  await wait('has("窗口已就绪") && btn("开始验收")');
  await check('!box("允许本次").checked && has("尚未验证")');
  w.webContents.focus();
  await step('btn("添加步骤").focus()');
  await check('document.activeElement===btn("添加步骤")');
  await key('Space');
  await wait(`el('[aria-label="步骤 2"]')`);
  await check('btn("开始验收").disabled && btn("保存步骤").disabled');
  await step('change("步骤 2","tab")');
  await step('change("目标 2","交易明细");change("预期 2","全部交易")');
  await click('添加步骤');
  await step('change("步骤 3","search")');
  await step('change("预期 3","测试账单")');
  await shot('plan-light');
  await click('保存步骤');
  await check('all("save").length===1 && all("save")[0].steps.length===3 && has("已保存")');
  for(let i=0;i<5;i++) await click('添加步骤');
  await check('btn("添加步骤").disabled && btn("开始验收").disabled');
  for(let i=8;i>3;i--) await click('移除步骤 '+i);
  await step('flags.deny=true;box("允许本次").click()');
  await click('开始验收');
  await wait('has("已拒绝桌面验收授权")');
  await check('!box("允许本次").checked && !all("status").length && !all("shot").length');
  await step('flags.deny=false;flags.pauseError=true');
  await start();
  await click('暂停');
  await wait('has("暂停请求失败")');
  await delay(620);
  await check('has("暂停请求失败") && btn("暂停")');
  await step('flags.pauseError=false;flags.delayPoll=true');
  await wait('!!flags.unblock');
  await click('暂停');
  await step('flags.delayPoll=false;flags.unblock()');
  await check('has("已暂停") && btn("继续验收") && all("start").length===2');
  await click('手动接管');
  await check('has("登录页") && has("只核对当前结果") && !btn("查看截图") && !all("shot").length');
  await shot('takeover-light');
  await click('运行日志');
  await check('has("演示数据") && btn("停止验收")');
  await click('返回验收');
  await click('继续验收');
  await check('has("正在验收") && all("start").length===2 && all("control").map(e=>e.command).join(",")==="pause,pause,takeover,resume"');
  await step('update("manual")');
  await wait('has("等待你操作")');
  await stop();
  await check('has("已跳过") && !btn("复跑失败项")');
  await click('复跑全部');
  await check('!box("允许本次").checked && all("start").length===2');
  console.log('PASS launch opt-in, fallback, readiness, keyboard, plan, denial, stale poll, pause, takeover, login wait, resume and stop');

  await step('document.documentElement.dataset.theme="dark";box("允许本次").click()');
  await start();
  await check('all("start").at(-1).capture && all("start").at(-1).steps.every(s=>!s.state && !s.shot)');
  await step('update("failed")');
  await wait('btn("复跑失败项")');
  await step('change("对比报告","history")');
  await check('has("没有匹配项") && has("预期") && has("实际") && has("候选版本 A") && has("候选版本 B") && !all("shot").length');
  await check('btn("起草修复").getBoundingClientRect().bottom<=el("footer").getBoundingClientRect().top');
  await shot('report-dark');
  await click('复跑失败项');
  await check('!box("允许本次").checked && has("3 / 8") && all("start").length===3');
  await start();
  await check('!all("start").at(-1).capture && all("start").at(-1).steps.map(s=>s.action).join(",")==="window,tab,search"');
  await step('update("passed")');
  await wait('has("检查通过")');
  await check('has("对照") && has("未显示") && !btn("起草修复") && !btn("复跑失败项")');
  await click('返回编辑');
  await step('change("本次会话报告","history")');
  await check('!btn("查看截图") && btn("起草修复")');
  await click('起草修复');
  await wait('!el("dialog")');
  await check('all("draft").length===1 && !all("draft")[0].size && all("draft")[0].text.includes("候选版本 A") && all("draft")[0].text.includes("没有匹配项")');
  console.log('PASS failed-only rerun, comparison, previous versions and text draft');

  await step('render()');
  await launch();
  await check('has("3 / 8") && !box("允许本次").checked');
  await step('box("允许本次").click()');
  await start();
  await step('update("failed")');
  await wait('btn("查看截图")');
  await click('查看截图');
  await wait('!!box("随草稿附带")');
  await check('!box("随草稿附带").checked && all("shot").length===1');
  console.log('PASS reloaded plan and preview');
  w.setSize(1376,900);
  await step('el("section").scrollTop=el("section").scrollHeight;flags.draftError=true');
  await click('起草修复');
  await check('has("请切回对话模式") && all("draft").length===1');
  await step('flags.draftError=false;box("随草稿附带").click()');
  await shot('evidence-dark');
  await click('起草修复');
  await wait('!el("dialog")');
  await check('all("draft").length===2 && all("draft")[1].type==="image/png" && all("draft")[1].size>0');
  console.log('PASS explicit evidence opt-in, preview, draft error and attachment');

  await step('render()');
  await launch();
  await start();
  await step('render("/other","new")');
  await wait('all("control").at(-1).command==="stop" && all("quit").at(-1).id===all("start").at(-1).runtimeId');
  await launch();
  await check('!has("候选版本 B") && !has("3 / 8") && !el("select[aria-label=本次会话报告]")');
  await start();
  await click('停止运行');
  await wait('all("control").at(-1).id===("audit-"+(all("start").length-1)) && all("control").at(-1).command==="stop"');
  await launch();
  await start();
  const exited=await run('all("start").at(-1).runtimeId');
  await step('flags.exited=true');
  await wait('has("已退出") && !btn("停止验收") && all("control").at(-1).id===("audit-"+(all("start").length-1))');
  await step('flags.exited=false;flags.confirm=true');
  await launch();
  await click('开始验收');
  await wait('has("等待授权") && btn("停止验收") && !btn("暂停")');
  await step('update("stopped")');
  await wait('btn("复跑全部") && has("未执行验收")');
  await check('!btn("查看截图") && !btn("起草修复")');
  await click('复跑全部');
  await step('flags.confirm=false;flags.hold=true');
  await step('btn("开始验收").click();btn("开始验收").click()');
  await wait('!!flags.release && has("等待授权")');
  await close();
  await step('flags.release()');
  await wait('all("control").at(-1).id===("audit-"+(all("start").length-1)) && all("control").at(-1).command==="stop"');
  // An exited process must not receive a second shutdown request.
  await check('all("quit").length===all("launch").length-1 && new Set(all("quit").map(e=>e.id)).size===all("quit").length');
  assert.ok(!await run('all("quit").some(e=>e.id==='+JSON.stringify(exited)+')'));
  console.log('PASS switching project, stopping trial, process exit, late confirmation and close');
  assert.deepEqual(errors,[]);
  w.destroy();
  app.quit();
}).catch(e=>{ console.error(e); app.exit(1); });
