// From the repository root after npm run build:renderer --prefix desktop:
// desktop/node_modules/.bin/electron desktop/test/memberFirstUI.electron.cjs [screenshot-directory]
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'memberFirstUI-'));
const output = process.argv[2] && path.resolve(process.argv[2]);
const timeout=setTimeout(()=>{console.error('memberFirstUI timed out');app.exit(1);},90000);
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
    entryPoints:[path.join(__dirname,'memberFirstUI.fixture.jsx')],bundle:true,jsx:'automatic',format:'esm',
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

  await wait("el('[data-session-dock]') && btn('搜索全部会话') && btn('主线成员设置')?.innerText.includes('讨论与规划')");
  await check("btn('主线成员设置').title.includes('Sonnet · 高') && btn('团队')?.closest('header')");
  await check("btn('尚未检查 Git 状态') && row('成果').innerText.includes('6')");
  await step("setGit('checking')");
  await check("!!btn('正在检查 Git 状态')");
  await step("setGit('unavailable')");
  await check("!!btn('暂时无法读取 Git 状态')");
  await step("setGit(undefined)");
  await check("row('只看活跃项目').innerText.includes('待审阅')");
  const studio = "el('section[aria-label=像素工位]')";
  await wait(studio+".querySelectorAll('.studio-character img').length===5");
  await check("document.querySelectorAll('[aria-label=像素工位]').length===1 && btn('选择 Codex')");
  await shot('welcome');
  await click('团队');
  await wait("btn('关闭项目团队') && btn('保存团队') && has('已启用 5 位成员')");
  await check("document.querySelectorAll('dialog[open]').length===1 && btn('添加成员')");
  await shot('team');
  await click('关闭项目团队');
  await click('主线成员设置');
  await click('全员评审');
  await click('关闭主线成员设置');
  await check("btn('主线成员设置').innerText.includes('全员评审') && !all('saveTeam').length");
  await step("to('board')");
  await wait("btn('团队')?.closest('header') && !btn('主线成员设置')");
  await click('团队');
  await wait("btn('关闭项目团队')");
  await click('取消');
  await step("to('chat')");
  await wait("btn('选择 Codex') && btn('主线成员设置')");
  await step(studio+".querySelector('.studio-character').click()");
  await wait(studio+".querySelector('[role=status]')");
  await check("!el('dialog[open]') && !all('create').length && !all('run').length && !all('send').length");
  await shot('poke');
  await step(studio+".querySelector('[aria-expanded=true]').click()");
  await check("!el('.studio-character') && "+studio+".querySelectorAll('img').length===5");
  await shot('collapsed');
  await step(studio+".querySelector('[aria-expanded=false]').click()");
  await wait("btn('选择 Codex')");
  await click('新建会话');
  await wait("btn('Codex · 修改副本') && has('不会改文件')");
  await check("btn('Kimi Code · 修改副本').disabled && !btn('Kimi Code · 单独讨论').disabled");
  await check("btn('DeepSeek Harness · 修改副本').disabled && btn('DeepSeek Harness · 单独讨论').disabled");
  await shot('light');
  await step("theme('dark')");
  await shot('dark');
  await click('Codex · 修改副本');
  await check("!el('dialog[open]').innerText.includes('旧绑定的工作') && has('新建会话')");
  await shot('continue');
  await step("[...el('dialog[open]').querySelectorAll('button')].find(b=>b.innerText.includes('搜索快捷键')).click()");
  await wait("target?.id==='second' && field('工作草稿')?.value==='原有草稿'");
  await check("!all('create').length && !all('run').length");
  await click('新建会话');
  await step("el('dialog[open] strong').closest('button').click()");
  await wait("target?.kind==='lead' && !el('dialog[open]')");
  await click('选择 Codex');
  await check("btn('Codex · 单独讨论') && !btn('Claude Code · 单独讨论')");
  await click('Codex · 修改副本');
  await click('新建会话');
  await wait("target?.id==='new-work' && field('工作草稿')?.value===''");
  await check("all('create').length===1 && all('create')[0].fingerprint==='codex-a' && !all('run').length");
  await click('新建会话');
  await click('Kimi Code · 单独讨论');
  await wait("target?.id==='new-topic' && has('只读') && has('发送给 Kimi')");
  await check("all('create-topic').length===1 && all('create-topic')[0].fingerprint==='kimi-r' && !all('send').length");
  await click('检查');
  await check("el('#slot').innerText==='K2'");
  await click('检查');
  await step("row('成果').click()");
  await wait("has('deliverables') && row('搜索快捷键').innerText.includes('Codex')");
  await check("!btn('团队')");
  await step("row('搜索快捷键').click()");
  await wait("target?.id==='second'");
  await step("patch((r,w)=>w.sessions.find(s=>s.id==='second').rounds.push({id:'running',phase:'running',started:Date.now()-8000,prompt:'给项目搜索添加快捷键。',message:'正在修改快捷键设置',activity:['读取项目列表'],files:[],checks:[]}))");
  await wait("target?.live && btn('检查').innerText.includes('看进度')");
  await wait("btn('选择 Codex')?.innerText.includes('执行中')");
  await check("btn('选择 Codex').parentElement.innerText.includes('搜索快捷键')");
  await shot('working-dark');
  await step("row('空白页引导').click()");
  await wait("target?.id==='design'");
  await click('选择 Codex');
  await wait("target?.id==='second' && !el('dialog[open]') && !all('run').length");
  await click('停止当前工作');
  await wait("!target?.live && btn('检查').innerText.includes('看结果')");
  await check("all('stop').length===1 && all('stop')[0].id==='second' && all('stop')[0].requestId==='running'");
  await wait("btn('选择 Codex')?.innerText.includes('待命')");
  w.setContentSize(1440,880);
  await step("theme('light');row('只看活跃项目').click()");
  await shot('wide');
  await click('新建会话');
  await click('Codex · 修改副本');
  await step("patch((r,w)=>{w.members[0].fingerprint='new-config'})");
  await wait("has('成员或项目状态已变化') && btn('新建会话').disabled");
  await click('返回');
  await step("flags.fail=true");
  await click('Claude Code · 修改副本');
  await wait("has('成员信息已更改') && !btn('Claude Code · 修改副本').disabled");
  await step("flags.fail=false;flags.delay=true;const b=btn('Claude Code · 修改副本');b.click();b.click()");
  await wait("delayed.length===1 && all('create').length===3");
  await click('关闭选择团队成员');
  await step("delayed.shift()()");
  await wait("work.sessions[0].id==='created-3'");
  await check("target?.id==='filter' && !el('dialog[open]')");
  await click('新建会话');
  await click('Claude Code · 修改副本');
  await click('新建会话');
  await wait("delayed.length===1");
  await step("move('B')");
  await wait("target?.dir==='B' && target.kind==='lead'");
  await step("delayed.shift()()");
  await wait("work.sessions[0].id==='created-4'");
  await check("target?.dir==='B' && target.kind==='lead' && !el('dialog[open]') && !has('只看活跃项目')");
  await step("flags.offline=true;move('A')");
  await wait("has('暂时无法读取会话')");
  await click('新建会话');
  await check("!all('newLead').length && !el('dialog[open]')");
  await step("flags.offline=false");
  await click('重新读取');
  await wait("el('[data-session-dock]') && btn('搜索全部会话') && !has('暂时无法读取会话')");
  await check("!all('run').length && !all('send').length && !all('steer').length && !all('model').length");

  assert.deepEqual(errors,[]);
  console.log('PASS member-first UI · 980x640 + 1440x880 · offline Electron');
  app.quit();
}).catch(e=>{console.error(e);app.exit(1);});
