// From the repository root after npm run build:renderer --prefix desktop:
// desktop/node_modules/.bin/electron desktop/test/desktopRepairsUI.electron.cjs [screenshot-directory]
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'desktopRepairsUI-'));
const output = process.argv[2] && path.resolve(process.argv[2]);
const timeout=setTimeout(()=>{console.error('desktopRepairsUI timed out');app.exit(1);},90000);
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
    entryPoints:[path.join(__dirname,'desktopRepairsUI.fixture.jsx')],bundle:true,jsx:'automatic',format:'esm',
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
    await check(`!el('button button') && [...document.querySelectorAll('dialog[open],[data-desktop-checks], [data-desktop-checks] section, [data-desktop-checks] footer, [data-repairs], [data-repairs] footer')]
      .every(n=>n.scrollWidth<=n.clientWidth+1 && n.getBoundingClientRect().bottom<=innerHeight+1)`);
    if(!output)return;
    fs.mkdirSync(output,{recursive:true});
    fs.writeFileSync(path.join(output,name+'.png'),(await w.capturePage()).resize({width:w.getContentSize()[0]}).toPNG());
  };

  const launch = async () => {
    await click('试运行候选版本');
    await wait('box("启用桌面验收") && btn("试运行应用")');
    await step('box("启用桌面验收").click()');
    await click('试运行应用');
    await step('box("允许本次").click()');
    await click('开始验收');
    await wait('btn("起草修复") && has("未显示匹配的明细")');
  };

  await wait('window.ready && btn("修复记录")');
  await launch();
  await check('btn("修复并复验").disabled && !all("prepare").length && !all("list").length');
  await step('change("按历史验收状态筛选","failed")');
  await check('el("select[aria-label=本次会话报告]").options.length===2');
  await step('change("本次会话报告","archive-1")');
  await check('has("历史验收") && !btn("修复并复验") && btn("起草修复")');
  await step('change("按历史验收状态筛选","passed")');
  await check('btn("修复并复验") && !all("prepare").length');
  await step('change("按历史验收状态筛选","")');
  await step('box("选择修复").focus()');
  w.webContents.focus();
  await key('Space');
  await check('box("选择修复").checked');
  await shot('select-light');
  await step('flags.bad=true');
  await click('修复并复验');
  await wait('has("来源已变化")');
  await check('!all("start").length && !all("shot").length');
  await step('flags.bad=false;flags.empty=true');
  await click('重新预检');
  await check('has("次数已用完") && !all("start").length');
  await step('flags.empty=false');
  await click('重新预检');
  await check('all("prepare").at(-1).selected.join()==="2" && all("prepare").at(-1).conversationId==="current" && has("14 次") && btn("继续确认").disabled');
  await step('change("执行成员","codex")');
  await check('!all("shot").length && !all("start").length');
  await click('预览第 3 步截图');
  await wait('box("将这张截图") && !box("将这张截图").disabled');
  await check('!box("将这张截图").checked');
  await shot('prepare-light');
  await step('box("将这张截图").click();change("执行成员","claude");flags.reject=true');
  await check('!box("将这张截图") && !btn("预览第 3 步截图")');
  await click('继续确认');
  await wait('has("已取消确认") && btn("重新预检")');
  await check('all("start").length===1 && !("attachIndex" in all("start")[0]) && all("start")[0].agent==="claude"');
  await step('flags.reject=false');
  await click('重新预检');
  await step('change("执行成员","codex")');
  await click('预览第 3 步截图');
  await wait('box("将这张截图") && !box("将这张截图").disabled');
  await step('box("将这张截图").click()');
  await step('btn("继续确认").click();btn("继续确认")?.click()');
  await wait('btn("结束试运行并查看记录")');
  await check('all("start").length===2 && all("start")[1].attachIndex===2 && all("start")[1].token!==all("start")[0].token && !all("quit").length');
  await click('结束试运行并查看记录');
  await wait('btn("停止修复") && has("正在修复")');
  await check('all("quit").length===1 && !all("control").length && !all("replay").length');
  console.log('PASS keyboard, failed-only selection, source and budget, attachment reset, decline, duplicate submission and trial shutdown');

  await click('关闭修复记录');
  await step('update("ready");render()');
  await click('修复记录');
  await wait('btn("开始复验")');
  await check('!box("仅失败项").checked && !all("replay").length && !all("control").length && has("1,830 Token")');
  await step('change("按修复状态筛选","failed")');
  await check('has("没有符合条件") && !btn("开始复验")');
  await step('change("按修复状态筛选","ready")');
  await check('btn("开始复验")');
  await step('change("按修复状态筛选","");flags.block=true');
  await click('开始复验');
  await wait('has("请先结束原试运行")');
  await check('!all("replay")[0].partial && all("replay").length===1');
  await step('flags.block=false;box("仅失败项").click()');
  await check('has("第 1 至 3 步")');
  await click('开始复验');
  await wait('btn("暂停")');
  await check('all("replay").at(-1).partial && all("replay").at(-1).id==="fix-1"');
  await step('flags.delay=true');
  await wait('!!flags.release');
  await click('暂停');
  await step('flags.release()');
  await check('has("已暂停") && btn("继续复验")');
  await click('手动接管');
  await wait('has("需要登录")');
  await shot('takeover-light');
  await click('继续复验');
  await check('all("replay").length===2 && all("control").map(e=>e.command).join(",")==="pause,takeover,resume"');
  await step('update("passed","passed")');
  await wait('btn("复验全部")');
  await check('has("所测步骤通过") && !box("仅失败项") && !all("review").length');
  await step('change("按修复状态筛选","passed")');
  await check('has("没有符合条件")');
  await step('change("按修复状态筛选","partial")');
  await check('btn("复验全部")');
  await step('change("按修复状态筛选","")');
  await click('复验全部');
  await wait('btn("停止复验")');
  await step('update("passed","passed");document.documentElement.dataset.theme="dark"');
  await wait('btn("查看改动与采纳") && has("已显示总计")');
  await check('!btn("开始复验") && !all("review").length && has("未显示匹配的明细") && has("已显示匹配的明细")');
  await shot('comparison-dark');
  await click('查看改动与采纳');
  await check('all("review").length===1 && all("review")[0].id==="fixed-02" && !el("dialog")');
  console.log('PASS reopen without auto-start, history filter, partial coverage, out-of-order poll, takeover, full comparison and review');

  await step('flags.delay=true;delete flags.release');
  await click('修复记录');
  await wait('!!flags.release');
  await step('render("/demo/Other","other")');
  await click('修复记录');
  await step('flags.release()');
  await wait('has("没有符合条件")');
  await check('!has("fixed-02") && !btn("查看改动与采纳")');
  await step('render("/demo/Ledger","other")');
  await click('修复记录');
  await wait('has("没有符合条件")');
  await step('render()');
  await click('修复记录');
  await click('清理记录');
  await click('取消');
  await check('all("control").length===3');
  await click('清理记录');
  await click('确认清理');
  await wait('has("没有符合条件")');
  await check('all("control").at(-1).command==="clear" && all("review").length===1');
  await click('关闭修复记录');
  await launch();
  await step('box("选择修复").click()');
  await click('修复并复验');
  await step('change("执行成员","claude")');
  await click('继续确认');
  await click('关闭运行控制台');
  await click('修复记录');
  await click('停止修复');
  await wait('has("本轮已停止")');
  await check('all("control").at(-1).command==="stop" && all("start").length===3');
  await click('关闭修复记录');
  await step('update("ready")');
  await click('修复记录');
  await click('开始复验');
  await click('停止复验');
  await wait('has("本轮已停止")');
  await check('all("control").at(-1).command==="stop" && all("start").length===3');
  await click('关闭修复记录');
  await launch();
  await click('起草修复');
  await check('all("draft").length===1 && all("start").length===3 && !all("unexpected").length');
  console.log('PASS stale project, conversation switch, cleanup confirmation, independent stop and draft fallback');
  await step('flags.native=true');
  await launch();
  await step('box("选择修复").click()');
  await click('修复并复验');
  await step('change("执行成员","claude")');
  await click('继续确认');
  await wait('has("等待系统确认修复范围")');
  await step('update("stopped")');
  await wait('has("已取消，未调用模型") && btn("返回报告")');
  await click('返回报告');
  await check('btn("起草修复") && all("start").length===4');
  await click('关闭运行控制台');
  console.log('PASS delayed OS confirmation refusal without another submission');
  assert.deepEqual(errors,[]);
  w.destroy();
  app.quit();
}).catch(e=>{console.error(e);app.exit(1);});
