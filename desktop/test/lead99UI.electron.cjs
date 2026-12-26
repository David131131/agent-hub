// From the repository root after npm run build:renderer --prefix desktop:
// desktop/node_modules/.bin/electron desktop/test/lead99UI.electron.cjs [screenshot-directory]
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'lead99UI-'));
const output = process.argv[2] && path.resolve(process.argv[2]);
const timeout=setTimeout(()=>{console.error('lead99UI timed out');app.exit(1);},90000);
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
    entryPoints:[path.join(__dirname,'lead99UI.fixture.jsx')],bundle:true,jsx:'automatic',format:'esm',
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
  const mode=async mode=>step('change("执行策略",'+JSON.stringify(mode)+')');
  await check('field("执行策略").value==="review" && field("开发成员").value==="codex"');
  await check('has("预计至少新增 1 次调用") && has("开发合成一次请求") && !el("[data-goal-options]")');
  await step('el("details.group summary").click()');
  await check('has("instructions-schema")');
  await step('el("details.group summary").click()');
  await step('el("[data-strategy] summary").click()');
  await check('has("已加载技能") && has("任务分析") && has("用量优化") && has("质量验收")');
  await shot('review-light');
  await check('btn("核对授权").getBoundingClientRect().bottom<=innerHeight');
  await mode('manual');
  await click('调整分工');
  await step('change("负责人 2","gemini");change("工作会话 1","old");change("任务标题 2","保留我选择的订单页面")');
  await click('返回计划');
  await mode('continue');
  await check('field("开发成员").options[2].disabled && !field("交接上限") && field("调整上限") && has("支持原生续接")');
  await step('change("开发成员","claude")');
  await click('调整分工');
  await check('!field("负责人 1") && !field("工作会话 2") && !field("实时补充 1")');
  await click('返回计划');
  await mode('manual');
  await click('调整分工');
  await check('field("负责人 2").value==="gemini" && field("任务标题 2").value==="保留我选择的订单页面" && field("工作会话 1").value==="old"');
  await click('返回计划');
  await mode('solo');
  await check('!el("[data-goal-options]") && field("执行策略").querySelector("option[value=parallel]").disabled');
  await click('调整分工');
  await check('!btn("移除任务 2") && !field("工作会话 2") && !field("实时补充 2") && field("实时补充 1")');
  await step('change("调用上限","1");field("实时补充 1").click()');
  await click('返回计划');
  await check('!btn("核对授权").disabled');
  await click('核对授权');
  await check('has("instructions-schema") && has("instructions-view") && has("instructions-check")');
  await click('取消');
  await check('!all("start").length && !all("draft").length');
  await step('change("开发成员","claude")');
  await click('核对授权');
  await doubleClick('按此计划协调');
  await wait('all("start").length===1');
  const choice=await run('all("start")[0].choice');
  assert.equal(choice.strategy,'solo');
  assert.deepEqual(choice.tasks.map(t=>t.taskId),['schema','view','check']);
  assert.ok(choice.tasks.every(t=>t.member==='claude'&&!t.sessionId&&!t.liveInput));
  assert.ok(!choice.autonomy && !choice.afterFirst && !choice.combine && choice.callLimit===1);

  // A recommended continuation must share its work session in all four views.
  await step('show("continue")');
  await wait('field("执行策略")?.value==="continue"');
  await check('has("Lead 推荐 · 单人持续开发") && has("同一工作会话")');
  await step('document.querySelectorAll("details.group summary")[1].click()');
  await check('has("沿用第一阶段的工作会话") && !has("新建会话，从上一阶段")');
  await click('调整分工');
  await check('!field("工作会话 2") && el("dialog").innerText.includes("沿用第一阶段的工作会话")');
  await step('change("工作会话 1","old")');
  await click('返回计划');
  for(const entry of ['核对授权','仅生成草稿']){
    await click(entry);
    await check('el("dialog").innerText.includes("Core · old") && el("dialog").innerText.split("沿用第一阶段的工作会话").length===3');
    await check('!el("dialog").innerText.includes("新建会话") && !el("dialog").innerText.includes("新建独立工作会话")');
    if(entry==='核对授权') await shot('continuation-approval-light');
    await click('取消');
  }
  await mode('manual');
  await check('has("新建会话，从上一阶段") && !has("沿用第一阶段的工作会话")');
  await click('核对授权');
  await check('el("dialog").innerText.includes("新建会话，从上一阶段") && !el("dialog").innerText.includes("Core · old")');
  await click('取消');
  await mode('continue');
  await click('核对授权');
  await check('el("dialog").innerText.includes("Core · old") && !el("dialog").innerText.includes("新建会话")');
  await click('取消');
  await step('show("parallel")');
  await wait('field("执行策略")?.value==="parallel"');
  await click('调整分工');
  await step('change("负责人 2","codex")');
  await check('has("两位不同")');
  await click('返回计划');
  await check('btn("核对授权").disabled');
  await click('调整分工');
  await step('change("负责人 2","claude")');
  await click('返回计划');
  await click('仅生成草稿');
  await click('确认生成草稿');
  await check('all("draft").length===1 && all("draft")[0].choice.strategy==="parallel" && !all("draft")[0].choice.afterFirst');
  await step('show("legacy")');
  await wait('btn("核对授权") && !field("执行策略")');
  await step('show("result")');
  await wait('btn("起草独立评审")');
  await step('el("[data-request-usage] summary").click(); el("[data-request-usage] details summary").click()');
  await check('has("21,700 Token") && has("17,480 Token") && has("4,220 Token") && has("12,600") && has("未报告") && has("报告不完整")');
  await shot('usage-light');
  await click('起草独立评审');
  await check('field("评审成员").value==="" && !field("评审成员").querySelector("option[value=codex]") && btn("追加到咨询草稿").disabled');
  await step('change("评审成员","claude")');
  await check('field("评审材料").value.includes("重复取消") && !field("评审材料").value.includes("private material")');
  await shot('draft-light');
  await click('取消');
  await check('!all("consult").length');
  await click('起草独立评审');
  await step('change("评审成员","claude");change("评审材料","只复核取消订单。")');
  await doubleClick('追加到咨询草稿');
  assert.deepEqual(await run('all("consult")'),[{type:'consult',member:'claude',text:'只复核取消订单。',fingerprint:'claude-a'}]);
  await step('show("unreported")');
  await wait('el("[data-request-usage]")');
  await step('el("[data-request-usage] summary").click()');
  await check('!el("[data-request-usage]").innerText.includes("0 Token") && el("[data-request-usage]").innerText.includes("未报告")');
  await step('show("conflict")');
  await wait('has("上一阶段测试") && has("不授权修改测试")');
  await click('继续推进');
  await check('el("dialog").innerText.includes("不授权修改测试") && !all("goal").length');
  await shot('conflict-light');
  await click('取消');
  await dark(true);
  await step('show("plan","en")');
  await wait('field("Execution strategy")');
  await step('change("Execution strategy","continue")');
  await check('has("Single developer across stages") && has("No automatic reassignment")');
  await check('has("same session across stages")');
  await shot('continue-dark-en');
  await step('show("result","en")');
  await wait('el("[data-request-usage]")');
  await step('el("[data-request-usage] summary").click();el("[data-request-usage] details summary").click()');
  await check('has("Incomplete reporting") && has("Full request usage")');
  await shot('usage-dark-en');
  await check('all("start").length===1 && all("draft").length===1 && all("consult").length===1 && !all("goal").length');
  assert.deepEqual(errors,[]);
  console.log('PASS strategy picker, owner/session rules, preflight, explicit review, conflict and usage · zh/en 980x640');
  w.destroy();
  app.quit();
}).catch(error=>{console.error(error);app.exit(1);});
