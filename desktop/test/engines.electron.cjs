// From the repository root after npm run build:renderer --prefix desktop:
// desktop/node_modules/.bin/electron desktop/test/engines.electron.cjs [screenshot-directory]
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'engines-'));
const output = process.argv[2] && path.resolve(process.argv[2]);
const timeout=setTimeout(()=>{console.error('TeamPicker timed out');app.exit(1);},45000);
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
    entryPoints:[path.join(__dirname,'engines.fixture.jsx')],bundle:true,jsx:'automatic',format:'esm',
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
    await delay(110);
    await check(`!el('button button') && dialog().scrollWidth<=dialog().clientWidth+1 &&
      [...document.querySelectorAll('dialog[open] section,dialog[open] button,dialog[open] fieldset')].every(n=>n.scrollWidth<=n.clientWidth+1)`);
    if (!output) return;
    fs.mkdirSync(output,{recursive:true});
    fs.writeFileSync(path.join(output,name+'.png'),(await w.capturePage()).resize({width:980}).toPNG());
  };
  const open = () => step("btn('团队').click();dialog().scrollTop=0");
  const close = () => step("btn('取消').click()");
  await open();
  await check(`dialog().open && panel() && !fixture.calls.length && !fixture.saves.length &&
    panel().querySelectorAll('button').length===2 && panel().innerText.includes('仅限隔离任务')
    && panel().innerText.includes('文件内容') && panel().innerText.includes('官方 Agent')`);
  await check(`card('Claude Code').innerText.includes('原生') && card('Kimi Code').innerText.includes('原生 · 只读')
    && card('Qwen').innerText.includes('厂商 · 只读') && card('文档 · 自定义 API').innerText.includes('Hub · 隔离')`);
  await check(`routable('claude') && routable('compatible@文档') && !routable('ollama@工程师')
    && !routable('kimi') && !routable('qwen') && !routable('ollama')`);
  await shot('engines-light');
  await step("document.documentElement.dataset.theme='dark'");
  await shot('engines-dark');
  // A different draft member, a pending new name and a route edit all block both actions.
  await step("card('Ollama').click()");
  await check(`btn('验证并启用').disabled && btn('撤销').disabled && !panel().innerText.includes('other-model')`);
  await step("btn('验证并启用').click();btn('撤销').click();card('Ollama').click()");
  await check("!fixture.calls.length && !btn('验证并启用').disabled");
  await step("btn('添加成员').click()");
  await step(`change('[aria-label=使用账号]','ollama');change('[aria-label=成员名称]','新成员')`);
  await check("btn('验证并启用').disabled && btn('保存团队').disabled");
  await step("btn('取消添加').click()");
  await check("!btn('验证并启用').disabled");
  await step("btn('添加成员').click()");
  await step("change('[aria-label=成员名称]','新成员')");
  await step("btn('添加').click()");
  await check("!panel().innerText.includes('another-model') && btn('撤销').disabled && !routable('ollama@新成员')");
  await close();
  await open();
  await step("change(route,'compatible@文档')");
  await check("btn('撤销').disabled && btn('验证并启用').disabled");
  await step("change(route,'')");
  await check("!btn('撤销').disabled");
  await step("fixture.busy=true;render()");
  await check("btn('撤销').matches(':disabled') && btn('保存团队').disabled");
  await step("fixture.busy=false;render()");
  await step("fixture.reject=true;btn('验证并启用').click()");
  await check("el('[role=alert]').innerText.includes('工具测试未通过') && !routable('ollama@工程师')");
  await shot('engines-failed-dark');
  await step("fixture.reject=false;fixture.cancel=true;btn('验证并启用').click()");
  await check("!el('[role=alert]') && !routable('ollama@工程师') && fixture.calls.length===2");
  await step("fixture.cancel=false;fixture.hold=true;const b=btn('验证并启用');b.click();b.click()");
  await check(`fixture.calls.length===3 && fixture.calls.every(([id,on])=>id==='ollama@工程师' && on)
    && btn('验证中…') && btn('撤销').matches(':disabled') && btn('保存团队').disabled && !routable('ollama@工程师')`);
  await step("fixture.hold=false;fixture.refreshing=true;fixture.release()");
  await check("routable('ollama@工程师') && !routable('ollama') && !fixture.saves.length && btn('验证中…') && !btn('撤销中…')");
  await step("fixture.refreshing=false;fixture.finishRefresh()");
  await step("btn('撤销 Hub 引擎 · 工程师 · Ollama').click()");
  await check("!routable('ollama@工程师') && routable('compatible@文档') && fixture.calls.length===4 && fixture.calls.at(-1).join()==='ollama@工程师,false'");
  await step("change(route,'compatible@文档')");
  await step("btn('保存团队').click()");
  await check("!dialog().open && fixture.saves.length===1 && fixture.saves[0].routing.frontend==='compatible@文档'");
  console.log('PASS saved member identity, dirty and busy states, validation, cancellation, retries, single dispatch, routing');
  await open();
  await step("btn('撤销').click()");
  await check("!routable('compatible@文档') && btn('保存团队').disabled && !!el('[role=alert]')");
  await step("change(route,'')");
  await check("!btn('保存团队').disabled && !el('[role=alert]')");
  await step("btn('保存团队').click()");
  await step(`fixture.engines.claude={kind:'candidate'};fixture.engines.qwen={kind:'hub'};
    fixture.engines['ollama@工程师'].reason='长说明'.repeat(150);
    fixture.engines['ollama@工程师'].model='long-model-'.repeat(17);render()`);
  await open();
  await check("panel().querySelectorAll('button').length===2 && !routable('qwen') && routable('claude')");
  await shot('engines-long-dark');
  await close();
  await step("fixture.legacy=true;render()");
  await open();
  await check("!panel() && dialog().innerText.includes('只读 · 规划与评审') && !routable('compatible@文档')");
  await close();
  // The built-in independent provider is routable without first creating a named alias.
  await step(`fixture.legacy=false;fixture.team={...fixture.team,enabledAgents:['claude','codex','ollama'],agents:{}};
    fixture.engines.ollama={kind:'hub',model:'forge-8b'};render()`);
  await open();
  await check("routable('ollama') && btn('撤销') && !btn('验证并启用')");
  await close();
  assert.deepEqual(errors,[]);
  console.log('PASS stale route handling, reserved and native guards, long labels, 980x640 light/dark and legacy fallback');
  w.destroy();
  app.quit();
}).catch(e=>{console.error(e);app.exit(1);});
