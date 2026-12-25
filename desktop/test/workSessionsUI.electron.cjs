// From the repository root after npm run build:renderer --prefix desktop:
// desktop/node_modules/.bin/electron desktop/test/workSessionsUI.electron.cjs [screenshot-directory]
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'workSessionsUI-'));
const output = process.argv[2] && path.resolve(process.argv[2]);
const timeout=setTimeout(()=>{console.error('workSessionsUI timed out');app.exit(1);},90000);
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
    entryPoints:[path.join(__dirname,'workSessionsUI.fixture.jsx')],bundle:true,jsx:'automatic',format:'esm',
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
    await check(`!el('button button') && [...document.querySelectorAll('dialog[open],[data-consultations], [data-work-sessions],[data-work-sessions] section,[data-work-sessions] footer,[data-work-sessions] aside,[data-consultations] nav')]
      .every(n=>n.scrollWidth<=n.clientWidth+1 && n.getBoundingClientRect().bottom<=innerHeight+1)`);
    if(!output)return;
    fs.mkdirSync(output,{recursive:true});
    fs.writeFileSync(path.join(output,name+'.png'),(await w.capturePage()).resize({width:w.getContentSize()[0]}).toPNG());
  };

  const draft='field("工作草稿")';
  const type=text=>step('change("工作草稿",'+JSON.stringify(text)+')');
  await wait('btn("工作会话") && has("Lead 原对话")');
  await step('el("#lead").value="保留原草稿"');
  await click('工作会话');
  await wait('btn("继续修改") && btn("查看差异与审阅")');
  await check('has("filter-1") && has("检查通过") && has("842 Token") && !all("run").length');
  await shot('light');
  await step('theme("dark")');
  await shot('dark');
  await step('el("[data-work-sessions] summary").click()');
  await check('has("test/projectFilter.test.ts") && has("4 项断言全部通过")');
  await shot('evidence');
  await click('查看差异与审阅');
  await check('all("review")[0].id==="run-1"');
  await step('change("搜索工作会话","filter-1")');
  await check('btn("只看活跃项目") && !btn("项目搜索快捷键")');
  await step('change("搜索工作会话","")');
  await click('新建工作会话');
  await check('btn("选择 Gemini").disabled && has("Hub 工具") && has("按历史继续")');
  await shot('members');
  await step('theme("light")');
  await click('选择 Codex');
  await wait('has("未命名工作")');
  await check('all("create")[0].fingerprint==="codex-original" && !all("run").length');
  await click('重命名工作会话');
  await step('change("工作会话名称","检查主题色")');
  await click('保存名称');
  await wait('has("检查主题色")');
  await click('只看活跃项目');
  await type('当前选中的项目结束任务后不要从列表消失');
  await click('独立问问');
  await wait('btn("新话题")');
  await click('Lead 主对话');
  await check('el("#lead").value==="保留原草稿"');
  await wait('state.A.sessions.find(s=>s.id==="filter").draft.includes("列表消失")');
  await step('restart()');
  await check('has("Lead 原对话") && !all("run").length');
  await step('locate("filter")');
  await wait(draft+'?.value.includes("列表消失")');
  await step('flags.deny=true');
  await click('继续修改');
  await wait('has("已取消原生确认")');
  await check(draft+'.value.includes("列表消失") && all("run").length===1');
  await step('flags.deny=false;const b=btn("继续修改");b.click();b.click()');
  await wait('btn("停止本轮")');
  await check('all("run").length===2 && all("run").at(-1).lastId==="run-1" && all("run").at(-1).candidateId==="run-1"');
  await check('has("原生续接已确认") && has("更新选中项逻辑") && has("Token 未上报")');
  await type('这一句只能是下一轮草稿');
  await step('field("工作草稿").dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",ctrlKey:true,bubbles:true}))');
  await check('all("run").length===2 && has("仅存下一轮草稿")');
  await shot('running');
  await step('patch(()=>Object.assign(last(),{phase:"waiting",message:"等待登录确认"}))');
  await click('前往协助');
  await check('has("Lead 原对话") && all("assist").length===1');
  await step('locate("filter")');
  await wait('btn("停止本轮")');
  await step('patch(()=>Object.assign(last(),{phase:"checking",message:"正在检查"}))');
  await wait('has("检查中")');
  await step('patch(()=>Object.assign(last(),{phase:"failed",verification:"failed",message:"本轮验证失败",checks:[{name:"类型检查",state:"failed",detail:"字段缺失"}]}))');
  await wait('btn("审阅保留的候选") && has("检查失败")');
  await check('all("run").length===2 && '+draft+'.value==="这一句只能是下一轮草稿"');
  await click('审阅保留的候选');
  await check('all("review").at(-1).id==="run-1"');
  const prior=await run('last().id');
  await step('flags.delay="run"');
  await click('继续修改');
  await wait('delayed.length===1');
  await check('all("run").at(-1).candidateId==="run-1"');
  assert.equal(await run('all("run").at(-1).lastId'),prior);
  await step('notify()');
  await click('停止本轮');
  await step('delayed.shift()()');
  await wait('has("本轮已停止") && !btn("停止本轮")');
  await check('all("stop").length===1 && all("stop")[0].requestId===last().id');
  await step('patch(s=>s.remaining=0)');
  await type('预算不足仍允许准备草稿');
  await wait('btn("继续修改").disabled && has("调用次数已用完")');
  await step('patch(s=>{s.remaining=2;s.busy="同项目的任务正在执行"})');
  await wait('has("同项目的任务正在执行") && btn("继续修改").disabled');
  await step('patch(s=>{delete s.busy;s.members[0]={...s.members[0],fingerprint:"new"}})');
  await wait('has("成员配置已变更") && btn("继续修改").disabled');
  await step('flags.offline=true;notify()');
  await wait('btn("重新连接") && has("连接已断开")');
  await step('flags.offline=false');
  await click('重新连接');
  await wait('!btn("重新连接")');
  await step('both()');
  await check('has("Lead 原对话")');
  await step('locate("local")');
  await wait(draft+'?.value==="先设计离线占位"');
  await step('flags.full=true');
  await type('未写入');
  await wait('btn("重新保存")');
  await step('flags.full=false');
  await click('重新保存');
  await wait('!btn("重新保存")');
  await step('flags.delay="draft"');
  await type('第一稿');
  await wait('delayed.length===1');
  await type('第二稿');
  await step('notify();delayed.shift()()');
  await wait('state.A.sessions.find(s=>s.id==="local").draft==="第二稿"');
  // Delay persistence so the target changes after the click and before dispatch.
  await step('flags.delay="draft"');
  await type('点击后项目断线');
  await click('开始工作');
  await wait('delayed.length===1');
  await step('flags.offline=true;notify()');
  await wait('btn("重新连接")');
  await step('delayed.shift()()');
  await wait('has("请重新连接后核对目标")');
  await check('all("run").length===3');
  await step('flags.offline=false');
  await click('重新连接');
  await wait('!btn("重新连接")');
  await step('flags.delay="draft"');
  await type('第二稿');
  await click('开始工作');
  await wait('delayed.length===1');
  await step('patch(s=>s.sessions.find(row=>row.id==="local").candidateId="new-base")');
  await wait('btn("继续修改")');
  await step('delayed.shift()()');
  await wait('has("工作版本已变化")');
  await check('all("run").length===3');
  // Wait for the old snapshot to actually be in flight before publishing a
  // new one. Progress events within a single refresh interval can coalesce.
  await step('flags.delay="list";notify()');
  await wait('delayed.length===1');
  await step('patch(s=>s.warning="团队正在更新")');
  await wait('has("团队正在更新")');
  await step('delayed.shift()()');
  await check('has("团队正在更新") && '+draft+'.value==="第二稿"');
  await step('flags.delay="list";notify()');
  await wait('delayed.length===1');
  await step('move("B")');
  await click('工作会话');
  await step('delayed.shift()()');
  await wait('has("另一个项目的会话") && !has("只看活跃项目")');
  await step('patch(s=>s.sessions[0].rounds.push({id:"lost",taskId:"interrupted",phase:"interrupted",prompt:"断电前的修改",started:1000,activity:[],files:[],checks:[]}))');
  await wait('has("本轮不会自动重试")');
  await check('all("run").length===3');
  await step('patch(s=>{s.projectKey="replaced";s.sessions=[];s.revision=0})');
  await wait('!has("另一个项目的会话") && !field("工作草稿")');
  await step('move("A")');
  await step('locate("nonexistent")');
  await wait('has("未找到指定会话") && !field("工作草稿")');
  await check('all("run").length===3');
  assert.deepEqual(errors,[]);
  console.log('PASS work sessions UI: Electron 980x640, themes, navigation, review, restart, candidate, drafts, stop and stale responses');
  app.quit();
}).catch(e=>{console.error(e);app.exit(1);});
