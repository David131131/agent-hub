// From the repository root after npm run build:renderer --prefix desktop:
// desktop/node_modules/.bin/electron desktop/test/deliverables.electron.cjs [screenshot-directory]
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'deliverables-'));
const output = process.argv[2] && path.resolve(process.argv[2]);
app.setPath('userData',tmp);
app.dock?.hide();
app.on('quit',()=>fs.rmSync(tmp,{recursive:true,force:true}));
const delay=ms=>new Promise(r=>setTimeout(r,ms));

app.whenReady().then(async()=>{
  const assets=path.resolve(__dirname,'../dist/assets');
  const style=fs.readdirSync(assets).find(n=>n.endsWith('.css'));
  fs.copyFileSync(path.join(assets,style),path.join(tmp,'theme.css'));
  await require('esbuild').build({
    entryPoints:[path.join(__dirname,'deliverables.fixture.jsx')],bundle:true,jsx:'automatic',format:'esm',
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
    await run('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))');
  };
  const check=async js=>{
    if(!await run('!!('+js+')')) throw Error(js+'\n'+await run('document.body.innerText.slice(0,650)'));
  };
  const shot=async name=>{
    await delay(180);
    await check("!el('button button') && [...document.querySelectorAll('section[aria-label=成果中心],aside,footer,dialog[open],header')].every(n=>n.scrollWidth<=n.clientWidth+1)");
    if(!output)return;
    fs.mkdirSync(output,{recursive:true});
    const crop=name.startsWith('grid-') ? { x:0, y:0, width:740, height:596 } : undefined;
    fs.writeFileSync(path.join(output,name+'.png'),(await w.capturePage(crop)).toPNG());
  };
  await check('window.ready');
  for(const theme of ['light','dark']){
    w.setSize(980,640);
    await step("document.documentElement.dataset.theme='"+theme+"';events.length=0;render('"+theme+"')");
    if(theme==='dark'){
      await check("file('overview.pdf').getAttribute('aria-pressed')==='true'");
      await step("file('index.html').click()");
    }
    await check("el('iframe[sandbox]') && all('read')[0].revision==='r1' && !all('start').length");
    await shot('center-'+theme);
    // Reproduce a 980px app shell with space reserved for the project's sidebar and title bar.
    await step("el('#root').style.cssText='width:740px;height:596px';by('网格视图').click()");
    await check("by('列表视图') && by('成果中心').getBoundingClientRect().right<=740");
    await shot('grid-'+theme);
    await step("file('images/map.png').click()");
    await step("btn('对比').click()");
    await check("by('图片对比分割线') && el('img[alt=选中图片]')");
    await step("fill('图片对比分割线','34');by('全屏预览').click()");
    await check("by('图片对比分割线').value==='34' && by('成果中心').clientWidth===innerWidth");
    await shot('split-'+theme);
    if (process.platform==='darwin') {
      w.setSimpleFullScreen(true);
      await delay(240);
      assert(w.isSimpleFullScreen());
      await shot('fullscreen-'+theme);
      w.setSimpleFullScreen(false);
      await delay(200);
    }
    await step("by('退出全屏').click();el('#root').style.cssText=''");
    await step("by('列表视图').click()");
    await step("btn('继续修改').click()");
    await check("!el('input[name=attachItem]').checked && btn('添加到对话').disabled");
    await step("fill('修改要求','把路线标注放大一点');pick('执行成员','claude');el('input[name=attachItem]').click()");
    await shot('feedback-'+theme);
    await step("btn('添加到对话').click()");
    await check("all('draft').length===1 && all('draft')[0].agent==='claude' && all('draft')[0].attachItem && all('draft')[0].item.source==='candidate' && !all('start').length");
    await step("btn('导出').click()");
    await step("btn('打包 ZIP').click()");
    await step("el('dialog input:not(:checked)').click()");
    await check("!all('export').length");
    await shot('export-'+theme);
    await step("btn('选择保存位置').click()");
    await check("all('export')[0].format==='zip' && all('export')[0].items.length===2 && all('export')[0].items.every(i=>i.revision && !i.id)");
    await step("fill('搜索成果','ridges')");
    await check("document.querySelectorAll('[data-file]').length===1 && el('td') && document.body.innerText.includes('山间,云海')");
    await step("fill('搜索成果','');pick('成果分类','code');pick('成果排序','name')");
    await check("!file('index.html') && file('theme.ts')");
    await step("file('theme.ts').click()");
    await step("btn('对比').click()");
    await check("document.body.innerText.includes('12;') && document.body.innerText.includes('14;')");
    await step("file('data.json').click()");
    await check("btn('查看原文') && document.body.innerText.includes('浙西')");
    await step("pick('成果分类','')");
    await step("file('theme.ts').click();file('theme.ts').focus()");
    await step("document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft',bubbles:true}))");
    await check("file('theme.ts').getAttribute('aria-pressed')==='false'");
    await step("file('river.wav').click()");
    await check("el('audio[controls]')");
    await step("file('terrain.obj').click()");
    await check("el('canvas') || document.body.innerText.includes('无法预览模型')");
    await step("file('guide/notes.md').click()");
    await check("document.body.innerText.includes('徒步鞋')");
    await step("file('overview.pdf').click()");
    await check("document.body.innerText.includes('另存')");
    await step("el('header input').click()");
    await check("by('历史版本').options.length===2");
    await step("el('header input').click()");
    await step("pick('历史版本','20261219-072919-b571')");
    await check("document.body.innerText.includes('Token 未记录') && document.body.innerText.includes('历史快照缺失') && !el('iframe') && !btn('运行项目') && !btn('继续修改')");
    await step("pick('历史版本','')");
    await step("file('新插图.png').click()");
    await check("all('read').at(-1).assetId==='new' && all('read').at(-1).conversationId==='hike'");
    await step("btn('运行项目').click()");
    await check("!all('start').length && by('运行入口').value==='1'");
    await step("pick('运行入口','0')");
    await check("btn('启动运行').disabled && document.body.innerText.includes('未找到 Flask')");
    await step("pick('运行入口','1')");
    await step("btn('启动运行').click()");
    await check("all('web').length && all('start')[0].kind==='fastapi'");
    await step("btn('API 文档').click()");
    await check("events.filter(e=>e[0]==='web').at(-1)[4]===true");
    await step("window.onExit('not-the-current-token','其他页面')");
    await check("btn('运行日志') && !document.body.innerText.includes('其他页面')");
    await step("window.onExit(events.filter(e=>e[0]==='web').at(-1)[2],'页面意外退出')");
    await check("document.body.innerText.includes('页面意外退出') && document.body.innerText.includes('GET / 200') && !window.onExit");
    await shot('console-'+theme);
    await step("btn('重新启动').click()");
    await check("all('stop').length===1 && all('start').length===2");
    await step("btn('截图到草稿').click()");
    await check("all('capture').length===1 && all('draft').at(-1).attachment.type==='image/png' && all('stop').length===2");
    await step("window.phase='confirming';btn('运行项目').click()");
    await step("pick('运行入口','2')");
    await step("btn('试运行应用').click()");
    await step("btn('取消启动').click()");
    await check("all('stop').length===3");
    await step("window.phase='failed';btn('试运行应用').click()");
    await check("document.body.innerText.includes('启动失败')");
    await step("window.phase='';window.delay=true;btn('试运行应用').click()");
    await step("by('关闭运行控制台').click()");
    await delay(360);
    await check("all('stop').includes(window.mostRecentJob)");
    await step("window.delay=false;btn('运行项目').click()");
    await step("btn('启动运行').click()");
    await step("const web=events.filter(e=>e[0]==='web').at(-1);window.escJob=web[1];window.onExit(web[2],'')");
    await check("!el('dialog[open]') && all('stop').includes(window.escJob) && !window.onExit");
    await step("btn('运行项目').click()");
    await step("btn('启动运行').click()");
    await step("window.phase='exited'");
    await delay(1200);
    await check("document.body.innerText.includes('已退出') && btn('启动运行') && !btn('停止运行')");
    await step("window.phase='';btn('启动运行').click()");
    await check("btn('停止运行')");
    await step("window.runningID=events.filter(e=>e[0]==='web').at(-1)[1];render('other',{dir:'/empty',initialRunId:undefined})");
    await check("all('stop').includes(window.runningID)");

    await check("document.body.innerText.includes('还没有成果') && !file('index.html')");
    await step("render('bad',{dir:'/error'})");
    await check("document.body.innerText.includes('项目已移动')");
    await step("render('legacy',{legacy:true})");
    await step("btn('查看成果').click()");
    await check("all('view')[0]==='20261220-095720-a720'");
    await step("render('inline',{inline:true})");
    for(let i=0;i<40 && !await run("!!el('[data-inline-result] iframe')");i++)await delay(30);
    await check("el('[data-inline-result] iframe').getAttribute('sandbox')==='' && !el('iframe').srcdoc.includes('parent.location')");
    await shot('chat-web-'+theme);
    const starts = await run("all('start').length");
    await step("by('下一项预览').click()");
    await check("el('img[alt=\"images/map.png\"]')");
    await shot('chat-image-'+theme);
    await step("by('放大预览').click()");
    await check("el('dialog img')");
    await step("by('关闭images/map.png').click()");
    await step("btn('继续修改').click()");
    await step("fill('修改要求','调低山峰');btn('添加到对话').click()");
    await check("all('draft').at(-1).item.name==='images/map.png' && !all('draft').at(-1).attachItem && all('draft').at(-1).runId===all('draft').at(-1).item.runId");
    await step("btn('在成果中打开').click()");
    await check("file('images/map.png').getAttribute('aria-pressed')==='true' && all('read').at(-1).revision===all('jump').at(-1).revision && all('start').length==="+starts);
    await step("file('overview.pdf').click()");
    const reads = await run("all('read').length");
    await step("render('expired',{initialArtifact:{...all('jump').at(-1), revision:'expired'}})");
    await check("document.body.innerText.includes('原版本已不可用') && !el('[data-file][aria-pressed=true]') && all('read').length==="+reads);
    await step("file('index.html').click()");
    await check("el('iframe[sandbox]') && all('read').at(-1).name==='index.html'");
    await step("file('overview.pdf').click()");
    console.log('PASS',theme,'version, media, compare, filters, draft, export, runtime, shutdown, switching, report entry');
  }
  assert.deepEqual(errors,[]);
  app.quit();
}).catch(e=>{console.error(e);app.exit(1);});
