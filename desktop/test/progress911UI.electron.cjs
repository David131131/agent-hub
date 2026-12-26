// From the repository root after npm run build:renderer --prefix desktop:
// desktop/node_modules/.bin/electron desktop/test/progress911UI.electron.cjs [screenshot-directory] [--real-clock]
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'progress911UI-'));
const realClock = process.argv.includes('--real-clock');
const output = process.argv[2] && process.argv[2]!=='--real-clock' && path.resolve(process.argv[2]);
const timeout=setTimeout(()=>{console.error('progress911UI timed out');app.exit(1);},realClock?400000:90000);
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
    entryPoints:[path.join(__dirname,'progress911UI.fixture.jsx')],bundle:true,jsx:'automatic',format:'esm',
    outfile:path.join(tmp,'app.js'),define:{'process.env.NODE_ENV':'"production"'},
  });
  const html=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8').split('<body>')[0];
  fs.writeFileSync(path.join(tmp,'index.html'),html+'<body><link rel="stylesheet" href="theme.css"><div id="root"></div><script type="module" src="./app.js"></script></body></html>');
  const createWindow = () => new BrowserWindow({width:980,height:640,frame:false,show:false,enableLargerThanScreen:true,
    webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true,backgroundThrottling:false}});
  let w = createWindow();
  const run=async js=>w.webContents.executeJavaScript(js).catch(async error=>{
    console.error('Failed script:',js,errors,await w.webContents.executeJavaScript('document.body.innerText.slice(0,500)'));
    throw error;
  });
  const errors=[];
  const trackErrors=()=>w.webContents.on('console-message',event=>{if(event.level==='error' && !event.message.includes('favicon')) errors.push(event.message);});
  trackErrors();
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
    await check(`!el('button button') && [...document.querySelectorAll('main,aside,section,footer,dialog[open],[data-work-scene],[data-request-usage],[data-round-usage]')]
      .every(n=>n.scrollWidth<=n.clientWidth+1 && (n!==el('main')||n.getBoundingClientRect().bottom<=innerHeight+1))`);
    if(!output)return;
    fs.mkdirSync(output,{recursive:true});
    fs.writeFileSync(path.join(output,name+'.png'),(await w.capturePage()).resize({width:w.getContentSize()[0]}).toPNG());
  };

  await wait('window.btn && has("执行中") && has("客户端尚未报告工具明细")');
  await check('!has("等待成员执行") && !has("近 5 分钟") && !has("0 Token")');
  const first=await run('el("[role=timer]").innerText');
  await delay(1500);
  await check('el("[role=timer]").innerText!=='+JSON.stringify(first));
  await shot('working-light');
  if (realClock) {
    console.log('Observing a full quiet interval with real renderer time',new Date().toISOString());
    await delay(290000);
    await check('!has("近 5 分钟")');
    await delay(10500);
  } else {
    await step('show("work","zh-CN",make(Date.now()-301000))');
  }
  await wait('has("近 5 分钟") && has("执行中") && !has("执行失败") && calls.length===0');
  await shot(realClock?'quiet-real-clock':'quiet-light');
  await step('show("work","zh-CN",{...r,live:{...r.live,lastOutputAt:Date.now()}})');
  await wait('has("上次输出") && !has("近 5 分钟") && !has("等待成员执行")');
  await step('show("work","zh-CN",{...r,ended:Date.now(),phase:"failed",message:"编译未通过",live:{...r.live,lastOutputAt:Date.now()}})');
  await check('!has("上次输出") && !el("[role=timer]") && has("编译未通过") && !has("执行中")');
  const previous = w;
  w = createWindow();
  previous.destroy();
  trackErrors();
  await w.loadFile(path.join(tmp,'index.html'));
  await wait('window.btn && has("执行中") && !has("上次输出") && !has("近 5 分钟")');
  console.log('PASS quiet threshold, late output, failure and fresh window load',realClock?'(real clock)':'(backdated start)');

  const enter=async selector=>{
    await step('el('+JSON.stringify(selector)+').focus()');
    for (const type of ['keyDown','char','keyUp']) w.webContents.sendInputEvent({type,keyCode:'Enter'});
  };
  await step('show("work","zh-CN",{...r,phase:"waiting",live:{stage:"queued",since:Date.now()},message:"Account busy"})');
  await check('has("排队中") && !btn("前往协助") && btn("取消排队") && !has("尚未报告工具明细")');
  await click('取消排队');
  await check('calls.length===1 && calls[0].type==="stop" && calls[0].requestId===r.id');
  await step('show("work","zh-CN",{...r,live:undefined,message:"等待你在主对话中回应协助请求"})');
  await check('has("待协助") && btn("前往协助") && !btn("取消排队")');
  await click('前往协助');
  await check('calls[1].assist===r.id');
  await step('show("work","zh-CN",{...make(),awaitingApproval:true})');
  await check('has("等待确认") && has("确认窗口") && !has("尚未报告工具明细") && !btn("前往协助")');
  await step('show("work","zh-CN",{...make(Date.now()-91000),phase:"checking",checkProgress:{name:"typecheck",index:1,total:2}})');
  await check('has("检查待确认") && has("等待你确认") && has("typecheck") && !has("执行中")');
  await step('show("work","zh-CN",{...r,checkProgress:{...r.checkProgress,started:Date.now()-4200}})');
  await check('has("检查中") && has("已运行") && !has("等待成员执行")');
  await shot('checking-light');
  await step('const base=make(Date.now()-76000);show("work","en",{...base,files:["src/export.ts"],lastToolAt:Date.now()-25000,live:{...base.live,lastFileAt:Date.now()-13000},message:"修改文件",activity:["原生成员进程已启动","读取文件","修改文件"]})');
  await wait('has("Last file change") && has("Modify file") && has("1 min") && !has("No tool details")');
  await check('!/[\\u4e00-\\u9fff]/.test(document.body.innerText)');
  await shot('activity-dark');
  await step('show("work","en",{...r,files:[],live:{...r.live,lastOutputAt:Date.now()-2000}})');
  await wait('has("Last output") && has("File activity detected") && !has("src/export.ts")');
  await shot('activity-unverified-dark');
  await step('show("work","zh-CN",{...r,phase:"pending",ended:Date.now(),files:["src/export.ts"],message:"已生成候选，请核对检查结果。",calls:1,tokens:17480,inputTokens:15980,outputTokens:1500,includedCacheRead:9500,cacheRead:9500,verification:"passed",from:"d1fd60a",head:"b881ced",canReview:true,checks:[{name:"typecheck",state:"passed"}]})');
  await enter('#work summary');
  await wait('el("#work details").open && has("原生输入 15,980") && has("含缓存读取 9,500") && has("输出 1,500")');
  await check('!el("[role=timer]") && !has("0 Token 未上报") && has("17,480 Token")');
  await shot('receipt-light');
  await step('show("work","zh-CN",{...r,includedCacheRead:undefined,outputTokens:undefined,cacheRead:47001})');
  await check('!has("含缓存读取") && has("与输入的关系未报告") && has("输出 未报告")');
  await step('const base=make(Date.now()-217000);show("team","zh-CN",{...base,message:"原生成员进程已启动",live:{...base.live,lastOutputAt:Date.now()-8100}})');
  await wait('has("执行中") && has("排队中") && has("上次输出") && !btn("前往协助")');
  await check('!has("0 个变更文件") && !has("未记录检查结论") && !has("近 5 分钟")');
  await shot('tasks-light');
  await step('show("team","en",{...r,phase:"waiting",live:undefined,message:"等待你在主对话中回应协助请求"},true)');
  await check('has("Needs input") && btn("View request") && has("Queued") && !has("No visible activity")');
  await click('View request');
  await check('calls.length===3 && calls[2].assist===r.id');
  await shot('tasks-narrow-dark');
  await step('show("team","en",{...make(),phase:"pending",ended:Date.now(),message:"",activity:["验收 · npm run test"],calls:1,tokens:81559,includedCacheRead:69067})');
  await check('has("Check · npm run test") && !has("验收 ·") && has("1 call · 81,559 Token (includes 69,067 cached)")');
  await shot('completed-check');
  await step('show("usage","zh-CN")');
  await check('has("规划 2 次") && has("执行 1 次") && has("未上报 1 次") && !has("原生输入")');
  await enter('[data-request-usage] summary');
  await wait('el("[data-request-usage]").open && has("2.8 秒") && has("38.1 秒") && has("34.2 秒")');
  await enter('[data-request-usage] details summary');
  await wait('el("[data-request-usage] details").open && has("原生输入 4,120") && has("原生输入 15,980") && has("输出 1,500")');
  await check('has("未报告输入和输出明细") && has("含缓存读取 9,500") && has("缓存读取 23,000") && !has("含缓存读取 23,000") && has("Hub 传入指令 512 字符")');
  await check('el("ol").tabIndex===0 && !!el("ol").getAttribute("aria-label") && !has("已计入输入")');
  await shot('usage-light');
  await step('show("usage","en",make(),true)');
  await enter('[data-request-usage] summary');
  await enter('[data-request-usage] details summary');
  await wait('has("Native input") && has("includes 9,500 cached") && has("Time outside calls") && has("2.8")');
  await check('!/[\\u4e00-\\u9fff]/.test(document.body.innerText) && !has("NaN")');
  await shot('usage-narrow-dark');
  await step('show("live","en",make(),true)');
  await check('has("Waiting for usage") && has("Calls in progress · 1") && !has("Incomplete reporting")');
  await enter('[data-request-usage] summary');
  await enter('[data-request-usage] details summary');
  await check('!has("did not report") && !has("not recorded") && !has("Execution calls · 1 · 0 Token")');
  await check('!has("Not reported")');
  await shot('usage-live');
  await step('show("progress","en",make(),true)');
  await check('has("35,879 tokens reported") && has("Calls in progress · 1") && !has("Incomplete reporting")');
  await enter('[data-request-usage] summary');
  await check('!has("Total elapsed time") && !has("Unreported calls")');
  await shot('usage-reported');
  await step('show("missing","zh-CN")');
  await enter('[data-request-usage] summary');
  await enter('[data-request-usage] details summary');
  await check('!has("0 Token") && !has("0 ms") && has("耗时未报告") && has("Token 未报告")');
  await check('!calls.some(c=>c.type==="run")');
  console.log('PASS work, checks, queues, assistance, receipts, stage usage, keyboard navigation and bilingual narrow panels');

  assert.deepEqual(errors,[]);
  w.destroy();
  app.quit();
}).catch(error=>{console.error(error);app.exit(1);});
