// From the repository root after npm run build:renderer --prefix desktop:
// desktop/node_modules/.bin/electron desktop/test/browserChecksUI.electron.cjs [screenshot-directory]
const { app, BrowserWindow, ipcMain, protocol, nativeImage } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'browserChecksUI-')));
const output = process.argv[2] && path.resolve(process.argv[2]);
protocol.registerSchemesAsPrivileged([{ scheme:'hub-preview', privileges:{ standard:true, secure:true, corsEnabled:true } }]);
const timeout=setTimeout(()=>{console.error('UI test timed out');app.exit(1);},75000);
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
    entryPoints:[path.join(__dirname,'browserChecksUI.fixture.jsx')],bundle:true,jsx:'automatic',format:'esm',
    outfile:path.join(tmp,'app.js'),define:{'process.env.NODE_ENV':'"production"'},
  });
  const html=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8').split('<body>')[0];
  fs.writeFileSync(path.join(tmp,'index.html'),html+'<body><link rel="stylesheet" href="theme.css"><div id="root"></div><script type="module" src="./app.js"></script></body></html>');
  const project=path.join(tmp,'project');
  fs.mkdirSync(project);
  const preview=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><style>
    body{background:#eff3ef;color:#183c32;padding:6vw;font:14px system-ui;margin:0}
    header{font-size:12px;letter-spacing:1px;display:flex;align-items:center;gap:9px}
    header:before{content:"";width:12px;height:12px;border-radius:4px;background:#22654f}
    h1{font-size:clamp(24px,7vw,37px);margin:7vw 0 16px;letter-spacing:-1px}
    button{background:none;cursor:pointer;border:0;color:#476258;font:13px system-ui;padding:6px 14px;border-radius:18px}
    button:first-of-type{background:#184f3f;color:white}
    main{margin-top:20px;background:white;padding:0 16px;border-radius:12px}
    p{display:flex;gap:10px;align-items:center;margin:0;padding:16px 0;border-bottom:1px solid #edf2f1}
    p:last-child{border:0}p:before{content:"";border-radius:50%;width:15px;height:15px;border:1px solid #80a796}
    p:last-child:before{background:#367260;box-shadow:inset 0 0 0 3px white}
    s{color:#768b84}small{margin-left:auto;color:#768b84;font-size:12px}
  </style><header>日程簿 · 本地示例</header><h1>今日清单</h1><button>全部</button><button>待办</button><button>已完成</button>
  <main><p>准备评审材料<small>09:30</small></p><p>整理用户反馈<small>14:00</small></p><p><s>完成页面初稿</s><small>昨天</small></p></main></html>`;
  for(const name of ['index.html','details.html']) fs.writeFileSync(path.join(project,name),preview);
  const native=path.join(tmp,'native.cjs');
  await require('esbuild').build({entryPoints:[path.resolve(__dirname,'../electron/pageView.ts')],bundle:true,
    platform:'node',format:'cjs',external:['electron'],outfile:native});
  const {PageView}=require(native);
  const page=new PageView();
  const preload=path.join(tmp,'test.cjs');
  fs.writeFileSync(preload,`
    const {contextBridge,ipcRenderer}=require('electron');
    const api={};
    for(const method of ['open','resize','close','capture'])api[method]=(...args)=>ipcRenderer.invoke(method,...args);
    contextBridge.exposeInMainWorld('preview',api);
  `);
  let token;
  ipcMain.handle('open',(_,req)=>{
    token=req.token;
    return page.open(w,req,async()=>project);
  });
  for(const method of ['resize','close','capture'])ipcMain.handle(method,(_,...args)=>page[method](...args));
  const w = new BrowserWindow({width:980,height:640,frame:false,show:false,enableLargerThanScreen:true,
    webPreferences:{preload,sandbox:true,nodeIntegration:false,contextIsolation:true,backgroundThrottling:false}});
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
  const wait=async js=>{
    for(let n=0;n<110;n++){
      if(await run('!!('+js+')')) return;
      await delay(40);
    }
    await check(js);
  };
  const click=async label=>{
    const name=JSON.stringify(label);
    await wait('btn('+name+') && !btn('+name+').disabled');
    await step('click('+name+')');
  };
  const geometry=async()=>{
    await delay(130);
    const view=w.contentView.children[0];
    assert.ok(view);
    const bounds=view.getBounds();
    const area=await run("el('[data-preview-viewport]').getBoundingClientRect().toJSON()");
    const panel=await run("el('[data-checks-panel]').getBoundingClientRect().toJSON()");
    for(const key of ['x','y','width','height'])assert.ok(Math.abs(area[key]-bounds[key])<=1,JSON.stringify({area,bounds}));
    assert.ok(bounds.x+bounds.width<=panel.left+1 && bounds.width>200 && panel.width>260);
    await check(`!el('button button') && [...document.querySelectorAll('dialog[open], [data-checks-panel], [data-checks-panel] div')]
      .every(n=>n.scrollWidth<=n.clientWidth+1)`);
    return bounds;
  };
  const shot=async name=>{
    const bounds=await geometry();
    if(!output)return;
    fs.mkdirSync(output,{recursive:true});
    // BrowserWindow and its native child have separate framebuffers. Align the two captures at the tested bounds.
    const frame=nativeImage.createFromBuffer((await w.capturePage()).toPNG());
    const {width,height}=frame.getSize();
    const pixels=frame.toBitmap();
    const scale=width/w.getContentBounds().width;
    const child=nativeImage.createFromBuffer(Buffer.from(await page.capture(token)));
    const raw=child.toBitmap();
    const size=child.getSize();
    assert.ok(Math.abs(bounds.width*scale-size.width)<=2 && Math.abs(bounds.height*scale-size.height)<=2);
    const x=Math.round(bounds.x*scale),y=Math.round(bounds.y*scale);
    for(let row=0;row<size.height;row++)
      raw.copy(pixels,4*((row+y)*width+x),row*size.width*4,(row+1)*size.width*4);
    fs.writeFileSync(path.join(output,name+'.png'),nativeImage.createFromBitmap(pixels,{width,height}).resize({width:980}).toPNG());
  };
  const end=async()=>{
    await step('unmount()');
    await delay(80);
    assert.equal(w.contentView.children.length,0);
  };
  for(const theme of ['light','dark']){
    await step("render('runtime','"+theme+"')");
    await click('启动运行');
    await wait("btn('网页验收')");
    const child=w.contentView.children[0];
    if(theme==='dark'){
      await step("const device=el('select[aria-label=预览尺寸]');device.value=390;device.dispatchEvent(new Event('change',{bubbles:true}))");
    }
    await click('网页验收');
    await check("!all('start').length && !el('[data-checks-panel] input:checked')");
    await check("btn('"+(theme==='light'?'浅色':'深色')+"').ariaPressed==='true'");
    await click('桌面');
    await check("btn('开始验收').disabled");
    await click('桌面');
    await click('手机');
    await click(theme==='light'?'深色':'浅色');
    await shot('settings-'+theme);
    await check(`el('[data-checks-panel] fieldset').getBoundingClientRect().bottom <= el('[data-checks-panel] > div:last-child').getBoundingClientRect().top`);
    await step("flags.reject=true;click('开始验收')");
    await check("has('页面已切换')");
    await step("flags.reject=false;flags.delayPoll=true;click('开始验收');btn('开始验收')?.click()");
    await check(`all('start').length===2 && all('start').every(r=>r.devices.join()==='desktop,phone'
      && r.schemes.length===2 && r.runId==='review-17' && r.dir==='/fixture'
      && !r.interact && !r.vision && r.token===all('runtime')[0].key)`);
    await wait("window.releasePoll");
    await click('暂停');
    await step("flags.delayPoll=false;releasePoll();delete window.releasePoll");
    await check("has('已暂停')");
    await click('手动接管');
    await check("has('手动接管')");
    await shot('manual-'+theme);
    await step("flags.controlError=true;click('继续')");
    await check("has('请稍后再试') && has('手动接管')");
    await step("flags.controlError=false;click('继续')");
    await check("has('验收中')");
    await step('flags.finish=true');
    await wait("has('验收失败')");
    await check("has('0/1 通过') && has('1/1 通过') && has('1 项未验证') && !all('shot').length");
    await step("el('ol li:nth-child(2) button').click()");
    await click('查看同设备页面');
    await wait("el('figure img')?.naturalWidth");
    await check("all('shot')[0].shot==='desktop-1'");
    await click('只看问题');
    await check("!has('打开项目首页')");
    await shot('failure-'+theme);
    await step("el('ol li:nth-child(2) button').click()");
    await click('查看截图');
    await wait("has('证据已清理')");
    await geometry();
    await step("el('ol li button').click()");
    await click('查看截图');
    await wait("el('figure img')?.naturalWidth");
    await check("all('shot').at(-1).shot==='phone-1' && !all('draft').length");
    await click('起草修复请求');
    await check("!el('ol input').checked && !all('draft').length");
    await step("el('ol input').click();flags.failedDraft=true;click('添加到对话')");
    await check("has('草稿暂时不可写') && !all('draft').length");
    await step("flags.failedDraft=false;btn('添加到对话').scrollIntoView({block:'end'})");
    await shot('draft-'+theme);
    assert.equal(w.contentView.children[0],child);
    await check("all('page').length===1 && !all('close').length");
    await click('添加到对话');
    await check("all('draft').length===1 && all('draft')[0].text.includes('选择「待办」') && all('draft')[0].attached==='image/png' && all('draft')[0].size>0");
    await check("all('close').length===1 && all('stopRuntime').length===1");
    await end();
    console.log(theme,'runtime, controls, stale status, evidence and drafts passed');
  }
  await step("render('static','dark')");
  await wait("btn('网页验收')?.disabled");
  await check("all('page').length===1 && !all('page')[0].interactive && !all('start').length");
  await click('开启交互');
  await click('网页验收');
  await step(`el('textarea').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}));
    document.querySelectorAll('[data-checks-panel] input').forEach(n=>n.click())`);
  await check("all('page').length===2 && all('page')[1].interactive && !all('start').length");
  await shot('static-dark');
  await click('开始验收');
  await check("all('start')[0].token===all('page')[1].token && all('start')[0].interact && all('start')[0].vision && !all('start')[0].runId");
  await click('停止验收');
  await check("has('已停止') && all('command').length===1");
  await click('再次验收');
  await check("!el('[data-checks-panel] input:checked')");
  await click('开始验收');
  await step("click('下一个文件')");
  await wait("all('page').length===3");
  await check("all('page')[2].name==='details.html' && all('command').length===2 && all('command').every(c=>c.command==='stop')");
  await end();
  await step("render('dev')");
  await click('启动开发预览');
  await click('网页验收');
  await geometry();
  await step("flags.wait=true;click('开始验收')");
  await wait("window.releaseStart");
  await end();
  await step("releaseStart()");
  await check("all('command').length===1 && all('command')[0].command==='stop'");
  console.log('static interaction gate, file switch, dev and late start cleanup passed');
  w.setSize(1320,844);
  await step("render('runtime','dark')");
  await click('启动运行');
  await click('网页验收');
  await geometry();
  await step("flags.confirm=true;flags.pollError=true;click('开始验收')");
  await check("has('等待确认') && !btn('暂停') && !!btn('停止验收')");
  await wait("has('状态同步失败')");
  await step('flags.pollError=false');
  w.setSize(980,640);
  await geometry();
  await wait("has('验收中') && !has('状态同步失败')");
  await check("all('start').length===1 && all('page').length===1");
  await step("exitPage('unrelated','错误')");
  await check("has('验收中')");
  await step("exitPage(all('page')[0].token,'页面进程退出')");
  await wait("has('页面进程退出') && !el('[data-checks-panel]')");
  await check("all('command').length===1 && all('command')[0].command==='stop' && all('close').length===1");
  await end();
  console.log('resize, confirmation, retry and page exit cleanup passed');
  await step("render('history')");
  await check("!all('latest').length");
  await step("flags.wrongRun=true;click('网页验收报告')");
  await check("has('没有与此版本对应') && !has('选择「待办」')");
  await step("flags.wrongRun=false;click('刷新网页验收报告')");
  await check("has('选择「待办」') && all('latest')[1].runId==='review-17'");
  await click('反馈到草稿');
  await click('添加到对话');
  await check("all('draft').length===1 && !all('draft')[0].attached && !all('shot').length && !all('start').length");
  await end();
  console.log('history isolation and optional text-only draft passed');
  assert.deepEqual(errors,[]);
  w.destroy();
  app.quit();
}).catch(e=>{console.error(e);app.exit(1);});
