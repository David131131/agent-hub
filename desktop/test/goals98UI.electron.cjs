// From the repository root after npm run build:renderer --prefix desktop:
// desktop/node_modules/.bin/electron desktop/test/goals98UI.electron.cjs [screenshot-directory]
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'goals98UI-'));
const output = process.argv[2] && path.resolve(process.argv[2]);
const timeout=setTimeout(()=>{console.error('goals98UI timed out');app.exit(1);},90000);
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
    entryPoints:[path.join(__dirname,'goals98UI.fixture.jsx')],bundle:true,jsx:'automatic',format:'esm',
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
  await check('!el("[data-goal-options] input").checked && !field("修复上限")');
  await click("调整分工");
  await step('change("工作会话 2","two")');
  await click("返回计划");
  await step('el("[data-goal-options] input").click()');
  await step('el("[data-goal-options] input").click()');
  await click("调整分工");
  await check('field("工作会话 2").value==="two"');
  await click("返回计划");
  await step('el("[data-goal-options] input").click()');
  await check('field("修复上限").value==="1" && btn("智能推进").ariaPressed==="true"');
  await click('逐步确认');
  await check('has("先征求你的确认")');
  await click('授权内自主');
  await step('change("交接上限","1")');
  await check('btn("核对授权").disabled && has("明确选择")');
  await step('el("[data-goal-options] fieldset").querySelectorAll("input")[2].click()');
  await step('change("修复上限","2"); change("调整上限","3")');
  await shot("plan-light");
  await click('核对授权');
  await check('has("仅可交给 Gemini") && has("不会自动采纳") && has("最多修复 2 次")');
  await shot("scope-light");
  await click('取消');
  await check('!all("start").length && !all("draft").length');
  await click('核对授权');
  await doubleClick('按此计划协调');
  await wait('all("start").length===1 && btn("暂停推进")');
  assert.deepEqual(await run('all("start")[0].choice.autonomy'),{mode:'auto',repairs:2,adjustments:3,handoffs:1,backups:['gemini']});
  await check('all("start")[0].choice.afterFirst && !all("start")[0].choice.combine && !all("start")[0].choice.tasks[1].sessionId');
  await click('暂停推进');
  await wait('btn("继续推进") && has("已暂停")');
  await click('继续推进');
  await step('data.record.progress.revision++; emit()');
  await wait('!el("dialog[open]")');
  await check('all("goal").length===1');
  await click('继续推进');
  await doubleClick('确认继续推进');
  await wait('btn("暂停推进")');
  await check('all("goal").length===2 && all("goal")[1].revision===8');
  await click('人工接管');
  await click('确认人工接管');
  await wait('all("open").length===1 && all("open")[0].id==="work-1"');
  await step('show("preferred")');
  await wait('field("修复上限")');
  await step('el("[data-goal-options] input").click()');
  await check('!field("修复上限")');
  await click('重新检查协调条件');
  await check('!field("修复上限") && !el("[data-goal-options] input").checked');
  await step('show("multi")');
  await wait('field("修复上限") && el("[data-goal-options] input").disabled');
  await click('调整分工');
  await check('field("工作会话 1") && !field("工作会话 2") && !field("工作会话 3") && btn("移除任务 1").disabled');
  await click('移除任务 3');
  await click('返回计划');
  await click('仅生成草稿');
  await click('确认生成草稿');
  await wait('all("draft").length===1');
  await check('all("draft")[0].choice.tasks.length===2 && all("start").length===1');
  await step('show("waiting")');
  await wait('btn("继续推进") && has("完成 1/3")');
  await check('!btn("停止此项")');
  await shot('waiting-light');
  await step('el("[data-goal-progress] summary").click()');
  await check('has("筛选条件已更新")');
  await click('继续推进');
  await check('has("是否开始下一阶段")');
  await click('取消');
  await step('data.record.progress.canResume=false; data.record.progress.revision++; emit()');
  await wait('!btn("继续推进") && !!btn("停止目标")');
  await click('停止目标');
  await click('确认停止目标');
  await check('all("goal").at(-1).action==="stop" && !btn("停止目标")');
  await step('show("interrupted")');
  await wait('btn("重新授权并恢复")');
  await check('all("goal").length===4 && !btn("继续推进")');
  await click('重新授权并恢复');
  await click('确认重新授权并恢复');
  await wait('all("goal").at(-1).action==="recover" && btn("暂停推进")');
  await step('flags.delay="goal"');
  await click('人工接管');
  await click('确认人工接管');
  await wait('delayed.length===1');
  await step('show("interrupted","zh-CN","/another")');
  await wait('btn("重新授权并恢复")');
  await step('delayed.shift()()');
  await check('all("open").length===1 && btn("重新授权并恢复")');
  await step('show("running");data.record.tasks[1].sessionId="backup";data.record.progress.events.push({kind:"handoff",member:"gemini",taskId:"list",sessionId:"backup",at:Date.now(),message:"已交接"})');
  await wait('has("阶段 2 · Gemini")');
  await step('el("[data-goal-progress] button").click()');
  await check('all("open").at(-1).id==="backup"');
  for(const [phase,label] of [['published','已采纳'],['discarded','已丢弃'],['reverted','已撤销']]){
    await step('show("'+phase+'");const r=data.record;r.progress.state="review";r.progress.reason="等待审阅";r.phase="completed";r.message="等待审阅";r.progress.done=["data","list","export"];r.advice={strategy:"sequence",criteria:[],signals:[{kind:"review"}]};r.tasks[2].round={id:"end",phase:"'+phase+'",checks:[],activity:[],files:[]};r.tasks[2].phase="'+phase+'"');
    await wait('el("[data-goal-progress] [role=status]")?.textContent==="'+label+'"');
    await check('!has("等待审阅") && !has("请审阅候选版本")');
  }
  await step('flags.delay="list"');
  await click('待处理中心');
  await wait('delayed.length===1 && has("笔记导出")');
  await step('inbox.items[0].title="笔记导出与审阅";push();delayed.shift()()');
  await wait('has("笔记导出与审阅")');
  await shot('inbox-light');
  await click('15 分钟后提醒');
  await check('all("snooze")[0].id==="other" && has("仍需处理")');
  await step('el("dialog input").click()');
  await check('all("mute")[0].muted && has("静音")');
  await step('el("dialog article button").click()');
  await check('all("locate")[0].notice.messageId==="plan-2" && all("locate")[0].notice.dir==="/projects/Notes"');
  await click('待处理中心');
  await click('隐藏此提醒');
  await check('!has("笔记导出与审阅") && all("dismiss")[0].id==="other" && all("goal").length===6');
  await click('关闭待处理中心');
  await dark(true);
  await step('show("multi","en")');
  await wait('btn("Smart")');
  await shot('plan-dark-en');
  await step('show("waiting","en")');
  await wait('btn("Continue") && has("Done 1/3")');
  await shot('waiting-dark-en');
  await click('Inbox');
  await check('has("Mute goal notifications")');
  await shot('inbox-dark-en');
  assert.deepEqual(errors,[]);
  console.log('PASS continuous goals · consent, revision changes, controls, recovery, inbox, zh/en 980×640 offline');
  w.destroy();
  app.quit();
}).catch(error=>{console.error(error);app.exit(1);});
