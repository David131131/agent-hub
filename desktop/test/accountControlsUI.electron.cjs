// From the repository root after npm run build:renderer --prefix desktop:
// desktop/node_modules/.bin/electron desktop/test/accountControlsUI.electron.cjs [screenshot-directory]
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'accountControlsUI-'));
const output = process.argv[2] && path.resolve(process.argv[2]);
const timeout=setTimeout(()=>{console.error('accountControlsUI timed out');app.exit(1);},90000);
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
    entryPoints:[path.join(__dirname,'accountControlsUI.fixture.jsx')],bundle:true,jsx:'automatic',format:'esm',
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
    await check(`!el('button button') && [...document.querySelectorAll('dialog[open],#root,main,section[aria-label="官方 Agent"]')]
      .every(n=>n.scrollWidth<=n.clientWidth+1 && n.getBoundingClientRect().bottom<=innerHeight+1)`);
    if(!output)return;
    fs.mkdirSync(output,{recursive:true});
    fs.writeFileSync(path.join(output,name+'.png'),(await w.capturePage()).resize({width:w.getContentSize()[0]}).toPNG());
  };

  const rowClick=async(id,label)=>{
    const script='[...row("'+id+'").querySelectorAll("button")].find(b=>b.innerText.trim()==='+JSON.stringify(label)+'&&!b.disabled)';
    await wait(script);
    await step(script+'.click()');
  };
  const clean='!has("HIDDEN")&&!has("终端")&&!has("命令")&&!has("路径")&&!has("CLI")&&!has("Ping")';
  await wait('btn("官方 Agent") && btn("关闭 Codex")');
  await check(clean+' && !events.length && has("已启用 2 / 5") && has("未安装") && has("未配置")');
  await shot('light');
  await step('theme("dark")');
  await shot('dark');
  await click('重新检测');
  await check('all("refresh").length===1&&!all("test").length');
  await click('关闭 Codex');
  await check('has("其他项目")&&has("负责人")&&has("editor")&&!all("disable").length');
  await shot('disable');
  await click('取消');
  await click('关闭 Codex');
  await click('确认关闭');
  await wait('btn("启用 Codex") && row("codex").innerText.includes("已关闭")');
  await check('all("disable").length===1&&state["codex@editor"].disabled');
  await click('Codex 更多选项');
  await click('重新检测');
  await check('all("inspect").length===1 && !all("enable").length && btn("启用 Codex")');
  await click('启用 Codex');
  await wait('btn("关闭 Codex")');
  await check('all("inspect").length===2 && all("enable").length===1&&!all("test").length');
  await rowClick('codex','测试连接');
  await check('has("费用") && !all("test").length');
  await step('change("测试成员","codex@editor")');
  await click('开始测试');
  await wait('all("verified").length===1');
  await check('all("test")[0].id==="codex@editor"&&all("test")[0].dir==="A"&&row("codex").querySelector("[role=status]").innerText.includes("已连接")&&has("editor · Codex 测试通过")');
  await click('团队状态');
  await click('查看全部 6 人');
  await check('has("editor") && has("测试通过 1 / 6")');
  await click('团队状态');
  await step('flags.wrong=true');
  await rowClick('claude','测试连接');
  await click('开始测试');
  await check('has("测试未通过")&&all("verified").length===1');
  await step('flags.wrong=false;flags.hold=true');
  await click('启用 Kimi Code');
  await wait('btn("确认安装")');
  await check('!all("install").length');
  await click('确认安装');
  await click('继续授权');
  await wait('has("DEMO-1234")');
  await shot('code');
  await click('取消');
  await wait('all("cancel").length===1');
  await step('delayed.shift()();flags.hold=false');
  await check('!has("DEMO-1234") && all("enable").length===1');
  await click('启用 Gemini');
  await click('继续授权');
  await wait('btn("关闭 Gemini")');
  await check('all("login").length===2 && all("enable").length===2 && all("test").length===2');
  await click('启用 DeepSeek Harness');
  await wait('field("DeepSeek API 密钥")');
  await check('field("DeepSeek API 密钥").type==="password" && has("明文") && has("计费")');
  await shot('key');
  await step('change("DeepSeek API 密钥","fixture-only")');
  await click('保存并启用');
  await wait('btn("关闭 DeepSeek Harness")');
  await check('all("dshKey").length===1 && !document.body.outerHTML.includes("fixture-only")');
  await check('row("dsh").innerText.includes("待测试") && row("kimi").innerText.includes("待测试")');
  await step('set("gemini",{auth:"unknown"})');
  await wait('!has("editor · Codex 测试通过")');
  await wait('row("gemini").innerText.includes("待确认")');
  await shot('pending');
  for(const [id,name] of [['dsh','DeepSeek Harness'],['kimi','Kimi Code'],['gemini','Gemini']]){
    await click('关闭 '+name);
    await click('确认关闭');
    await click('启用 '+name);
    await wait('btn("关闭 '+name+'")');
    await rowClick(id,'测试连接');
    await click('取消');
  }
  await check('all("login").length===2 && all("dshKey").length===1 && all("test").length===2');
  await rowClick('dsh','测试连接');
  await click('开始测试');
  await wait('row("dsh").innerText.includes("测试通过") && all("verified").at(-1).id==="dsh"');
  await step('flags.fail="disable"');
  await click('关闭 Gemini');
  await click('确认关闭');
  await wait('has("关闭失败")');
  await check(clean+' && btn("关闭 Gemini")');
  await step('flags.fail="";theme("light")');
  await click('连接向导');
  await wait('el("#setup-title")');
  await check(clean+' && btn("进入对话").disabled');
  await shot('guide');
  await click('测试连接');
  await click('开始测试');
  await click('进入对话');
  await check('all("finish")[0].id==="codex" && !el("dialog[open]")');
  await click('云端 API');
  await wait('btn("关闭 Qwen")');
  await shot('cloud');
  await click('关闭 Qwen');
  await click('确认关闭');
  await wait('btn("测试已保存的连接").disabled');
  await check('has("已关闭")&&[...document.querySelectorAll("input")].some(n=>n.value==="fixture-qwen")');
  await click('启用 Qwen');
  await click('测试已保存的连接');
  await wait('has("测试成功")');
  await click('自定义 API');
  await click('关闭 自定义 API');
  await click('确认关闭');
  await check('btn("测试已保存的连接").disabled && el("input[type=url]").value.includes("example.invalid")');
  await click('本地模型');
  await click('关闭 Ollama');
  await click('确认关闭');
  await check('!all("local").length && btn("关闭 LM Studio")');
  await check('!field("Ollama 端口") && field("LM Studio 端口")');
  await click('启用 Ollama');
  await wait('field("Ollama 端口")');
  await check('!all("local").length && field("Ollama 端口").value==="11434"');
  await click('测试连接');
  await wait('btn("测试 fixture")');
  await check('all("local").length===1 && all("local")[0].action.type==="scan"');
  await shot('local');
  await click('官方 Agent');
  await step('flags.delayTest=true');
  await rowClick('claude','测试连接');
  await click('开始测试');
  await wait('delayed.length===1');
  await step('set("claude",{disabled:true})');
  await step('delayed.shift()()');
  await check('all("verified").length===3 && btn("启用 Claude Code")');
  await rowClick('codex','测试连接');
  await click('开始测试');
  await step('move("B")');
  await step('delayed.shift()()');
  await check('all("verified").length===3 && all("refresh").every(e=>!e.ping)');
  await step('set("claude",{disabled:false})');
  await rowClick('claude','测试连接');
  await click('开始测试');
  await wait('delayed.length===1');
  await step('set("claude",{disabled:true})');
  await step('set("claude",{disabled:false})');
  await step('delayed.shift()()');
  await check('all("verified").length===3 && btn("关闭 Claude Code")');
  await step('set("gemini",{installed:false,auth:"missing"})');
  await click('启用 Gemini');
  await click('打开指南');
  await wait('has("请按官方指南安装")');
  await step('flags.legacy=true;set("gemini",{installed:true,auth:"missing"})');
  await rowClick('gemini','连接');
  await click('继续授权');
  await check(clean+' && all("legacy").length===1');
  assert.deepEqual(errors,[]);
  console.log('PASS account controls: Electron 980x640 themes, scoped tests, setup, install, login, cancellation, key, global toggles and late replies');
  app.quit();
}).catch(e=>{console.error(e);app.exit(1);});
