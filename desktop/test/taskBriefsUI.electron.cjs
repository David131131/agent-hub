// From the repository root after npm run build:renderer --prefix desktop:
// desktop/node_modules/.bin/electron desktop/test/taskBriefsUI.electron.cjs [screenshot-directory]
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'taskBriefsUI-'));
const output = process.argv[2] && path.resolve(process.argv[2]);
const timeout=setTimeout(()=>{console.error('taskBriefsUI timed out');app.exit(1);},90000);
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
    entryPoints:[path.join(__dirname,'taskBriefsUI.fixture.jsx')],bundle:true,jsx:'automatic',format:'esm',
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
    await check(`!el('button button') && [...document.querySelectorAll('dialog[open],main,[data-work-sessions]')]
      .every(n=>n.scrollWidth<=n.clientWidth+1 && n.getBoundingClientRect().bottom<=innerHeight+1)`);
    if(!output)return;
    fs.mkdirSync(output,{recursive:true});
    fs.writeFileSync(path.join(output,name+'.png'),(await w.capturePage()).resize({width:w.getContentSize()[0]}).toPNG());
  };


  const theme=async value=>step('document.documentElement.dataset.theme="'+value+'"');
  const toggle=label=>step('const node=[...(el("dialog[open]")||document).querySelectorAll("summary")].find(s=>s.textContent.includes('+JSON.stringify(label)+'));node.click()');
  await wait('window.has && has("项目列表已支持")');
  await check('has("跳过 · 桌面端构建") && has("原项目未更新") && has("未完整验证") && !has("等待你采纳")');
  await check('has("4 个文件") && has("通过 2 项") && has("跳过 · 桌面端构建") && has("桌面端构建尚未执行") && has("下一步")');
  await check('!has("第 12 项实现记录") && has("展开原始回复")');
  await theme('light');
  await shot('chat-light');
  await theme('dark');
  await shot('chat-dark');
  await toggle('展开原始回复');
  await check('has("第 12 项实现记录")');
  await toggle('收起原始回复');
  await toggle('查看详情');
  await toggle('文件清单');
  await check('has("test/list.test.tsx")');
  await check('has("筛选回归测试")');
  await step('msgs.push({id:"lead",role:"lead",agent:"codex",content:longReport});render()');
  await check('has("第 12 项实现记录")');
  await step('msgs.pop();delivery.error="发布失败，请核对版本";msgs[1].content+="\\n需要你确认权限";render()');
  await check('has("发布失败") && has("需要你确认权限")');
  await click('用量');
  await wait('has("有分项数据 2 / 4 次")');
  await check('has("326,457") && has("已报告用量最高")');
  await theme('light');
  await shot('usage-light');
  await click('调用明细');
  await toggle('原生续接');
  await check('has("178,000") && has("已计入输入") && has("已计入输出") && has("任务 759") && has("摘要 0")');
  await step('change("筛选用量明细","search-ui")');
  await check('!has("Gemini") || !el("dialog").innerText.includes("Gemini")');
  await theme('dark');
  await shot('usage-dark');
  await step('change("筛选用量明细","")');
  await toggle('总结 ·');
  await check('el("dialog").innerText.includes("范围未报告")');
  await step('change("delegation-token-alert","1000000001")');
  await check('btn("保存提醒").disabled');
  await step('change("delegation-token-alert","200000")');
  await click('保存提醒');
  await wait('all("save").length===1 && all("save")[0].tokenAlert===200000 && all("save")[0].dailyLimit===12');
  await click('关闭用量中心');
  await click('用量');
  await step('change("delegation-token-alert","")');
  await click('保存提醒');
  await wait('all("save").length===2 && report.settings.tokenAlert===0');
  await step('change("delegation-token-alert","200000")');
  await click('保存提醒');
  await wait('all("save").length===3 && report.settings.tokenAlert===200000');
  await click('关闭用量中心');
  await step('render("plan")');
  await wait('has("200,000 Token 提醒")');
  await click('调整分工');
  await step('change("本次委托 Token 提醒","-1")');
  await check('has("Token 提醒应为")');
  await step('change("本次委托 Token 提醒","180000")');
  await click('返回计划');
  await click('核对授权');
  await check('has("180,000 Token 提醒") && has("单轮无法硬性封顶") && !all("start").length');
  await click('按此计划协调');
  await wait('has("另有 1 次未报告") && has("已达到提醒值")');
  await check('all("start")[0].choice.tokenAlert===180000 && report.settings.tokenAlert===200000');

  await step('render("work")');
  await wait('btn("带摘要新开")');
  await check('!has("220,822 Token") && has("原项目未更新") && has("跳过 · 桌面端构建")');
  await shot('work-dark');
  await toggle('展开原始回复');
  await wait('has("进度以应用记录为准") && has("第 12 项实现记录")');
  await toggle('收起原始回复');
  await toggle('查看详情');
  await check('has("220,822 Token")');
  await toggle('查看详情');
  await step('round.prompt="项目搜索\\n"+"很长的文件选段".repeat(85)+"末尾";refresh()');
  await wait('has("展开完整指令")');
  await check('!has("选段末尾")');
  await toggle('展开完整指令');
  await check('has("选段末尾")');
  await step('session.rounds.push({...round,id:"newer",prompt:"另一轮"+"更新内容".repeat(120)+"结束标志"});refresh()');
  await wait('has("另一轮")');
  await check('has("展开完整指令") && !has("结束标志")');
  await step('session.rounds.pop();refresh()');
  await step('round.answer="等待测试".repeat(150);refresh()');
  await wait('has("旧版记录可能不完整")');
  await step('round.answerTruncated=true;round.phase="checking";refresh()');
  await wait('has("回复已截断") && has("成员已结束，应用检查中") && !btn("带摘要新开")');
  await step('round.phase="pending";round.answer=longReport;round.answerTruncated=false;refresh()');
  await wait('btn("带摘要新开")');
  await click('带摘要新开');
  await check('has("不会复制原生线程") && all("fork").length===0');
  await theme('light');
  await check('has("重读项目文件可能增加未缓存输入")');
  await shot('continue-light');
  await step('round.head="new-version";refresh()');
  await wait('btn("确认新建草稿").disabled');
  await click('继续原会话');
  await step('flags.reject=true');
  await click('带摘要新开');
  await click('确认新建草稿');
  await wait('has("候选来源已失效")');
  await step('flags.reject=false');
  await click('带摘要新开');
  await step(`const area=el("[data-fork-notes]");Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(area,"保留快捷键");area.dispatchEvent(new Event("input",{bubbles:true}));`);
  await step('const b=btn("确认新建草稿");b.click();b.click()');
  await wait('has("从摘要新开") && has("尚未发送")');
  await check('all("fork")[1].notes==="保留快捷键"');
  await check('all("fork").length===2 && all("fork")[1].head==="new-version" && !all("run").length && !btn("带摘要新开")');
  await check('el("textarea").value.includes("保留现有筛选功能")');
  await click('查看原会话');
  await check('el("textarea").value==="原会话的补充" && !all("run").length');
  await step('flags.direct=true;render()');
  await wait('btn("更多发送方式")');
  await click('更多发送方式');
  await check('has("无法一键撤销") && !all("direct").length');
  await step('const input=field("消息");input.focus();input.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true,cancelable:true}))');
  await wait('all("normal").length===1 && !all("direct").length');
  await step('if(!btn("确认直接执行这一次"))btn("更多发送方式").click()');
  await step('const b=btn("确认直接执行这一次");b.click();b.click()');
  await wait('all("direct").length===1 && all("direct")[0].text==="整理项目列表" && !btn("确认直接执行这一次")');
  assert.deepEqual(errors,[]);
  console.log('PASS task briefs, usage details, alerts, source checks and draft-only continuation · 980x640 offline Electron');
  app.quit();
}).catch(e=>{console.error(e);app.exit(1);});
