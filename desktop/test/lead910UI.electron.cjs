// From the repository root after npm run build:renderer --prefix desktop:
// desktop/node_modules/.bin/electron desktop/test/lead910UI.electron.cjs [screenshot-directory]
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'lead910UI-'));
const output = process.argv[2] && path.resolve(process.argv[2]);
const timeout=setTimeout(()=>{console.error('lead910UI timed out');app.exit(1);},90000);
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
    entryPoints:[path.join(__dirname,'lead910UI.fixture.jsx')],bundle:true,jsx:'automatic',format:'esm',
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
    await check(`!el('button button') && [...document.querySelectorAll('main,fieldset,[data-lead-route],[data-planning-recovery],[data-coordination],[data-request-usage]')]
      .every(n=>n.scrollWidth<=n.clientWidth+1 && (n!==el('main')||n.getBoundingClientRect().bottom<=innerHeight+1))`);
    if(!output)return;
    fs.mkdirSync(output,{recursive:true});
    fs.writeFileSync(path.join(output,name+'.png'),(await w.capturePage()).resize({width:w.getContentSize()[0]}).toPNG());
  };


  const doubleClick=async label=>step('const b=btn('+JSON.stringify(label)+'); b.click(); b.click()');
  const enter=async selector=>{
    await step('el('+JSON.stringify(selector)+').focus()');
    for(const type of ['keyDown','char','keyUp']) w.webContents.sendInputEvent({type,keyCode:'Enter'});
  };
  const expand=async()=>{await wait('el("[data-request-usage]")');await step('el("[data-request-usage] summary").click()');};
  await wait('window.btn && btn("核对分工与授权")');
  await check('!events.length && has("Gemini") && has("额外规划调用 0 次") && !el("details").open');
  await enter('[data-lead-route] summary');
  await wait('el("[data-lead-route] details").open');
  await check('el("details p").textContent.includes("macOS")');
  await shot('route-light');
  await step('el("input:checked").focus()');
  for(const type of ['keyDown','keyUp']) w.webContents.sendInputEvent({type,keyCode:'Right'});
  await wait('el("input:checked").value==="economy"');
  await step('el("input[value=deep]").click()');
  await check('has("完整规划")');
  await step('el("input[value=manual]").click()');
  await check('has("由你选择成员") && eventCount("mode")===3 && !eventCount("open")');
  await enter('[data-lead-route] button');
  await wait('eventCount("open")===1');
  await click('恢复原需求到草稿');
  await check('el("textarea").value===events.at(-1).request && eventCount("restore")===1');
  await step('show("route","en",true)');
  await check('has("Local recommendation") && btn("Restore request to draft").disabled && el("input").matches(":disabled")');
  await step('el("input[value=deep]").click();el("button").click()');
  await check('eventCount("mode")===3 && eventCount("open")===1');
  await step('show("route","en",false,true)');
  await step('el("details summary").click()');
  await check('el("details p").textContent.length>1200 && el("details p").scrollHeight>el("details p").clientHeight');
  await step('el("[data-lead-route]").scrollIntoView({block:"center"})');
  await check('btn("Restore request to draft").getBoundingClientRect().bottom<=innerHeight');
  await shot('route-narrow-dark');
  await step('show("missing")');
  await check('has("待选择成员") && !btn("恢复原需求到草稿")');
  await step('show("other")');
  await check('!el("[data-lead-route]")');
  await step('show("defer")');
  await doubleClick('恢复原需求到草稿');
  await check('eventCount("restore")===2 && btn("正在恢复…").disabled');
  await step('show("absent");finish()');
  await check('!el("textarea").value && has("此次规划用量未报告") && !has("0 Token")');
  await step('show("reject")');
  await click('恢复原需求到草稿');
  await check('has("草稿恢复失败") && !el("textarea").value && !btn("恢复原需求到草稿").disabled');
  await step('show("failure","en")');
  await expand();
  await check('has("Gemini could not") && has("4,220 Token") && has("Failed calls") && has("Cache") && has("switch Leads")');
  await shot('recovery-dark');
  await click('Restore request to draft');
  await check('el("textarea").value.includes("README") && eventCount("restore")===4');
  await step('show("failure")');
  await wait('has("Gemini 未返回有效的执行计划。")');
  await check('!el("textarea").value && has("可切换负责人") && has("规划 1 次 · 4,220 Token · 失败 1 次")');
  await shot('recovery-light');
  await step('show("progress")');
  await wait('el("[data-request-usage]")');
  await check('has("完整需求用量") && has("21,700 Token") && has("规划 2 次") && has("执行阶段") && has("未上报 1 次")');
  await expand();
  await step('el("[data-request-usage] details summary").click()');
  await check('has("执行阶段 · 已调用 1 / 6") && has("12,000") && has("4,220 Token") && has("28.1 秒") && has("7.6 秒") && has("Token 未报告") && has("17,480 Token")');
  await shot('request-light');
  await step('show("local","en")');
  await expand();
  await check('has("0 planning calls · 0 Token") && has("17,480 Token") && !has("Incomplete reporting")');
  await shot('request-dark');
  await step('show("old")');
  await expand();
  await check('has("规划记录缺失") && !has("规划 0 次") && has("需求总耗时 · 未报告")');
  await check('events.every(e=>["mode","open","restore","status"].includes(e.type)) && eventCount("open")===1');
  assert.deepEqual(errors,[]);
  console.log('PASS decision modes, keyboard, local consent, draft-only recovery, failures and usage · zh/en · 980×640');
  w.destroy();
  app.quit();
}).catch(error=>{console.error(error);app.exit(1);});
