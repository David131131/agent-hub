// From the repository root after npm run build:renderer --prefix desktop:
// desktop/node_modules/.bin/electron desktop/test/coordinationUI.electron.cjs [screenshot-directory]
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'coordinationUI-'));
const output = process.argv[2] && path.resolve(process.argv[2]);
const timeout=setTimeout(()=>{console.error('coordinationUI timed out');app.exit(1);},90000);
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
    entryPoints:[path.join(__dirname,'coordinationUI.fixture.jsx')],bundle:true,jsx:'automatic',format:'esm',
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
  await check('all("prepare").length===1 && !all("start").length && !all("draft").length');
  await shot('plan-light');
  await dark(true);
  await shot('plan-dark');
  await click('调整分工');
  await check('btn("移除任务 1").disabled && !field("实时补充 1").checked && field("工作会话 2").options[1].disabled');
  await step('field("实时补充 1").click(); change("工作会话 1","empty")');
  await step('change("负责人 2","codex")');
  await check('field("工作会话 2").options[1].disabled && field("工作会话 2").options[2].disabled');
  await step('change("负责人 1","claude")');
  await check('field("工作会话 1").value==="" && !field("实时补充 1")');
  await click('移除任务 2');
  await check('!field("任务标题 2") && !btn("移除任务 1")');
  await click('恢复建议');
  await step('change("任务标题 1","   ")');
  await click('返回计划');
  await check('btn("核对授权").disabled && btn("仅生成草稿").disabled');
  await click('调整分工');
  await step('change("任务标题 1","更新筛选逻辑")');
  await step('change("调用上限","1")');
  await check('has("调用上限必须")');
  await step('change("调用上限","3")');
  await step('change("授权分钟","45")');
  await step('change("工作会话 1","sessionA")');
  await step('field("实时补充 1").click()');
  await click('返回计划');
  await click('核对授权');
  await check('has("执行中和等待协助都计入活跃项目。") && has("上轮 round0") && has("保留选择") && !all("start").length');
  await shot('approval-dark');
  await click('取消');
  await check('!all("start").length');
  await click('核对授权');
  await step('flags.reject="start"');
  await doubleClick('按此计划协调');
  await wait('has("授权已取消")');
  await check(`all("start").length===1 && btn("核对授权").disabled && all("start")[0].revision==="rev1" &&
    all("start")[0].choice.tasks[0].sessionId==="sessionA" && all("start")[0].choice.tasks[0].liveInput &&
    !("liveInput" in all("start")[0].choice.tasks[1]) && all("start")[0].choice.minutes===45 &&
    all("start")[0].choice.callLimit===3 && all("start")[0].choice.tasks[0].title==="更新筛选逻辑"`);
  await step('setup.blocked="项目中有其他任务";setup.revision="rev2"');
  await click('重新核对');
  await check('btn("仅生成草稿").disabled && has("项目中有其他任务")');
  await step('setup.blocked="仅保存草稿";setup.draftOnly=true; setup.base=""');
  await click('重新检查协调条件');
  await check('!btn("仅生成草稿").disabled && btn("核对授权").disabled');
  await step('delete setup.blocked; delete setup.draftOnly;setup.base="base";setup.remaining=1');
  await click('重新检查协调条件');
  await check('has("今日剩余额度不足") && !btn("仅生成草稿").disabled && btn("核对授权").disabled');
  await click('仅生成草稿');
  await doubleClick('确认生成草稿');
  await wait('has("仅生成草稿，未派发")');
  await check('has("草稿未发送") && !has("等待派发") && !has("组合版本")');
  await check('all("start").length===1 && all("draft").length===1 && all("draft")[0].revision==="rev2"');

  // Old project resolves after a different preflight. Only the visible project may be authorized.
  await step('flags.delay="prepare"; setup.blocked="旧项目已锁定";render({dir:"/previous"})');
  await wait('delayed.length===1');
  await step(`delete setup.blocked; setup.remaining=8; setup.revision="rev3";delete setup.forcedSequence;
    setup.suggested.afterFirst=false;plan.tasks[1].dependsOn=[];
    setup.reasons.switch="Claude 负责独立的侧栏组件和空状态。";
    render({dir:"/demo",messageId:"plan2"})`);
  await wait('btn("核对授权")');
  await step('delayed.shift()()');
  await check('!has("旧项目已锁定") && has("允许并行")');
  await click('核对授权');
  await doubleClick('按此计划协调');
  await wait('btn("前往协助")');
  await check('all("start").length===2 && all("start")[1].mid==="plan2" && all("start")[1].revision==="rev3"');
  await shot('running-dark');
  await click('前往协助');
  await click('原会话');
  await check('all("assist")[0].id==="round-switch" && all("open")[0].id==="new-rules"');
  await step('emit("/other")');
  await delay(240);
  await check('!all("status").length');
  await click('起草独立评审');
  await step('change("评审成员","gemini")');
  await step('change("评审材料","这是我自己编辑的评审材料。");state.record.tasks[0].phase="checking"');
  await step('emit();emit();emit()');
  await wait('all("status").length===1');
  await wait('has("协调进度已变化")');
  await check('field("评审材料").value==="这是我自己编辑的评审材料。" && btn("追加到咨询草稿").disabled');
  await click('用最新记录替换');
  await check('field("评审材料").value.includes("检查中") && !btn("追加到咨询草稿").disabled');
  await click('取消');
  await step('flags.delay="status"');
  await click('查看进度');
  await wait('delayed.length===1');
  await click('停止 定义活跃状态，补齐筛选测试');
  await check('!all("stop").length');
  await doubleClick('确认停止');
  await step('delayed.shift()()');
  await check('all("stop").length===1 && all("stop")[0].taskId==="rules" && !btn("停止 定义活跃状态，补齐筛选测试")');
  await click('停止全部');
  await click('确认停止');
  await check('all("stop").length===2 && !("taskId" in all("stop")[1]) && !btn("停止全部")');

  // Persisted progress opens directly, with no new approval. Completed records are refreshed manually.
  const preparations=await run('all("prepare").length');
  await step(`finish(true); render({coordinationId:state.record.grant.id})`);
  await wait('has("版本已过期") && listeners.size===0');
  assert.equal(await run('all("prepare").length'),preparations);
  const reads=await run('all("status").length');
  await step('emit();emit();emit()');
  await delay(250);
  assert.equal(await run('all("status").length'),reads);
  await check('!all("listArtifacts").some(q=>q.runId==="combined")');
  await check('[...document.querySelectorAll("button")].filter(b=>b.textContent==="预览版本").length===2');
  await click('审阅候选');
  await click('预览版本');
  await check('all("review")[0].id==="round-rules" && all("preview")[0].id==="round-rules"');
  await click('查看证据');
  await check('has("重新打开项目后应保留当前项") && has("b006a12de4ef") && has("成员检查")');
  await shot('evidence-dark');
  await click('关闭版本与证据');

  await step('finish(false);el("main").scrollTop=el("main").scrollHeight');
  await click('查看进度');
  await wait('all("listArtifacts").some(q=>q.runId==="combined")');
  await check('all("listArtifacts").some(q=>q.runId==="round-rules" && q.dir==="/demo")');
  await step('[...document.querySelectorAll("button")].filter(b=>b.textContent==="预览版本").at(-1).click()');
  await check('all("preview").at(-1).id==="combined"');
  await click('起草独立评审');
  await check('btn("追加到咨询草稿").disabled && !/隐私|私有/.test(field("评审材料").value) && field("评审材料").value.includes("检查失败")');
  await step('change("评审成员","gemini")');
  await step('render({reviewers:[{...gemini,fingerprint:"gemini-b"}]})');
  await check('has("成员配置已变更") && btn("追加到咨询草稿").disabled');
  await step('change("评审成员","gemini")');
  await step('change("评审材料","请复核当前项目是否可见。")');
  await doubleClick('追加到咨询草稿');
  await check('all("consult").length===1 && all("consult")[0].fingerprint==="gemini-b" && all("consult")[0].text==="请复核当前项目是否可见。"');

  await click('起草修复');
  await check('has("不会自动发出") && !all("repair").length');
  await click('取消');
  await click('起草修复');
  await doubleClick('追加并打开会话');
  await wait('btn("已生成修复草稿")');
  await check('all("repair").length===1 && all("repair")[0].taskId==="rules" && all("open").at(-1).id==="new-rules"');
  await step('render({repairDrafts:["rules"],coordinationId:undefined})');
  await wait('btn("核对授权")');
  await step('render({coordinationId:state.record.grant.id})');
  await wait('btn("已生成修复草稿") && btn("已生成修复草稿").disabled');
  await check('!btn("起草修复") && all("repair").length===1');
  w.setContentSize(1440,880);
  await wait('innerWidth===1440 && innerHeight===880');
  await step('el("main").scrollTop=0');
  await dark(false);
  await shot('progress-wide-light');
  await dark(true);
  await shot('progress-wide-dark');

  // Wrong identity, interrupted and lost replies cannot offer a stale preview or dispatch again.
  await step('state.record.grant.projectKey="wrong"');
  await click('查看进度');
  await wait('has("该记录不属于当前计划")');
  await check('!btn("审阅候选") && !btn("预览版本") && btn("起草独立评审").disabled');
  await step('state.record.grant.projectKey="local";state.record.phase="interrupted";state.record.message="本次运行已中断"');
  await click('重新核对');
  await wait('has("不会自动重做")');
  await step('flags.reject="status"');
  await click('查看进度');
  await wait('has("显示上次读取的记录")');
  await click('重新核对');
  await check('!has("显示上次读取的记录") && all("start").length===2 && all("draft").length===1');
  w.setContentSize(980,640);
  await wait('innerWidth===980');
  await step(`flags.delay="status"; render({messageId:"obsolete",coordinationId:"obsolete"})`);
  await wait('delayed.length===1');
  await step('plan.tasks[0].instructions="abcdef".repeat(1500);render({coordinationId:undefined,messageId:"new"})');
  await wait('btn("核对授权")');
  await step('delayed.shift()()');
  await check('!has("该记录不属于当前计划") && btn("核对授权")');
  await click('核对授权');
  await check('el("dialog").scrollWidth<=el("dialog").clientWidth+1 && btn("按此计划协调").getBoundingClientRect().bottom<=innerHeight');
  await click('取消');
  await click('返回原计划');
  await check('all("back").length===1 && all("start").length===2 && all("repair").length===1');

  // Reuse one candidate in a single-worker proposal, with its exact pinned version.
  await step(`setup.sessions[0].candidateId="version0";setup.sessions[0].candidateHead="4321deadbeef";
    setup.suggested.tasks=setup.suggested.tasks.slice(0,1); setup.suggested.callLimit=1;
    plan.tasks=plan.tasks.slice(0,1); plan.tasks[0].instructions="补充筛选测试";
    render({messageId:"solo",repairDrafts:undefined})`);
  await wait('has("单人执行")');
  await click('调整分工');
  await step('change("工作会话 1","sessionA")');
  await click('返回计划');
  await click('核对授权');
  await check('has("4321deadbeef")');
  await click('按此计划协调');
  await wait('btn("查看进度")');
  await check('all("start").length===3 && all("start")[2].choice.tasks.length===1 && !all("start")[2].choice.combine && !all("start")[2].choice.afterFirst');
  await step(`const r=state.record; r.phase="completed"; r.ended=Date.now(); r.tasks[0].phase="published";
    Object.assign(r.tasks[0].round,{canReview:true,phase:"published",head:"4321deadbeef"})`);
  await click('查看进度');
  await check('btn("查看采纳记录") && !btn("预览版本") && !btn("起草修复") && listeners.size===0');

  assert.deepEqual(errors,[]);
  console.log('PASS coordination UI · 980x640 + 1440x880 · offline Electron');
  app.quit();
}).catch(e=>{console.error(e);app.exit(1);});
