// From the repository root after npm run build:renderer --prefix desktop:
// desktop/node_modules/.bin/electron desktop/test/workbenchUI.electron.cjs [screenshot-directory]
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'workbenchUI-'));
const output = process.argv[2] && path.resolve(process.argv[2]);
const timeout=setTimeout(()=>{console.error('workbenchUI timed out');app.exit(1);},90000);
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
    entryPoints:[path.join(__dirname,'workbenchUI.fixture.jsx')],bundle:true,jsx:'automatic',format:'esm',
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
    if(!await run('!!('+js+')')) throw Error(js+'\n'+errors.join(';')+'\n'+await run('document.body.innerText.slice(0,650)'));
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
    await check(`!el('button button') && [...document.querySelectorAll('dialog[open],main,[data-session-title]')]
      .every(n=>n.scrollWidth<=n.clientWidth+1 && n.getBoundingClientRect().bottom<=innerHeight+1)`);
    if(!output)return;
    fs.mkdirSync(output,{recursive:true});
    fs.writeFileSync(path.join(output,name+'.png'),(await w.capturePage()).resize({width:w.getContentSize()[0]}).toPNG());
  };

  await wait("btn('切换到工作 · 只看活跃项目')");
  await check("target.kind==='lead' && has('主线正文') && !el('nav[aria-label=对话工作区]')");
  // The search entry is fixed above the navigation, independent of the project tree.
  await wait("btn('搜索全部会话')?.innerText.includes('6')");
  await check(`document.querySelectorAll('aside [aria-label=搜索全部会话]').length===1 &&
    btn('搜索全部会话').getBoundingClientRect().bottom <= el('nav[aria-label=主导航]').getBoundingClientRect().top &&
    !el('[data-session-dock]').innerText.includes('全部会话') && !el('[data-session-dock] [aria-label=上次会话]')`);
  await click('展开项目 项目管理工具');
  await check("!btn('切换到工作 · 只看活跃项目') && btn('搜索全部会话')");
  await click('搜索全部会话');
  await wait("document.activeElement===field('搜索项目会话') && btn('全部')?.ariaPressed==='true' && !has('正在查找')");
  await click('关闭搜索会话');
  await check("!btn('切换到工作 · 只看活跃项目')");
  await click('展开项目 项目管理工具');
  await click('主线成员设置');
  await check("has('负责人为') && has('全员评审')");
  await click('关闭主线成员设置');
  await click('切换到工作 · 只看活跃项目');
  await wait("target?.id==='filter' && target.runId===last().id && target.candidateId===last().id && target.head===last().head");
  await check("!btn('主线成员设置') && has('修改副本') && !el('main aside')");
  await check("document.querySelectorAll('[data-session-dock]').length===1 && el('[data-session-dock] [aria-current]').innerText.includes('只看活跃项目')");
  await shot('light');
  await step('theme("dark")');
  await shot('dark');
  await click('检查');
  await wait("el('#slot details') && all('inspect').at(-1).runId==='run-1'");
  await step("el('#slot summary').click()");
  await click('重新检查候选');
  await check("all('recheck').at(-1)?.head===last().head && !all('revalidate').length");
  await click('检查');
  await wait("!el('#slot') && !!el('main summary')");

  // The same controls move to the inspector only when the session, run and head all match.
  await step("inspect({...target,head:'outdated'})");
  await check("!el('#slot details') && has('检查选项')");
  await step("inspect(null);patch(r=>{r.verification='failed';r.checkPlan='check-id'})");
  await wait("has('可生成修复草稿')");
  await step("[...document.querySelectorAll('summary')].find(s=>s.innerText.includes('检查选项')).click()");
  await click('按原计划重新验收');
  await check("all('revalidate').at(-1)?.candidateId==='run-1' && all('recheck').length===1");
  await click('生成修复草稿');
  await check("field('工作草稿').value.length>0 && !all('run').length");
  await step("change('工作草稿','继续保留当前筛选条件')");
  await click('切换到咨询 · 空白页引导');
  await wait("target?.kind==='consult' && has('只读') && !btn('主线成员设置')");
  await step("change('独立咨询草稿','支持键盘吗')");
  await click('上次会话');
  await check("target?.kind==='work' && field('工作草稿').value==='继续保留当前筛选条件'");
  await step("key('k',{ctrlKey:true,shiftKey:true})");
  await wait("field('独立咨询草稿')?.value==='支持键盘吗'");
  await step("key('k',{ctrlKey:true})");
  await wait("field('搜索项目会话') && !has('正在查找')");
  await shot('search');
  await step("change('搜索项目会话','大量历史')");
  await wait("btn('下一页') && el('dialog[open]').innerText.includes('历史 49')");
  await step("key('ArrowUp')");
  await wait("has('历史 2999') && el('dialog[open]').querySelectorAll('button').length<110");
  await click('上一页');
  await check("has('历史 2900')");
  await step("change('搜索项目会话','读取失败')");
  await wait("has('主线历史暂时无法读取')");
  await step("field('搜索项目会话').focus()");
  await step("change('搜索项目会话','旧查询')");
  await wait("delayed.length===1");
  await step("change('搜索项目会话','重复授权')");
  await wait("el('dialog[open]').innerText.includes('重复授权')");
  await step("delayed.shift()();key('Enter')");
  await wait("target?.kind==='lead' && target.id==='past' && all('select').at(-1)?.matchId==='m-2'");
  await step("key('k',{metaKey:true,altKey:true})");
  await wait("btn('主线历史')?.ariaPressed==='true' && !has('正在查找')");
  await check("!el('dialog[open]').innerText.includes('空白页引导')");
  await click('全部');
  await step("change('搜索项目会话','其他操作放在')");
  await wait("btn('置顶 空白页引导') && !has('正在查找')");
  await click('置顶 空白页引导');
  await check("!!btn('取消置顶 空白页引导')");
  await step("field('搜索项目会话').focus();key('Enter')");
  await wait("target?.kind==='consult' && !el('dialog[open]')");
  const firstChat = "el('[data-session-dock] button')?.innerText.includes('空白页引导')";
  await check(firstChat);
  // Jump back from a different page even if consultation loading is late.
  await step("to('board');flags.delayLoad=true");
  await wait("el('[data-secondary]') && row('只看活跃项目')");
  await step("row('只看活跃项目').click()");
  await wait("delayed.length===1");
  await step("delayed.shift()()");
  await wait("target?.kind==='work' && target.id==='filter' && !el('dialog[open]')");
  await check("field('工作草稿').value==='继续保留当前筛选条件'");
  await check(firstChat);
  await step("to('accounts')");
  await wait("row('设计评审')");
  await step("row('设计评审').click()");
  await wait("target?.id==='other'");
  await click('设置');
  await click('项目团队');
  await check("el('#team').open && getComputedStyle(el('#team')).visibility==='visible' && !field('设置').matches('[aria-expanded=true]')");
  await step("el('#team').close()");
  await click('新建会话');
  await step("[...el('dialog[open]').querySelectorAll('strong')].find(n=>n.innerText==='工作').click()");
  await wait("has('找一位成员完成修改') && !all('run').length");
  await click('新建会话');
  await step("[...el('dialog[open]').querySelectorAll('strong')].find(n=>n.innerText==='咨询').click()");
  await wait("has('想问哪位成员')");
  await click('切换到工作 · 只看活跃项目');
  await click('重命名工作会话');
  await step("change('工作会话名称','筛选条件和快捷键')");
  await click('保存名称');
  await wait("btn('切换到工作 · 筛选条件和快捷键')");
  await step("patch(r=>{r.phase='running';r.ended=undefined;r.canReview=false;});theme('light')");
  await wait("btn('停止当前工作')");
  await click('停止当前工作');
  await wait("all('stop').length===1 && all('stop')[0].id==='filter' && all('stop')[0].requestId==='run-1'");
  await step("Object.assign(consult.topics[0],{phase:'running',requestId:'q-1'});reply()");
  await step("row('空白页引导').click()");
  await click('停止咨询');
  await check("all('stop-consult').length===1 && all('stop-consult')[0].requestId==='q-1' && all('stop').length===1");
  w.setContentSize(1440,880);
  await shot('wide');
  await click('新建会话');
  await step("[...el('dialog[open]').querySelectorAll('strong')].find(n=>n.innerText==='咨询').click()");
  await click('独立咨询 Gemini');
  await wait("target?.id==='new-topic' && has('只读') && has('发送给 Gemini') && !btn('主线成员设置')");
  await check("all('create-topic')[0]?.fingerprint==='gemini-a' && !field('独立咨询草稿').value");
  await step("change('独立咨询草稿','只给这次咨询');to('board')");
  await wait("consult.topics[0].draft==='只给这次咨询'");
  await step("to('chat')");
  await wait("target?.id==='new-topic' && field('独立咨询草稿')?.value==='只给这次咨询'");
  await click('新建会话');
  await step("[...el('dialog[open]').querySelectorAll('strong')].find(n=>n.innerText==='工作').click()");
  await click('选择 Claude');
  await wait("target?.id==='new-work' && has('修改副本') && has('Claude') && !btn('主线成员设置')");
  await check("all('create')[0]?.fingerprint==='claude-a' && !field('工作草稿').value");
  await step("change('工作草稿','只给当前执行者');to('deliverables')");
  await wait("work.sessions[0].draft==='只给当前执行者'");
  await step("to('chat')");
  await wait("target?.id==='new-work' && field('工作草稿')?.value==='只给当前执行者'");
  await check("document.querySelectorAll('[data-session-dock]').length===1 && !has('只给这次咨询')");
  await step("move('B')");
  await wait("target?.dir==='B' && !has('空白页引导') && !has('设计评审')");
  await wait("btn('搜索全部会话')?.innerText.includes('1') && btn('上次会话')?.disabled");
  await step("to('board')");
  await click('搜索全部会话');
  await wait("field('搜索项目会话') && !has('正在查找') && has('工作日志')");
  await check("!has('空白页引导') && !has('设计评审')");
  await click('关闭搜索会话');
  await step("flags.unavailable=true;move('A')");
  await wait("btn('重新读取') && has('暂时离线')");
  await click('打开工作会话');
  await wait("has('修改副本') && !btn('主线成员设置')");
  await step("flags.unavailable=false");
  await click('重新读取');
  await wait("el('[data-session-dock]') && btn('搜索全部会话') && !has('暂时离线')");
  await check("!all('run').length && !all('send').length && !all('steer').length && !all('model').length");

  assert.deepEqual(errors,[]);
  console.log('PASS workbench UI · 980x640 + 1440x880 · offline Electron');
  app.quit();
}).catch(e=>{console.error(e);app.exit(1);});
