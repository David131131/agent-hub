// From the repository root after npm run build:renderer --prefix desktop:
// desktop/node_modules/.bin/electron desktop/test/adeWorkspace.electron.cjs [screenshot-directory]
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'adeWorkspace-'));
const output = process.argv[2] && path.resolve(process.argv[2]);
const timeout=setTimeout(()=>{console.error('adeWorkspace timed out');app.exit(1);},90000);
app.on('will-quit',()=>clearTimeout(timeout));
app.setPath('userData',tmp);
app.dock?.hide();
app.on('quit',()=>fs.rmSync(tmp,{recursive:true,force:true}));
const delay=ms=>new Promise(r=>setTimeout(r,ms));

app.whenReady().then(async()=>{
  const assets=path.resolve(__dirname,'../dist/assets');
  const style=fs.readdirSync(assets).find(n=>n.startsWith('index-') && n.endsWith('.css'));
  fs.copyFileSync(path.join(assets,style),path.join(tmp,'theme.css'));
  await require('esbuild').build({
    entryPoints:[path.join(__dirname,'adeWorkspace.fixture.jsx')],bundle:true,jsx:'automatic',format:'esm',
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
    await check(`!el('button button') && [...document.querySelectorAll('dialog[open],[data-consultations], [data-work-sessions],[data-work-sessions] section,[data-work-sessions] footer,[data-work-sessions] aside,[data-consultations] nav,[data-session-dock],[data-work-scene]')]
      .every(n=>n.scrollWidth<=n.clientWidth+1 && n.getBoundingClientRect().bottom<=innerHeight+1)`);
    if(!output)return;
    fs.mkdirSync(output,{recursive:true});
    fs.writeFileSync(path.join(output,name+'.png'),(await w.capturePage()).resize({width:w.getContentSize()[0]}).toPNG());
  };

  const type=text=>step('change("工作草稿",'+JSON.stringify(text)+')');
  const session='切换到工作会话 · 只看活跃项目';
  const topic='切换到独立咨询 · 空白页引导';
  const live='el("[data-work-sessions] input[type=checkbox]")';
  const draft='field("工作草稿")';
  await wait('btn("项目会话") && btn("'+session+'")');
  // A slow first read must not block the latest state or fan out 40 requests.
  await step("flags.reads=0;flags.delay='list';for(let n=1;n<=40;n++)patch((_,s)=>s.sessions[0].title='进度 '+n)");
  await wait('delayed.length===1 && flags.reads===2 && btn("切换到工作会话 · 进度 40")');
  await step('delayed.shift()()');
  await check('flags.reads===2 && btn("切换到工作会话 · 进度 40")');
  await step("patch((_,s)=>s.sessions[0].title='只看活跃项目')");
  await wait('btn("'+session+'")');
  await step('el("#lead").value="保留 Lead 草稿"');
  await click('置顶 只看活跃项目');
  await click(session);
  await wait('btn("继续修改") && '+live);
  await check('!'+live+'.checked && !actions.length && el("[data-inline-candidate]").dataset.inlineCandidate==="run-1"');
  await step('reply()');
  await wait('btn("'+topic+'，未读")');
  await check('el("[data-session-dock] button[aria-label^=切换到]")===btn("'+session+'")');
  await shot('light');
  await click('工作现场');
  await wait('el("dialog[data-work-scene]") && has("项目筛选回归")');
  await check('!all("patch").length && has("842 Token") && has("运行筛选回归测试")');
  await shot('drawer');
  await step('[...document.querySelectorAll("[data-work-scene] summary")].find(s=>s.innerText.includes("查看文件差异")).click()');
  await step('change("选择变更文件","src/ProjectList.tsx")');
  await click('读取差异');
  await wait('field("文件差异原文")?.value.includes("showActive")');
  await check('all("patch")[0].id==="run-1" && all("patch")[0].name==="src/ProjectList.tsx"');
  await click('预览候选');
  await check('!el("dialog")&&all("preview")[0].id==="run-1"');
  await step('theme("dark")');
  await shot('dark');
  await click(topic+'，未读');
  await wait('!!field("独立咨询草稿") && !btn("'+topic+'，未读")');
  await step('change("独立咨询草稿","保留咨询内容")');
  await click('上次会话');
  await wait('!!'+draft);
  await step('window.dispatchEvent(new KeyboardEvent("keydown",{key:"k",ctrlKey:true,bubbles:true}))');
  await wait('field("搜索项目会话")');
  await shot('switcher');
  await step('change("搜索项目会话","空白页")');
  await click(topic);
  await check('field("独立咨询草稿").value==="保留咨询内容"');
  await click('Lead 主对话');
  await check('el("#lead").value==="保留 Lead 草稿"');
  await click(session);
  await click('项目会话');
  await type('补上无活跃项目时的空状态测试');
  await wait('work.sessions[0].draft.includes("空状态")');
  await step('restart()');
  await wait('field("工作草稿")?.value.includes("空状态")');
  await check('!btn("'+session+'") && !all("run").length');
  await click('项目会话');
  await check('!!btn("取消置顶 只看活跃项目")');
  await step('move("B")');
  await wait('has("Lead 主会话") && !has("只看活跃项目")');
  await step('move("A")');
  await wait('btn("继续修改")');
  w.setContentSize(1440,880);
  await wait('el("aside[data-work-scene]")&&!el("dialog")');
  await shot('wide-dark');
  await step('theme("light")');
  await shot('wide-light');
  await click('审阅候选');
  await check('all("review")[0].id==="run-1"');
  await step(live+'.click()');
  await click('继续修改');
  await wait('btn("停止本轮")');
  await check('all("run").length===1&&all("run")[0].liveInput===true&&!btn("补充本轮")');
  await type('也覆盖项目名重复的情况');
  await step('field("工作草稿").dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",ctrlKey:true,bubbles:true}))');
  await check('all("run").length===1&&!all("steer").length');
  await step('patch(r=>r.canSteer=true)');
  await wait('btn("补充本轮") && !btn("补充本轮").disabled');
  await shot('live');
  await step('flags.status="unknown";const b=btn("补充本轮");b.click();b.click()');
  await wait('has("送达状态未知")');
  await check('all("steer").length===1 && all("steer")[0].guidanceId.length===36 && all("steer")[0].requestId===last().id');
  await check('btn("补充本轮").disabled && '+draft+'.value.includes("项目名重复")');
  await type('再检查键盘导航');
  await step('flags.status="rejected"');
  await click('补充本轮');
  await wait('has("本轮未接收") && '+draft+'.value==="再检查键盘导航"');
  await step('flags.status="received"');
  await type('补充无障碍检查');
  await click('补充本轮');
  await wait('has("本轮已收到") && '+draft+'.value===""');
  await check('all("steer").length===3&&new Set(all("steer").map(c=>c.guidanceId)).size===3');
  w.setContentSize(980,640);
  await wait('!el("[data-work-scene]")');
  await step('patch(r=>{for(let i=3;i<16;i++)r.guidance.push({id:String(i),status:"received",text:"旧补充"+i,at:i})})');
  await type('超过上限的内容');
  await check('has("16 条上限") && btn("补充本轮").disabled && all("steer").length===3');
  await step('patch(r=>r.guidance.splice(3))');
  await step('patch(r=>r.guidance.push({id:"inflight",status:"sending",text:"请求中",at:Date.now()}))');
  await type('下一轮草稿');
  await check('btn("补充本轮").disabled');
  await step('patch(r=>{r.guidance.pop();r.phase="checking"})');
  await wait('!btn("补充本轮") && btn("停止本轮")');
  await step('patch(r=>r.phase="running");flags.full=true');
  await type('保存失败保持草稿');
  await click('补充本轮');
  await wait('has("草稿未保存")&&all("steer").length===3');
  await step('flags.full=false');
  await click('重新保存');
  await wait('!btn("重新保存")');
  await step('flags.delay="draft"');
  await type('切换前的草稿');
  await click('补充本轮');
  await wait('delayed.length===1');
  await click('Lead 主对话');
  await step('delayed.shift()()');
  await click(session);
  await wait('field("工作草稿")?.value==="切换前的草稿"');
  await check('all("steer").length===3');
  await step('flags.delay="draft"');
  await type('停止前的草稿');
  await click('补充本轮');
  await wait('delayed.length===1');
  await click('停止本轮');
  await step('delayed.shift()()');
  await wait('!btn("补充本轮") && has("本轮已停止")');
  await check('all("steer").length===3 && all("stop").length===1 && all("run").length===1 && !'+live+'.checked');
  await step('both()');
  await wait('btn("项目会话") && has("Lead 主会话")');
  await check('!Object.values(localStorage).join("").includes("停止前的草稿")');
  assert.deepEqual(errors,[]);
  console.log('PASS ADE: dock, favorites, unread, restore, focus, evidence, previews, live receipts, cancellation and drafts');
  app.quit();
}).catch(e=>{console.error(e);app.exit(1);});
