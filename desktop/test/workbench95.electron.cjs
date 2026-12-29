// From the repository root after npm run build:renderer --prefix desktop:
// desktop/node_modules/.bin/electron desktop/test/workbench95.electron.cjs [screenshot-directory]
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'workbench95-'));
const output = process.argv[2] && path.resolve(process.argv[2]);
const timeout=setTimeout(()=>{console.error('workbench95 timed out');app.exit(1);},90000);
app.on('will-quit',()=>clearTimeout(timeout));
app.setPath('userData',tmp);
app.commandLine.appendSwitch('force-prefers-reduced-motion');
app.dock?.hide();
app.on('quit',()=>fs.rmSync(tmp,{recursive:true,force:true}));
const delay=ms=>new Promise(r=>setTimeout(r,ms));

app.whenReady().then(async()=>{
  const assets=path.resolve(__dirname,'../dist/assets');
  const style=fs.readdirSync(assets).find(n=>n.startsWith('index-') && n.endsWith('.css'));
  fs.copyFileSync(path.join(assets,style),path.join(tmp,'theme.css'));
  await require('esbuild').build({
    entryPoints:[path.join(__dirname,'workbench95.fixture.jsx')],bundle:true,jsx:'automatic',format:'esm',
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

  await wait("btn('查看团队动态') && btn('切换到工作 · 只看活跃项目') && btn('查看团队动态').textContent.includes('4')");
  await check("matchMedia('(prefers-reduced-motion: reduce)').matches");
  await shot('studio');
  await click('像素工位');
  await check("btn('像素工位').ariaExpanded==='false' && btn('查看团队动态')");
  await click('查看团队动态');
  await step("Array.from(el('dialog[open]').querySelectorAll('button')).find(b=>b.innerText.includes('测试键盘快捷键')).click()");
  await check("all('locate').at(-1)?.taskId==='shortcuts'");
  await click('像素工位');
  await click('定位 Codex 的等待事项');
  assert.deepEqual(await run("all('locate').slice(-1)"),[{type:'locate',dir:'A',runId:'plan',taskId:'rank',requestId:'help'}]);
  await click('查看团队动态');
  await check("has('验证搜索结果排序') && has('先显示最近会话还是已置顶会话？')");
  await shot('activity');
  await step("Array.from(el('dialog[open]').querySelectorAll('button')).find(b=>b.innerText.includes('只看活跃项目')).click()");
  await wait("target?.kind==='work' && target.id==='filter' && !el('dialog[open]')");
  await step("key('k',{metaKey:true})");
  await wait("field('搜索项目会话') && !has('正在查找')");
  await check("all('search').length===0");
  await step("change('搜索项目会话','重复授权')");
  await wait("el('dialog[open]').innerText.includes('重复授权')");
  await step("key('Enter')");
  await wait("all('select').at(-1)?.matchId==='m-2'");
  await step("key('k',{ctrlKey:true})");
  await wait("document.activeElement===field('搜索项目会话')");
  await step("key('k',{ctrlKey:true})");
  await wait("options().length===50");
  await check("document.activeElement===field('搜索所有项目') && document.activeElement.maxLength===512");
  await step("change('搜索所有项目','搜索')");
  await wait("options().length===50 && all('search').at(-1).query==='搜索'");
  await shot('light');
  await step("key('PageDown')");
  await wait("options().length===3 && all('search').at(-1).offset===50");
  await step("key('ArrowUp')");
  await check("options()[2].ariaSelected==='true'");
  await step("key('PageUp')");
  await wait("options().length===50 && all('search').at(-1).offset===0");
  await step("change('所有来源','work')");
  await step("change('所有成员','Codex')");
  await step("change('所有状态','waiting')");
  await step("change('不限时间','week')");
  await wait("options().length===1 && all('search').at(-1).since");
  const filters=await run("all('search').at(-1)");
  assert.deepEqual([filters.member,filters.kind,filters.status,filters.offset],['Codex','work','waiting',0]);
  await click('清除筛选');
  await wait("options().length===50");
  await step("change('搜索所有项目','slow')");
  await wait("delayed.length===1");
  await step("change('搜索所有项目','partial')");
  await wait("has('部分项目未能完整搜索')");
  await step("delayed.shift()()");
  await check("!has('stale') && has('部分项目未能完整搜索')");
  await step("change('搜索所有项目','empty')");
  await wait("has('没有匹配的项目或会话')");
  await step("flags.fail=true;change('搜索所有项目','搜索')");
  await wait("has('本地索引读取失败')");
  await click('重试');
  await wait("options().length===50");
  await check("document.activeElement===field('搜索所有项目')");
  await step("key('ArrowDown')");
  await step("key('Enter',{isComposing:true})");
  await check("!all('open').length");
  await step("flags.hold=true;flags.missing=true;key('Enter');key('Enter')");
  await wait("delayed.length===1 && has('正在打开')");
  await check("all('open').length===1");
  await step("flags.hold=false;delayed.shift()()");
  await wait("has('项目已移动') && field('搜索所有项目').value==='搜索' && options().length===50");
  await step("key('Enter')");
  await wait("!el('dialog[open]') && all('open').length===2");
  assert.deepEqual(await run("all('open').map(r=>[r.id,r.projectKey,r.matchId])"),
    [['session-1','project-1','match-1'],['session-1','project-1','match-1']]);
  await click('搜索全部会话');
  await click('快捷操作');
  await wait("document.activeElement===btn('新建会话')");
  await step("key('ArrowDown')");
  await check("document.activeElement===btn('新建项目')");
  await step("key('ArrowUp');document.activeElement.click()");
  await check("all('action').length===1 && all('action')[0].id==='newSession' && !el('dialog[open]')");
  await step("theme('dark');lang('en')");
  await wait("btn('Search all sessions') && btn('View team activity')");
  await wait("el('section[aria-label=\"Pixel studio\"] [data-desk-agent=codex]').textContent.includes('View request') && btn('View team activity').textContent.includes('4')");
  await check("el('[data-desk-agent=codex]').textContent.includes('Awaiting your input')");
  await check("Array.from(el('section[aria-label=\"Pixel studio\"]').querySelectorAll('button span')).filter(n=>['Codex','View request'].includes(n.textContent)).length===2");
  await check("Array.from(el('section[aria-label=\"Pixel studio\"]').querySelectorAll('button span')).filter(n=>['Codex','View request'].includes(n.textContent)).every(n=>n.scrollWidth<=n.clientWidth+1)");
  await check("el('section[aria-label=\"Pixel studio\"] [title*=waiting]').scrollWidth<=el('section[aria-label=\"Pixel studio\"] [title*=waiting]').clientWidth+1");
  await shot('studio-dark');
  await click('Search all sessions');
  await click('All projects');
  await step("change('Search all projects','search')");
  await wait("options().length===50 && all('search').at(-1).query==='search'");
  await check("has('All sources') && has('All members') && has('All statuses') && has('Any time')");
  await shot('dark');
  await click('CloseSearch sessions');
  w.setContentSize(1440,880);
  await click('View team activity');
  await shot('wide');
  await click('CloseTeam activity');
  await step("move(undefined)");
  await wait("!btn('Search all sessions')");
  await step("key('k',{ctrlKey:true})");
  await wait("options().length===50");
  await click('Quick actions');
  await check("!btn('New session') && btn('Settings')");
  assert.deepEqual(errors,[]);
  console.log('PASS workspace search and pixel activities · offline Electron · zh/en, 980×640 + 1440×880');
  app.quit();
}).catch(e=>{console.error(e);app.exit(1);});
