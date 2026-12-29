// From the repository root after npm run build:renderer --prefix desktop
// desktop/node_modules/.bin/electron desktop/test/communityBetaUI.electron.cjs [screenshot-directory]
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const { setTimeout: wait } = require('node:timers/promises');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'communityBeta-'));
const shots = process.argv[2] && path.resolve(process.argv[2]);
app.setPath('userData', tmp);
app.dock?.hide();
app.on('quit', () => fs.rmSync(tmp,{recursive:true,force:true}));
const timeout = setTimeout(()=>{ console.error('communityBeta timed out'); app.exit(1); }, 90_000);

app.whenReady().then(async () => {
  const assets = path.resolve(__dirname, '../dist/assets');
  const style = fs.readdirSync(assets).find(name=>/^index-.+\.css$/.test(name));
  fs.copyFileSync(path.join(assets,style), path.join(tmp,'theme.css'));
  fs.cpSync(path.join(__dirname,'../public/mascots'),path.join(tmp,'mascots'),{ recursive:true });
  await require('esbuild').build({
    entryPoints:[path.join(__dirname,'communityBetaUI.fixture.jsx')], bundle:true, jsx:'automatic', format:'esm',
    outfile:path.join(tmp,'app.js'), define:{'process.env.NODE_ENV':'"production"'},
  });
  const header = fs.readFileSync(path.join(__dirname,'../index.html'),'utf8').split('<body>')[0];
  fs.writeFileSync(path.join(tmp,'index.html'), header +
    '<body><link rel="stylesheet" href="theme.css"><div id="root"></div><script type="module" src="./app.js"></script></body></html>');
  const win = new BrowserWindow({
    width:980, height:640, frame:false, show:false, focusable:false, skipTaskbar:true, enableLargerThanScreen:true,
    webPreferences:{ sandbox:true, nodeIntegration:false, contextIsolation:true, backgroundThrottling:false },
  });
  const wc = win.webContents;
  const errors=[];
  wc.setWindowOpenHandler(()=>({action:'deny'}));
  wc.session.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(_request,reply)=>{
    errors.push('Unexpected external request'); reply({cancel:true});
  });
  wc.on('console-message',e=>{if(e.level==='error') errors.push(e.message)});
  const js = s=>wc.executeJavaScript(s);
  await win.loadFile(path.join(tmp,'index.html'));
  async function check(s) {
    if (!await js('Boolean('+s+')')) {
      throw Error(s+'\n'+await js('document.body.innerText.slice(0,900)')+'\n'+errors.join('\n'));
    }
  }
  async function until(s) {
    for(let n=0;n<50;n++) {
      if (await js('Boolean('+s+')')) return;
      await wait(50);
    }
    await check(s);
  }
  async function step(s) {
    await js('(()=>{'+s+'})()');
    await js('new Promise(res=>{setTimeout(()=>res(true),80);requestAnimationFrame(()=>requestAnimationFrame(()=>res(true)))})');
  }
  async function shot(name) {
    await wait(140);
    assert.equal(win.isVisible(),false);
    assert.equal(win.isFocused(),false);
    await check(`!has("PRIVATE") && !el("button button") && [...document.images].every(img=>img.naturalWidth>0) &&
      [...document.querySelectorAll("main,[data-community],dialog,footer,[data-feedback],[data-local-data],[data-studio-task],section")]
      .every(n=>n.scrollWidth<=n.clientWidth+1)`);
    if(!shots) return;
    fs.mkdirSync(shots,{recursive:true});
    fs.writeFileSync(path.join(shots,name+'.png'),(await win.capturePage()).resize({width:win.getContentSize()[0]}).toPNG());
  }
  const click=selector=>step('el('+JSON.stringify(selector)+').click()');
  const mount=options=>step('show('+JSON.stringify(options)+')');
  await until('window.show && el("[data-community]")');
  await check('!events.length');
  for(const en of [true,false]) {
    await mount({studio:true,en,pair:true,dark:!en});
    await until('document.querySelectorAll("[data-studio-task]").length===4 && [...document.images].every(n=>n.naturalWidth)');
    if (en) await check('has("Files changed") && !/[一-龥]/.test(document.body.innerText)');
    await check('innerWidth===980 && innerHeight===640 && el("[data-studio-task]")');
    win.setContentSize(980,680);
    await until('innerHeight===680');
    await shot(en?'studio-en':'studio-zh');
    win.setContentSize(980,640);
    await until('innerHeight===640');
    await mount({guide:true,en,dark:!en});
    await until('el("[data-open-existing]") && [...document.images].every(n=>n.naturalWidth)');
    if (en) await check('!/[一-龥]/.test(document.body.innerText.replace("简体中文",""))');
    await shot(en?'guide-en':'guide-zh');
  }
  // Change the OS media preference in this one renderer while a desk is typing.
  // The task and status stay visible. Only the animation should pause.
  wc.debugger.attach('1.3');
  try {
    const motion = value => wc.debugger.sendCommand('Emulation.setEmulatedMedia', {
      features: [{ name:'prefers-reduced-motion', value }],
    });
    const pose = n => 'el(\'img[src$="codex-typing' + n + '.png"]\')';
    await motion('no-preference');
    await mount({studio:true,en:true,pair:true});
    await until(pose(2));
    await motion('reduce');
    await until('matchMedia("(prefers-reduced-motion:reduce)").matches && ' + pose(1));
    const changes = await js(`new Promise(resolve=>{
      const img=${pose(1)};
      let count=0;
      const observer=new MutationObserver(rows=>{count+=rows.length});
      observer.observe(img,{attributes:true,attributeFilter:["src"]});
      setTimeout(()=>{observer.disconnect();resolve(img.isConnected?count:-1)},1750);
    })`);
    assert.equal(changes,0,'an active sprite must stop switching frames when reduced motion is enabled');
    await check('document.querySelectorAll("[data-studio-task]").length===4');
    await motion('no-preference');
    await until(pose(2));
    console.log('PASS live motion preference stops and resumes a typing desk without removing its task');
  } finally {
    if (wc.debugger.isAttached()) wc.debugger.detach();
  }
  await mount({studio:true,en:true,single:true});
  await shot('single');
  await check('has("1 task") && has("1 file") && has("Retried automatically once") && !/\\b1 (files|entries|tasks|members|times)\\b/.test(document.body.innerText)');
  const open=async (privacy=false)=>{
    await click(privacy?'details:last-child > summary':'details:first-child > summary');
    await until(privacy?'el("[data-local-data]")':'el("[data-feedback]")');
  };
  const edit=async text=>step(`const a=el('textarea');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(a,${JSON.stringify(text)});
    a.dispatchEvent(new Event('input',{bubbles:true}));`);
  for (const scale of [1.25,1.5]) {
    wc.setZoomFactor(scale);
    await mount({guide:true,en:true});
    await until('el("dialog[open]") && innerWidth<900');
    await check('el("footer").getBoundingClientRect().bottom<=innerHeight+1');
    await shot('first-run-'+scale*100);
    await mount({studio:true,en:true,dark:true});
    await until('el("[data-desk-agent]")');
    await shot('studio-'+scale*100);
    wc.setZoomFactor(1);
  }
  await mount({guide:true,returning:true});
  await check('!el("[data-open-existing]")');
  await mount({guide:true,dir:"project"});
  await check('!el("[data-open-existing]")');
  await mount({guide:true,en:true,hold:"existing"});
  await step(`const b=el("[data-open-existing]"); b.click(); b.click();
    el("[data-onboarding-guide]").dispatchEvent(new Event("cancel",{cancelable:true}));`);
  await check('events.length===1 && counts("existing").length===1 && el("[data-start-sample]").disabled && el("footer button").disabled');
  await step('settle()');
  await check('!el("[data-open-existing]").disabled && !el("[role=alert]")');
  await step('patch({hold:null,fail:"existing"})');
  await click('[data-open-existing]');
  await check('has("Couldn’t open") && !has("PRIVATE")');
  await step('patch({fail:null})');
  await click('[data-open-existing]');
  await check('!el("[role=alert]") && events.length===3');
  await mount({offline:true});
  await check('!el("[data-community]")');
  await mount({hold:'info'});
  await open();
  await check('!counts("info").length');
  await step('const b=el("[data-preview-report]");b.click();b.click();');
  await click('details:first-child > summary');
  await until('!el("[data-feedback]")');
  await open();
  await step('settle()');
  await check('!el("textarea") && counts("info").length===1');
  await mount({en:true,fail:'info'});
  await open();
  await click('[data-preview-report]');
  await check('has("Couldn’t create") && !has("PRIVATE") && !el("textarea")');
  await step('patch({fail:null})');
  await click('[data-preview-report]');
  await check('el("textarea").value.includes("Agent Hub 1.0.0-beta.2") && !/PRIVATE|[一-龥]/.test(el("textarea").value)');
  await shot('feedback-en-light');
  await edit("   ");
  await check('el("[data-export]").disabled && el("[data-copy]").disabled');
  await edit("Question & details #1");
  await step('patch({fail:"copy"})');
  await click('[data-copy]');
  await check('has("Couldn’t copy") && !has("PRIVATE")');
  await step('patch({fail:null,cancel:true})');
  await click('[data-copy]');
  await check('has("Copied to clipboard") && counts("copy")[1].value==="Question & details #1"');
  await click('[data-export]');
  await check('has("Save cancelled") && counts("export")[0].value==="Question & details #1"');
  await step('patch({cancel:false})');
  await click('[data-export]');
  await check('has("Saved to the chosen file")');
  for(const link of ['bug','feature','known','repository','security'])
    await click('[data-community-link="'+link+'"]');
  assert.deepEqual(await js('counts("open").map(e=>e.value)'),['bug','feature','known','repository','security']);
  await step('patch({fail:"open"})');
  await click('[data-community-link="bug"]');
  await check('has("Couldn’t open GitHub") && !has("PRIVATE")');
  await mount({width:334,dark:true,empty:true});
  await open();
  await click('[data-preview-report]');
  await check('el("textarea").value.includes("没有异常记录")');
  await shot('feedback-narrow-zh-dark');

  await mount({empty:true});
  await open(true);
  await check('!counts("inspect").length');
  await click('[data-inspect]');
  await check('has("暂无可显示") && !el("[data-clean]")');
  await step('patch({empty:false,busy:true})');
  await click('[data-inspect]');
  await check('has("暂时无法清理") && !el("[data-group] button")');
  await step('patch({busy:false,partial:true,index:{token:undefined}})');
  await click('[data-inspect]');
  await check('has("部分数据无法统计") && !el("[data-group=index] button") && !el("[data-group=recovery] button")');
  await step('patch({fail:"inspect"})');
  await click('[data-inspect]');
  await check('has("无法读取本机数据") && !el("[data-group]")');
  await mount({hold:'inspect'});
  await open(true);
  await click('[data-inspect]');
  await click('details:last-child > summary');
  await until('!el("[data-local-data]")');
  await open(true);
  await step('settle()');
  await check('!el("[data-group]")');
  await mount({dark:true});
  await open(true);
  await click('[data-inspect]');
  await click('[data-group=index] button');
  await check('has("80 KiB") && !counts("clean").length && !has("PRIVATE")');
  await shot('privacy-zh-dark');
  await click('[data-review-cleanup] button');
  await check('!el("[data-clean]") && !counts("clean").length');
  await click('[data-group=index] button');
  await click('[data-inspect]');
  await check('!el("[data-clean]")');
  await click('[data-group=index] button');
  await click('[data-group=trials] button');
  await check('has("64 KiB") && !has("80 KiB") && !el("[data-group=index] [data-clean]")');
  await step('patch({fail:"clean"})');
  await click('[data-clean]');
  await check('has("无法确认清理结果") && !has("PRIVATE") && !el("[data-clean]")');
  await step('patch({fail:null,cancel:true})');
  await click('[data-inspect]');
  await click('[data-group=index] button');
  await click('[data-clean]');
  await check('has("未收到清理结果") && !has("释放") && !el("[data-clean]")');
  await mount({en:true,width:365});
  await open(true);
  await click('[data-inspect]');
  await click('[data-group=index] button');
  await shot('privacy-narrow-en-light');
  await step('patch({hold:"clean"});const b=el("[data-clean]");b.click();b.click()');
  await check('counts("clean").length===3 && el("[data-inspect]").disabled');
  await step('settle()');
  await check('has("Removed 1 item") && has("64 KiB") && !el("[data-clean]")');
  assert.deepEqual(await js('counts("clean").map(e=>e.value)'),['PRIVATE_TRIAL','PRIVATE_INDEX','PRIVATE_INDEX'].map(token=>({type:'clean',token})));
  assert.deepEqual(errors,[]);
  console.log('PASS hidden community settings, local report, storage, first run and pixel studio');
  win.destroy(); clearTimeout(timeout); app.quit();
}).catch(error=>{ console.error(error); app.exit(1); });
