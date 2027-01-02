// From the repository root after npm run build:renderer --prefix desktop
// desktop/node_modules/.bin/electron desktop/test/onboarding919UI.electron.cjs [screenshot-directory]
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const { setTimeout: wait } = require('node:timers/promises');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'onboarding919-'));
const shots = process.argv[2] && path.resolve(process.argv[2]);
app.setPath('userData', tmp);
app.dock?.hide();
app.on('quit', () => fs.rmSync(tmp,{recursive:true,force:true}));
const timeout = setTimeout(()=>{ console.error('onboarding919 timed out'); app.exit(1); }, 90_000);

app.whenReady().then(async () => {
  const assets = path.resolve(__dirname, '../dist/assets');
  const style = fs.readdirSync(assets).find(name=>/^index-.+\.css$/.test(name));
  fs.copyFileSync(path.join(assets,style), path.join(tmp,'theme.css'));
  fs.cpSync(path.join(__dirname,'../public/mascots'),path.join(tmp,'mascots'),{ recursive:true });
  await require('esbuild').build({
    entryPoints:[path.join(__dirname,'onboarding919UI.fixture.jsx')], bundle:true, jsx:'automatic', format:'esm',
    outfile:path.join(tmp,'app.js'), define:{'process.env.NODE_ENV':'"production"'},
  });
  const header = fs.readFileSync(path.join(__dirname,'../index.html'),'utf8').split('<body>')[0];
  fs.writeFileSync(path.join(tmp,'index.html'), header +
    '<body><link rel="stylesheet" href="theme.css"><div id="root"></div><script type="module" src="./app.js"></script></body></html>');
  const win = new BrowserWindow({
    width:980, height:640, frame:false, show:false, focusable:false, skipTaskbar:true, enableLargerThanScreen:true,
    webPreferences:{ sandbox:true, nodeIntegration:false, contextIsolation:true, backgroundThrottling:false },
  });
  const wc = win.webContents;
  const errors=[];
  wc.setWindowOpenHandler(()=>({action:'deny'}));
  wc.session.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(_request,reply)=>{
    errors.push('Unexpected external request'); reply({cancel:true});
  });
  wc.on('console-message',e=>{if(e.level==='error') errors.push(e.message)});
  const js = s=>wc.executeJavaScript(s);
  await win.loadFile(path.join(tmp,'index.html'));
  async function check(s) {
    if (!await js('Boolean('+s+')')) {
      throw Error(s+'\n'+await js('document.body.innerText.slice(0,900)')+'\n'+errors.join('\n'));
    }
  }
  async function until(s) {
    for(let n=0;n<50;n++) {
      if (await js('Boolean('+s+')')) return;
      await wait(50);
    }
    await check(s);
  }
  async function step(s) {
    await js('(()=>{'+s+'})()');
    await js('new Promise(res=>{setTimeout(()=>res(true),80);requestAnimationFrame(()=>requestAnimationFrame(()=>res(true)))})');
  }
  async function click(label) {
    const b='btn('+JSON.stringify(label)+')';
    await until(b+' && !'+b+'.disabled');
    await step(b+'.click()');
  }
  async function shot(name) {
    await wait(130);
    assert.equal(win.isVisible(),false);
    assert.equal(win.isFocused(),false);
    await check(`!has("PRIVATE") && !has("CLI") && !has("终端") && !el("button button") &&
      [...document.querySelectorAll("dialog[open], [data-onboarding-guide]>div, [data-onboarding-example], footer")]
        .every(n=>n.getBoundingClientRect().bottom<=innerHeight+1&&n.scrollWidth<=n.clientWidth+1)`);
    await check(`[...document.querySelectorAll('img')].every(i=>i.naturalWidth>0)`);
    if(!shots)return;
    fs.mkdirSync(shots,{recursive:true});
    fs.writeFileSync(path.join(shots,name+'.png'),(await win.capturePage()).resize({width:win.getContentSize()[0]}).toPNG());
  }
  const fit="el('[data-onboarding-guide]>div').scrollHeight<=el('[data-onboarding-guide]>div').clientHeight+1";
  const verified='el("[data-onboarding-step]").dataset.onboardingStep==="ready"';
  await until('window.btn && el("#setup-title")');
  await check('chosen()==="claude" && btn("Check again").disabled && !btn("Create sample project").disabled && !events.length');
  await check('!btn("Set up later").disabled && el("#connection-claude button").disabled');
  await check(fit);
  await shot('detect-en-light');
  await step('patch({scanning:false,statuses:defaults()})');
  await check('chosen()==="codex" && btn("Get started").disabled && !events.length && !has("Passed")');
  await check('document.activeElement===choice("codex")');
  await check(fit);
  await shot('welcome-en-light');
  await click('Test');
  await check('!events.length && has("quota")');
  await click('Cancel');
  await click('Test');
  await click('Start test');
  await check(verified+' && all("test").length===1 && all("test")[0].id==="codex" && !btn("Get started").disabled');
  await shot('passed-en-light');
  await click('Create sample project');
  await check('all("sample")[0].id==="codex" && all("test").length===1 && el("[data-start-sample]")');
  await click('Get started');
  await check('all("finish")[0].id==="codex"');
  await step('update("codex",{auth:"unknown"})');
  await check('btn("Get started").disabled && has("Connection details changed")');
  await click('Create sample project');
  await check('!all("sample")[1].id && all("test").length===1');
  await click('Check again');
  await check('!all("refresh")[0].id && !has("Connection details changed")');
  await step('start({scanning:true,statuses:[],dark:true})');
  await step('choice("gemini").click();patch({scanning:false,statuses:defaults()})');
  await check('chosen()==="gemini" && all("choice").at(-1).id==="gemini" && !all("test").length');
  await shot('login-zh-dark');
  await click('连接');
  await until('btn("继续授权")');
  await click('取消');
  await check('!all("login").length && !all("test").length && !all("install").length');
  await step('choice("gemini").dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowLeft",bubbles:true}))');
  await check('chosen()==="codex"');
  await step('choice("codex").dispatchEvent(new KeyboardEvent("keydown",{key:"Home",bubbles:true}))');
  await check('chosen()==="claude"');
  await click('安装');
  await until('btn("确认安装")');
  await click('取消');
  await check('!all("install").length && !all("test").length');
  await step('choice("dsh").click()');
  await check('btn("开始使用").disabled && btn("启用")');
  await step('choice("kimi").click()');
  await check('has("只读") && has("登录状态待确认") && !btn("测试连接").disabled');
  await step('patch({localOnly:true})');
  await check('btn("测试连接").disabled && has("仅本地模式")');
  for (const [label,id] of [['本地模型','local'],['云端 API','cloud'],['自定义 API','api']]) {
    await click(label);
    await check('all("connections").at(-1).id==="'+id+'" && !all("test").length');
  }

  await step('start({enabled:["codex","codex@editor"],statuses:[state("codex"),state("codex@editor")],'+
    'config:{lead:"codex",reviewer:"codex",enabledAgents:["codex","codex@editor"],agents:{codex:{model:"base"},"codex@editor":{model:"editor"}}},'+
    'initialAgent:"codex@editor", test:{pingModel:"base"}})');
  await click('测试连接');
  await check('!el("select[aria-label=测试成员]") && has("editor · Codex")');
  await click('开始测试');
  await check('btn("开始使用").disabled && all("test")[0].id==="codex@editor" && has("测试未通过")');
  await step('patch({test:{pingModel:"editor"}})');
  await click('测试连接');
  await click('开始测试');
  await check(verified);
  await step('choice("codex").click()');
  await check('btn("开始使用").disabled');
  await step('start({dir:"p",hold:"test"})');
  await check('!el("[data-onboarding-sample]")');
  await click('测试连接');
  await step('const b=btn("开始测试");b.click();b.click()');
  await check('all("test").length===1 && choice("claude").disabled && btn("稍后设置").disabled');
  await step('update("codex",{auth:"ok"})');
  await step('settle()');
  await check('btn("进入对话").disabled && !all("finish").length');
  await step('patch({hold:""})');
  await click('测试连接');
  await click('开始测试');
  await click('进入对话');
  await check('all("finish")[0].id==="codex"');

  await step('start({hold:"test"})');
  await click('测试连接');
  await click('开始测试');
  await step('patch({enabled:["gemini","claude"]})');
  await step('settle()');
  await check('!choice("codex") && !choice("gemini").disabled && btn("开始使用").disabled && !all("finish").length');
  await step('start({refreshError:true})');
  await click('重新检测');
  await check('has("检测失败") && !has("PRIVATE") && !btn("重新检测").disabled && !all("test").length');
  await step('patch({refreshError:false})');
  await click('重新检测');
  await check('!el("[role=alert]") && all("refresh").length===2 && !all("test").length');

  await step('start({firstRun:true,dir:"p",hold:"sample",scanning:true, dark:true})');
  await step('const b=btn("创建示例项目");b.click();b.click();el("[data-onboarding-guide]").dispatchEvent(new Event("cancel",{cancelable:true}))');
  await check('all("sample").length===1 && !all("dismiss").length && !all("test").length && btn("创建示例项目")===undefined && btn("稍后设置").disabled');
  await step('settle()');
  await check('!btn("创建示例项目").disabled && !el("[role=alert]")');
  await step('patch({hold:"",sampleError:"/private/PRIVATE"})');
  await click('创建示例项目');
  await check('has("未能创建示例") && !has("PRIVATE")');
  await step('patch({safe:true,scanning:false,sampleError:"请选择新的示例位置。"})');
  await click('创建示例项目');
  await check('has("请选择新的示例位置。")');
  await shot('example-retry-zh-dark');
  await step('start({enabled:[],mascots:"off"})');
  await check('!el("[data-onboarding-agent]") && !el("img") && has("其他连接方式")');
  await click('创建示例项目');
  await check('all("sample").length===1 && !all("test").length && !all("finish").length');
  await step('start({mascots:"off",initialAgent:"kimi",dir:"p"})');
  await check('!el("img") && chosen()==="kimi" && !el("[data-start-sample]")');
  await step('start({enabled:Array.from({length:24},(_,i)=>"codex@long-editor-name-"+i),'+
    'initialAgent:"codex@long-editor-name-23",dir:"p"})');
  await check('choice(chosen())===document.activeElement && choice(chosen()).parentElement.scrollTop>0');
  await step('choice(chosen()).dispatchEvent(new KeyboardEvent("keydown",{key:"Home",bubbles:true}))');
  await check('chosen()==="codex@long-editor-name-0" && !all("test").length');
  await step('start({dark:true,initialAgent:"dsh"})');
  await check('chosen()==="dsh" && btn("开始使用").disabled');
  await step('const lang=el("select");lang.value="en";lang.dispatchEvent(new Event("change",{bubbles:true}))');
  await check('has("Connect your first agent") && chosen()==="dsh"');
  await shot('off-en-dark');
  await click('Set up later');
  await check('all("dismiss").length===1 && !all("test").length');
  // A guide refresh must probe Git, even when Node is already available.
  await step('start({locale:"en",git:{state:"timeout"}})');
  await until('has("Git check timed out")');
  await step('el("[data-setup-check] > button").click()');
  await check('has("Git can take longer") && !has("Official Git installation guide")');
  await step('patch({git:{state:"ready",version:"2.53.0"}})');
  await click('Check again');
  await until('has("Git 2.53.0")');
  await check('all("environment").length===2 && all("refresh").length===1 && !all("test").length && !all("runtime").length');
  // An older check must not replace a later successful retry.
  await step('start({hold:"environment",git:{state:"failed"}})');
  await until('all("environment").length===1');
  await step('patch({hold:"",git:{state:"ready",version:"2.53.0"}})');
  await click('重新检测');
  await until('has("开发环境已就绪")');
  await step('settle()');
  await check('has("开发环境已就绪") && !has("Git 未就绪") && !all("test").length');
  await step('el("[data-setup-check] > button").click();patch({git:{state:"missing"}})');
  await click('检查环境');
  await until('has("未找到 Git")');
  await step('patch({git:{state:"failed"}})');
  await click('检查环境');
  await until('has("Git 未返回有效版本")');
  await step('patch({git:{state:"timeout"}})');
  await click('检查环境');
  await until('has("Git 检测超时")');
  await check('!has("Git 官方安装说明") && !all("test").length && !all("runtime").length');
  assert.deepEqual(errors,[]);
  console.log('PASS hidden onboarding for detection, privacy, consent, alias, stale tests, local-only, sample, keyboard and both languages');
  win.destroy(); clearTimeout(timeout); app.quit();
}).catch(error=>{ console.error(error); app.exit(1); });
