// After building the renderer, from the repository root:
// desktop/node_modules/.bin/electron desktop/test/studioBeta.electron.cjs [screenshot-directory]
const {app,BrowserWindow} = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');

const output = process.argv[2] && path.resolve(process.argv[2]);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'studio-beta-'));
app.setPath('userData',tmp);
app.dock?.hide();
const pause = ms=>new Promise(resolve=>setTimeout(resolve,ms));
let win;
const deadline=setTimeout(()=>{console.error('Studio test timed out');app.exit(1);},100_000);
app.on('quit',(_,code)=>{
  clearTimeout(deadline);
  fs.rmSync(tmp,{recursive:true,force:true});
  console.log('studioBeta quit',code);
});

app.whenReady().then(async()=>{
  const assets=path.resolve(__dirname,'../dist/assets');
  const style=fs.readdirSync(assets).find(name=>/^index-.*\.css$/.test(name));
  fs.copyFileSync(path.join(assets,style),path.join(tmp,'app.css'));
  fs.cpSync(path.join(__dirname,'../public/mascots'),path.join(tmp,'mascots'),{recursive:true});
  await require('esbuild').build({entryPoints:[path.join(__dirname,'studioBeta.fixture.jsx')],
    bundle:true,jsx:'automatic',format:'esm',outfile:path.join(tmp,'app.js'),
    define:{'process.env.NODE_ENV':'"production"'}});
  const shell=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8').split('<body>')[0];
  fs.writeFileSync(path.join(tmp,'index.html'),shell+'<body><link rel="stylesheet" href="./app.css"><div id="root"></div><script type="module" src="./app.js"></script></body></html>');
  win=new BrowserWindow({width:980,height:640,frame:false,show:false,focusable:false,enableLargerThanScreen:true,
    webPreferences:{contextIsolation:true,sandbox:true,nodeIntegration:false,backgroundThrottling:false}});
  const wc=win.webContents;
  const errors=[];
  wc.on('console-message',e=>{if(e.level==='error' && !e.message.includes('favicon'))errors.push(e.message);});
  await win.loadFile(path.join(tmp,'index.html'));
  const run=js=>wc.executeJavaScript(js);
  const check=async expression=>{
    if(!await run('!!('+expression+')')) throw new Error(expression+'\n'+errors.join('\n')+'\n'+await run('document.body.innerText.slice(0,1400)'));
  };
  const wait=async expression=>{
    for(let i=0;i<65;i++) {
      if(await run('!!('+expression+')'))return;
      await pause(60);
    }
    await check(expression);
  };
  const step=async script=>{
    await run('(()=>{'+script+'})()');
    await run('new Promise(r=>{setTimeout(()=>r(true),160);requestAnimationFrame(()=>requestAnimationFrame(()=>r(true)))})');
  };
  const shot=async label=>{
    await pause(130);
    await check('!el("button button") && [...document.querySelectorAll("main,header,article,[data-work-identity],dialog[open]")].every(n=>n.scrollWidth<=n.clientWidth+1 && n.getBoundingClientRect().bottom<=innerHeight+1)');
    assert.equal(win.isVisible(),false);
    assert.equal(win.isFocused(),false);
    if(output) {
      fs.mkdirSync(output,{recursive:true});
      const image=await win.capturePage();
      assert(!image.isEmpty());
      fs.writeFileSync(path.join(output,label+'.png'),image.resize({width:win.getContentSize()[0]}).toPNG());
    }
  };
  await wait('window.desk && desk(worker) && has("看结果")');
  await check('desk(lead).innerText.includes("待授权") && desk(worker).innerText.includes("待授权") && desk("gemini").innerText.includes("排队中") && desk("dsh").innerText.includes("已中断")');
  await check('el("[data-work-identity]").innerText.includes("Kit") && has("Codex") && has("gpt-5.4") && !has("inherited")');
  await check('has("2e1f4a0b") && has("交互抽查通过") && has("备份本地数据") && !has("src/view.tsx") && !log.length');
  await shot('result-980-zh');
  await step('buttons(desk(lead))[0].click(); buttons(desk(worker))[0].click(); buttons(desk(worker))[1].click(); buttons(desk(worker)).at(-1).click()');
  assert.deepEqual(await run('log.map(([,t])=>[t.dir,t.kind,t.sessionId,t.requestId])'),[
    ['project-A','lead','chat-1','allow-lead'],
    ...Array(3).fill(['project-A','work','asking','allow-native'])]);
  await step('buttons(desk("gemini")).at(-1).click();buttons(desk("dsh"))[0].click()');
  assert.deepEqual(await run('log.slice(-2)'),[['open',{kind:'work',id:'queued'}],['open',{kind:'work',id:'recovered'}]]);
  await step('btn("查看团队动态").click()');
  await wait('el("dialog[open]") && has("允许读取设置吗？")');
  await shot('activity-980-zh');
  await step('buttons(el("dialog[open]")).find(b=>b.innerText.includes("允许读取设置吗？")).click()');
  await check('log.at(-1)[1].requestId==="allow-native" && !el("dialog[open]")');
  await step('btn("看结果").click();btn("审阅改动").click();btn("检查详情").click()');
  await check('log.at(-3)[1].id==="selected" && log.at(-3)[1].head===head && log.at(-3)[1].runId==="work-aaaa0001"');
  assert.deepEqual(await run('log.slice(-2)'),[['card','work-aaaa0001',await run('head'),'changes'],['card','work-aaaa0001',await run('head'),'checks']]);
  await step('el("[data-result-reply] summary").click()');
  await wait('has("src/view.tsx") && el("[data-original-reply]")');
  await check('(()=>{const range=document.createRange();range.selectNodeContents(el("[data-original-reply]"));return range.toString().includes("src/view.tsx")})()');
  await step('el("[data-result-reply] summary").click();render({failure:true,unconfirmed:true,theme:"dark"})');
  await wait('has("查看失败原因") && has("送达状态未知") && !has("本轮未接收")');
  await check('el("article").querySelectorAll("button.bg-accent").length===1 && btn("查看失败原因").classList.contains("bg-accent")');
  await shot('failed-980-zh');
  await step('window.stale=buttons(desk(worker))[0];window.n=log.length;render({help:false,phase:"running",failure:false,unconfirmed:false})');
  await wait('has("看进度") && !has("待授权")');
  await step('stale.click();buttons(desk(worker)).at(-1).click()');
  await check('log.length===n+1 && log.at(-1)[1].id==="selected"');
  await step('render({phase:"checking"})');
  await wait('has("检查中") && desk(worker).innerText.includes("检查中")');
  await shot('checking-980-zh');
  await step('render({phase:"pending",old:true,memberCurrent:false})');
  await wait('has("旧配置") && has("未记录版本")');
  await check('!has("gpt-5.4") && !btn("审阅改动") && !has("2e1f4a0b")');
  await step('render({memberCurrent:true,old:false,previous:true,reviewed:false})');
  await wait('has("静态资源检查通过") && has("交互仍需核对")');
  await step('el("article > details summary").click()');
  await wait('btn("查看改动")');
  await step('btn("查看改动").click()');
  assert.deepEqual(await run('log.at(-1)'),['card','work-zzzz0000',await run('base'),'changes']);
  await step('render({kind:"lead",hasResult:false})');
  await wait('!has("看结果") && !has("看进度") && btn("检查")');
  await step('render({kind:"consult"})');
  await wait('has("单独讨论") && !has("看结果")');
  await step('render({kind:"lead",hasResult:true,narrow:true,theme:"light"})');
  await wait('has("看结果") && has("静态资源检查通过") && has("2e1f4a0b")');
  await shot('static-480-zh');
  await step('window.stale=btn("看结果");window.n=log.length;render({kind:"work",lang:"en",dir:"project-B",theme:"dark",help:true,reviewed:true,previous:false})');
  await wait('desk(worker) && has("Interaction spot checks passed")');
  await step('stale.click()');
  await check('log.length===n && !/[\\u4e00-\\u9fff]/.test(document.body.innerText) && has("gpt-5.4") && has("Approval")');
  await check('has("1 file changed") && !has("1 files") && has("Native")');
  await shot('result-480-en');
  await step('render({narrow:false,theme:"light"})');
  win.setContentSize(1440,880,false);
  await wait('innerWidth===1440');
  await shot('result-1440-en');
  assert.deepEqual(errors,[]);
  console.log('PASS studioBeta hidden Electron, exact requests, recovery, progress, result versions, checks, warnings, narrow and wide, Chinese and English');
  win.destroy();
  app.quit();
}).catch(error=>{console.error(error);if(win&&!win.isDestroyed())win.destroy();app.exit(1);});
