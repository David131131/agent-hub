// From the repository root after npm run build:renderer --prefix desktop:
// desktop/node_modules/.bin/electron desktop/test/validation915UI.electron.cjs [screenshot-directory]
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'validation915UI-'));
const output = process.argv[2] && path.resolve(process.argv[2]);
const timeout=setTimeout(()=>{console.error('validation915UI timed out');app.exit(1);},90000);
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
    entryPoints:[path.join(__dirname,'validation915UI.fixture.jsx')],bundle:true,jsx:'automatic',format:'esm',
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
  const key=async (keyCode,selector)=>{
    if(selector)await step('el('+JSON.stringify(selector)+').focus()');
    for(const type of keyCode==='Enter'?['keyDown','char','keyUp']:['keyDown','keyUp'])
      w.webContents.sendInputEvent({type,keyCode});
    await step('');
  };
  const shot=async name=>{
    await delay(120);
    await check(`!el("button button") && [...document.querySelectorAll("main,fieldset,section,article,aside,details,summary,ol,li,button")]
      .every(n=>n.scrollWidth<=n.clientWidth+1)`);
    if(!output)return;
    fs.mkdirSync(output,{recursive:true});
    fs.writeFileSync(path.join(output,name+'.png'),(await w.capturePage()).resize({width:w.getContentSize()[0]}).toPNG());
  };

  const edit=async text=>step(`const area=el("textarea");
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(area,${JSON.stringify(text)});
    area.dispatchEvent(new Event("input",{bubbles:true}));`);
  const widthOK='el("main").scrollWidth===980 && el("main").clientHeight===640';
  await wait('window.btn && btn("起草建议")');
  await check(widthOK+' && el("input:checked").value==="smart" && !events.length');
  await shot('live-zh-light');
  await key('Right','input:checked');
  await check('el("input:checked").value==="deep" && all("mode").length===1');
  await key('Right','input:checked');
  await check('el("input:checked").value==="native" && !el("[data-validation-reminder]")');
  await key('Right','input:checked');
  await check('el("input:checked").value==="economy"');
  await step('patch({disabled:true});');
  await step('el("input[value=smart]").click();');
  await check('el("input:checked").value==="economy" && all("mode").length===3');
  await step('el("[data-log] summary").click()');
  await check('has("src/player.ts") && has("npm run test:player")');
  await click('继续观察');
  await step('patch({count:5})');
  await check('!el("[data-validation-reminder]") && !all("draft").length');
  await step('patch({level:"wrap",count:6})');
  await click('建议收尾');
  await check('el("textarea")===document.activeElement && !all("draft").length');
  await key('Escape');
  await check('!el("textarea") && document.activeElement===btn("建议收尾")');
  for(const options of ['{level:"observe"}','{legacy:true}','{count:7,validation:{checks:6}}','{round:{live:undefined}}','{level:"wrap",count:6,result:"failed"}','{round:{phase:"waiting"}}',
    '{round:{awaitingApproval:true}}','{round:{phase:"stopping"}}']) {
    await step('show('+options+')');
    await check('!el("[data-validation-reminder]") && !el("[data-validation-record]") && !all("draft").length');
  }
  await step('show({readonly:true})');
  await check('btn("继续观察") && !btn("起草建议")');
  await step('show({en:true,dark:true,level:"wrap",count:6})');
  await click('Draft wrap-up');
  await check('el("textarea").value.includes("required") && has("Last run passed") && !all("draft").length');
  await shot('draft-en-dark');
  await step('show({en:true,dark:true,count:5,result:"failed",defer:true})');
  await click('Draft a suggestion');
  await check('el("textarea").value.includes("failing") && has("Last run failed") && !all("draft").length');
  await edit('   ');
  await check('btn("Append to draft").disabled');
  await edit('  Keep the failing test.  ');
  await step('const b=btn("Append to draft");b.click();b.click()');
  await check('all("draft").length===1 && all("draft")[0].value.text==="Keep the failing test." && el("textarea").disabled');
  await step('patch({round:{id:"run-2"}})');
  await step('settle(true)');
  await check('!el("textarea") && !el("[role=alert]") && btn("Draft a suggestion")');
  await step('show({reject:true,narrow:true,dark:true,result:"failed"})');
  await click('起草建议');
  await edit('请继续检查失败的用例。');
  await click('追加到草稿');
  await check('el("[role=alert]") && !has("private-host-error") && el("textarea").value==="请继续检查失败的用例。"');
  await shot('retry-zh-dark');
  await step('patch({reject:false})');
  await click('追加到草稿');
  await check('has("已添加到草稿，尚未发送。") && !el("textarea") && all("draft").length===3');
  await step('show({})');
  await click('起草建议');
  await edit('Only for the current streak');
  await step('patch({count:5})');
  await check('el("textarea").value==="Only for the current streak"');
  await step('patch({validation:{checks:14}})');
  await check('!el("textarea") && btn("起草建议")');
  await click('起草建议');
  await check('!el("textarea").value.includes("Only for")');
  await step('patch({validation:{checks:14},result:"failed"})');
  await check('!el("textarea")');
  await step('patch({result:"passed"})');
  await click('起草建议');
  await step('patch({level:"observe"})');
  await check('!el("textarea") && !btn("追加到草稿") && !el("[data-validation-reminder]")');
  await step('show({view:"finished",method:"reported",trend:true})');
  await check('has("实际报告") && has("本轮占比 20%") && has("带摘要新开") && !el("button")');
  await step('patch({receipt:{self:{method:"reported",total:100000,tokens:1}}})');
  await check('has("本轮占比 <0.1%")');
  await step('patch({receipt:{self:{method:"reported",total:100000,tokens:99999}}})');
  await check('has("本轮占比 >99.9%")');
  await step('patch({receipt:{sleepObserved:true,checks:0},trend:false})');
  await check('has("用时包含休眠时间") && !has("原生自测完成 0 次")');
  await step('patch({receipt:{self:undefined,local:undefined},trend:false})');
  await check('has("未单独上报") && !has("带摘要新开") && !has("0 Token") && !has("本机检查")');
  await step('patch({legacy:true})');
  await check('!el("[data-validation-record]")');
  await step('show({view:"usage",legacy:true})');
  await check('el("[data-request-usage]") && !el("[data-usage-efficiency]")');
  for(const en of [false,true]) {
    await step('show({view:"usage",dark:'+en+',en:'+en+'})');
    await step('el("[data-request-usage] > summary").click()');
    await check('has("135,000") && !has("26,000") && !el("[data-validation-record]")');
    await step('el("[data-usage-efficiency] > summary").click()');
    await wait('el("[data-validation-record]")');
    await check('has("26,000") && has("130,000") && has("20%") && has("135,000") && !has("161,000")');
    await check(en?'has("Phase estimate") && has("first write") && !/[一-龥]/.test(document.body.innerText)':
      'has("阶段估算") && has("首次写入") && has("含调整和总结") && has("授权包含离线交互抽查")');
    await shot(en?'usage-en-dark':'usage-zh-light');
    await step('patch({entries:60,narrow:true})');
    await check('el("[data-usage-efficiency] ol").scrollHeight>el("[data-usage-efficiency] ol").clientHeight');
    await step('el("[data-usage-efficiency]").scrollIntoView({block:"end"})');
    await shot(en?'narrow-en-dark':'narrow-zh-light');
    await step('el("[data-usage-efficiency] > summary").click()');
    await wait('!el("[data-validation-record]")');
  }
  for(const en of [false,true]) {
    await step('show({view:"finished",en:'+en+',dark:'+en+',trend:true,narrow:true,'+
      'round:{includedCacheRead:10000,outputTokens:500},receipt:{self:undefined,livePage:{runs:3,failures:1,incomplete:1,reads:2,unchanged:1}}})');
    await wait('el("[data-work-context]") && el("[data-page-validation]")');
    await check('has("12,500") && has("+120%")');
    await check(en?'has("Verified native resumes") && has("Page checks during development") && !/[一-龥]/.test(document.body.innerText)':
      'has("连续确认原生续接") && has("3 轮") && has("自动复用 1 次") && has("未单独上报")');
    await shot(en?'context-916-en':'context-916-zh');
    await step('show({en:'+en+',dark:'+en+',validation:{checks:9,repeat:{period:3,count:9,kind:"typecheck",level:"repeat",result:"passed"}}})');
    await check(en?'has("same sequence of 3 checks passed 3 times")':'has("同一组 3 项检查已连续通过 3 轮")');
  }
  await check('all("draft").length===3 && !events.some(e=>!["draft","mode"].includes(e.type))');
  assert.deepEqual(errors,[]);
  console.log('PASS validation · controlled modes, draft-only suggestions, receipts, zh/en and 980×640');
  w.destroy();
  app.quit();
}).catch(error=>{console.error(error);app.exit(1);});
