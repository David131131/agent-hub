// From the repository root after npm run build:renderer --prefix desktop:
// desktop/node_modules/.bin/electron desktop/test/lead97UI.electron.cjs [screenshot-directory]
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'lead97UI-'));
const output = process.argv[2] && path.resolve(process.argv[2]);
const timeout=setTimeout(()=>{console.error('lead97UI timed out');app.exit(1);},90000);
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
    entryPoints:[path.join(__dirname,'lead97UI.fixture.jsx')],bundle:true,jsx:'automatic',format:'esm',
    outfile:path.join(tmp,'app.js'),define:{'process.env.NODE_ENV':'"production"'},
  });
  fs.cpSync(path.join(__dirname,'../public/mascots'),path.join(tmp,'mascots'),{recursive:true});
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
  const shot=async name=>{
    await delay(130);
    await check(`!el('button button') && [...document.querySelectorAll('dialog[open],main,[data-coordination]')]
      .every(n=>n.scrollWidth<=n.clientWidth+1 && (n.hasAttribute('data-coordination')||n.getBoundingClientRect().bottom<=innerHeight+1))`);
    if(!output)return;
    fs.mkdirSync(output,{recursive:true});
    fs.writeFileSync(path.join(output,name+'.png'),(await w.capturePage()).resize({width:w.getContentSize()[0]}).toPNG());
  };


  const doubleClick=async label=>step('const b=btn('+JSON.stringify(label)+'); b.click(); b.click()');
  const dark=async value=>step('document.documentElement.dataset.theme="'+(value?'dark':'light')+'"');
  await wait('window.btn && btn("核对授权")');
  await dark(false);
  await check('has("依次执行") && has("src/filters.ts") && has("切换项目后仍保留原有筛选条件")');
  await shot('plan-light');
  await click('核对授权');
  await check('has("src/filters.ts") && has("核对本次授权")');
  await click('取消');
  await click('调整分工');
  await click('移除任务 2');
  await click('返回计划');
  await check('has("单人执行") && !has("src/filters.ts") && !all("start").length');
  await step('show("parallel")');
  await wait('has("允许并行") && has("各自推进")');
  await step('show("single","en")');
  await wait('has("One member") && has("Archived projects stay hidden")');
  await dark(true);
  await shot('plan-dark-en');

  await step('show("running")');
  await wait('btn("前往协助") && clocks.size===1');
  await check('has("需我处理 1 项") && has("正在等待协助") && btn("停止全部")');
  await click('处理协助');
  await click('前往协助');
  await check('all("help").length===2 && all("help").every(e=>e.id==="run-1")');
  await step('el("[data-criteria] summary").focus()');
  for(const type of ['keyDown','char','keyUp']) w.webContents.sendInputEvent({type,keyCode:'Enter'});
  await wait('el("[data-criteria]").open');
  await check('has("自动检查通过，业务目标待人工验收") && has("951a222dd0")');
  await shot('running-dark');
  await click('核对证据');
  await check('has("版本与证据") && has("run-0")');
  await click('关闭版本与证据');
  await step('visibility(true)');
  await check('clocks.size===0');
  const before=await run('all("status").length');
  await step('pulse()');
  await delay(220);
  assert.equal(await run('all("status").length'),before);
  await step('visibility(false)');
  await wait('clocks.size===1 && all("status").length==='+ (before+1));
  await step('data.record.advice.signals=[{kind:"quiet",taskId:"view"}];pulse()');
  await wait('btn("定位原会话") && has("近期没有新进展")');
  await check('!btn("处理协助") && !all("stop").length');
  await step('data.record.tasks[0].evidence="stale"; pulse()');
  await wait('has("旧版本，仅供参考")');
  await check('!btn("预览版本") && !btn("审阅候选") && !has("自动检查通过，业务目标待人工验收")');

  const offer='调整分工草稿';
  const confirm='确认生成独立草稿';
  const choose=async()=>{
    await click(offer);
    await check('btn("确认生成独立草稿").disabled && !field("接收成员").value && field("接收成员").options[2].disabled');
    await step('change("接收成员","gemini")');
  };
  await dark(false);
  await step('show("failed")');
  await wait('btn("调整分工草稿") && clocks.size===0');
  await step('el("[data-criteria] summary").click()');
  await shot('checks-light');
  await click('查看失败依据');
  await check('has("版本与证据") && has("run-1")');
  await click('关闭版本与证据');
  await choose();
  await check('el("dialog pre").textContent===data.record.advice.offers[0].text && !has("private work instruction")');
  await shot('draft-light');
  await click('取消');
  await check('!all("reassign").length');
  await choose();
  await step('data.record.advice.offers[0].revision="expired"');
  await click(confirm);
  await wait('has("分工或成员已变化") && !el("dialog[open]")');
  await check('!all("reassign").length');
  await click('重新核对');
  await choose();
  await step('flags.delay="status"');
  await click(confirm);
  await wait('delayed.length===1');
  await step('show("failed","zh-CN","/other")');
  await wait('!el("dialog[open]") && btn("调整分工草稿")');
  await step('delayed.shift()()');
  await check('!all("reassign").length && !all("open").length');
  await choose();
  await doubleClick(confirm);
  await wait('btn("打开独立草稿 · gemini")');
  assert.deepEqual(await run('all("reassign")'),[{type:'reassign',id:'assignment',taskId:'view',revision:'offer',member:'gemini',fingerprint:'recipient'}]);
  await check('!btn("调整分工草稿") && !all("open").length');
  await click('打开独立草稿 · gemini');
  await check('all("open")[0].id==="fresh-draft"');

  await step('show("failed","en")');
  await dark(true);
  await wait('btn("Reassign via draft")');
  await step('el("[data-criteria] summary").click()');
  await check('has("Acceptance checklist") && has("Automated checks passed") && has("Check failed")');
  await shot('checks-dark-en');
  await click('Reassign via draft');
  await step('change("Recipient","gemini");flags.badReceipt=true');
  await shot('draft-dark-en');
  await click('Confirm independent draft');
  await wait('has("destination of the new draft is unconfirmed")');
  await click('Check again');
  await wait('!el("[role=alert]")');
  await check('!btn("Open independent draft · gemini")');
  await check('all("open").length===1 && !all("start").length && !all("draft").length && !all("repair").length && !all("stop").length && !all("consult").length');
  assert.deepEqual(errors,[]);
  console.log('PASS Lead guidance · keyboard controls, scoped criteria, draft receipts, hidden window, zh/en 980×640 offline');
  w.destroy();
  app.quit();
}).catch(error=>{console.error(error);app.exit(1);});
