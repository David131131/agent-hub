// After npm --prefix desktop run build:renderer:
// desktop/node_modules/.bin/electron desktop/test/handoff914UI.electron.cjs coverage/handoff914
const {app,BrowserWindow}=require('electron');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const assert=require('node:assert/strict');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'handoff914UI-'));
const output=process.argv[2]&&path.resolve(process.argv[2]);
app.setPath('userData',tmp);
app.dock?.hide();
const timeout=setTimeout(()=>app.exit(2),90000);
app.on('will-quit',()=>clearTimeout(timeout));
app.on('quit',()=>fs.rmSync(tmp,{recursive:true,force:true}));
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
app.whenReady().then(async()=>{
  const assets=path.resolve(__dirname,'../dist/assets');
  fs.copyFileSync(path.join(assets,fs.readdirSync(assets).find(name=>name.endsWith('.css'))),path.join(tmp,'style.css'));
  fs.cpSync(path.resolve(__dirname,'../public/mascots'),path.join(tmp,'mascots'),{recursive:true});
  const png=fs.readFileSync(path.join(tmp,'mascots/codex-working.png')).toString('base64');
  await require('esbuild').build({
    entryPoints:[path.join(__dirname,'handoff914UI.fixture.jsx')],bundle:true,jsx:'automatic',format:'esm',
    outfile:path.join(tmp,'app.js'),define:{'process.env.NODE_ENV':'"production"',SAMPLE_PNG:JSON.stringify(png)},
  });
  const html=fs.readFileSync(path.resolve(__dirname,'../index.html'),'utf8').split('<body>')[0];
  fs.writeFileSync(path.join(tmp,'index.html'),html+'<body><link rel="stylesheet" href="./style.css"><div id="root"></div><script type="module" src="./app.js"></script></body></html>');
  const w=new BrowserWindow({width:980,height:640,frame:false,show:false,enableLargerThanScreen:true,
    webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true,backgroundThrottling:false}});
  const errors=[];
  w.webContents.on('console-message',e=>{if(e.level==='error'&&!e.message.includes('favicon'))errors.push(e.message);});
  const run=code=>w.webContents.executeJavaScript(code);
  const step=async code=>{await run(code);await delay(55);};
  const check=async code=>{
    if(!await run(code))throw Error(code+' '+await run('document.body.innerText')+' '+errors.join('; '));
  };
  const wait=async code=>{
    for(let i=0;i<100;i++){if(await run(code))return;await delay(45);}
    await check(code);
  };
  const enter=async query=>{
    await step('el('+JSON.stringify(query)+').focus()');
    for(const type of ['keyDown','char','keyUp'])w.webContents.sendInputEvent({type,keyCode:'Enter'});
    await delay(70);
  };
  const shot=async name=>{
    await delay(100);
    await check(`[...document.querySelectorAll("main,article,section,details,summary,ol,li,button")].every(n=>n.scrollWidth<=n.clientWidth+1)`);
    if(!output)return;
    fs.mkdirSync(output,{recursive:true});
    fs.writeFileSync(path.join(output,name+'.png'),(await w.capturePage()).resize({width:w.getContentSize()[0]}).toPNG());
  };
  await w.loadFile(path.join(tmp,'index.html'));
  await wait('window.btn && btn("选择本机图片")');
  const light=await run('getComputedStyle(el("main")).backgroundColor');
  await check('!el("[data-request-usage]").open && !requests.length');
  await step('view("legacy")');
  await check('has("未生成图片")&&!files()');
  await step('view("waiting",{imageJob:{...plan.imageJob,status:"generated"}})');
  await check('has("图片尚未通过核验") && !has("图片已核验并加入计划") && !requests.length');
  await step('view();toggle({recover:false})');
  await check('!files()');
  await step('toggle({recover:true,busy:true})');
  await check('files().disabled && btn("选择本机图片").disabled');
  await step('toggle({busy:false})');
  for(const file of ['many','broken','large','bad']){
    await step('pick('+JSON.stringify(file)+')');
    await wait('el("[role=alert]") && !btn("用此图恢复原计划") && !urls.size');
  }
  await step('pick()');
  await wait('btn("用此图恢复原计划") && !btn("用此图恢复原计划").disabled && urls.size===1');
  await shot('local-preview-light');
  await check('!requests.length');
  await step('toggle({busy:true})');
  await check('btn("用此图恢复原计划").disabled');
  await step('toggle({busy:false})');
  await step('btn("用此图恢复原计划").click();btn("用此图恢复原计划")?.click()');
  await check('requests.length===1 && requests[0].name==="Studio.png" && btn("正在恢复计划…").disabled');
  assert.equal(await run('requests[0].arrayBuffer().then(v=>btoa(Array.from(new Uint8Array(v),n=>String.fromCharCode(n)).join("")))'),png);
  await step('deferred.shift().reject(Error("/tmp/hidden-error"))');
  await check('has("未能恢复原计划") && !has("hidden-error") && !btn("用此图恢复原计划").disabled');
  await shot('retry-light');
  await step('btn("用此图恢复原计划").click()');
  await step('view("waiting",{pendingImage:{...plan.pendingImage,projectKey:"replacement"}})');
  await check('!urls.size && !btn("用此图恢复原计划")');
  await step('deferred.shift().reject(Error("late"))');
  await check('!el("[role=alert]") && !has("late")');
  await step('pick("late")');
  await wait('lateFiles.length===1');
  await step('view("waiting",{id:"another"})');
  await step('lateFiles.shift()()');
  await check('!urls.size && !btn("用此图恢复原计划")');
  await step('pick("webp")');
  await wait('btn("用此图恢复原计划") && !btn("用此图恢复原计划").disabled');
  await step('btn("移除所选图片").click()');
  await check('!urls.size && !btn("用此图恢复原计划")');
  await step('toggle({lang:"en",dark:true,width:320})');
  assert.notEqual(await run('getComputedStyle(el("main")).backgroundColor'),light);
  await step('pick("jpg")');
  await wait('btn("Restore plan with this image") && !btn("Restore plan with this image").disabled');
  await check('!/[\u4e00-\u9fff]/.test(document.body.innerText)');
  await shot('local-preview-narrow-dark');
  await enter('[data-image-job] button.bg-accent');
  await check('requests.length===3');
  await step('deferred.shift().resolve()');
  await check('btn("Waiting for plan…").disabled && !has("Original plan restored")');
  await step('view("recovered")');
  await check('has("Your image") && has("Original plan restored") && !has("Image ready") && !urls.size && !files()');
  await shot('restored-dark');
  await step('toggle({width:620});view("ready")');
  await check('has("Image verified and added") && has("before approving") && has("2 tasks") && !files()');
  await step('view("ready",{plan:{tasks:[{}]},imageJob:{agent:"gemini",status:"generated",flow:{state:"ready",tasks:1,recipients:["codex"],finish:"late-failure",evidence:"workspace"}}})');
  await check('has("Codex · 1 task") && !has("1 tasks")');
  await step('view("ready")');
  await enter('[data-image-job] summary');
  await check('has("later reported a failure") && has("working folder")');
  await enter('[data-request-usage]>summary');
  await check('has("3,500") && has("960") && has("12.4") && has("Local checks × 12") && has("24,300")');
  await shot('receipt-dark');
  await enter('[data-request-usage] details summary');
  await check('has("Development") && has("Acceptance") && has("Fix") && has("Inclusion in input unknown") && !has("-1,000")');
  await check('!/[\u4e00-\u9fff]/.test(document.body.innerText)');
  w.setContentSize(1440,880);
  await step('view("recovered",{coordinationId:"active",planDecision:"running"});toggle({lang:"zh-CN",dark:false,width:740})');
  assert.equal(await run('getComputedStyle(el("main")).backgroundColor'),light);
  await check('has("可在下方查看执行进度") && has("已知非缓存输入") && has("已报告思考用量")');
  await shot('usage-wide-light');
  await step('view("ready",{planDecision:"cancelled"}); toggle({missing:true})');
  await check('has("原计划已取消") && has("报告不完整") && !has("已知非缓存输入") && !has("思考用量") && !has("0 Token") && !has("0 ms")');
  await check('requests.length===3 && !urls.size');
  assert.deepEqual(errors,[]);
  console.log('PASS local image decode, size, keyboard, cancellation, no duplicate dispatch, late responses, receipts, missing usage and bilingual layout');
  w.destroy();
  app.quit();
}).catch(e=>{console.error(e);app.exit(1);});
