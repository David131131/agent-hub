// npm --prefix desktop run build:renderer
// desktop/node_modules/.bin/electron desktop/test/handoff96.electron.cjs [screenshot directory]
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'handoff96-'));
const output = process.argv[2] && path.resolve(process.argv[2]);
const delay = ms => new Promise(resolve => setTimeout(resolve,ms));
app.setPath('userData',tmp);
app.dock?.hide();
app.on('quit',()=>fs.rmSync(tmp,{recursive:true,force:true}));
const timeout = setTimeout(()=>app.exit(1),60000);
app.on('will-quit',()=>clearTimeout(timeout));

app.whenReady().then(async()=>{
  const assets = path.resolve(__dirname,'../dist/assets');
  fs.copyFileSync(path.join(assets,fs.readdirSync(assets).find(n=>n.endsWith('.css'))),path.join(tmp,'theme.css'));
  fs.cpSync(path.join(__dirname,'../public/mascots'),path.join(tmp,'mascots'),{recursive:true});
  await require('esbuild').build({
    entryPoints:[path.join(__dirname,'handoff96.fixture.jsx')],
    bundle:true, jsx:'automatic', format:'esm', outfile:path.join(tmp,'app.js'),
    define:{'process.env.NODE_ENV':'"production"'},
  });
  const head = fs.readFileSync(path.join(__dirname,'../index.html'),'utf8').split('<body>')[0];
  fs.writeFileSync(path.join(tmp,'index.html'),head+
    '<body><link rel="stylesheet" href="theme.css"><div id="root"></div><script type="module" src="./app.js"></script></body></html>');
  const w = new BrowserWindow({width:980,height:640,frame:false,show:false,enableLargerThanScreen:true,
    webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true,backgroundThrottling:false}});
  const wc = w.webContents;
  const run = js => wc.executeJavaScript(js);
  const errors = [];
  wc.on('console-message',e=>{ if(e.level==='error') errors.push(e.message); });
  await w.loadFile(path.join(tmp,'index.html'));
  const step = async js=>{await run('(()=>{'+js+'})()'); await delay(65);};
  const check = async js=>{
    if (!await run('!!('+js+')')) throw Error(js+'\n'+await run('document.body.innerText.slice(-1000)')+'\n'+errors);
  };
  const wait = async js=>{
    for (let n=0;n<100;n++) {
      if (await run('!!('+js+')')) return;
      await delay(40);
    }
    await check(js);
  };
  const click = async label=>{
    const button='btn('+JSON.stringify(label)+')';
    await wait(button+' && !'+button+'.disabled');
    await step(button+'.click()');
  };
  const shot = async name=>{
    await delay(120);
    await check('[...document.querySelectorAll("main, dialog[open], footer")].every(n=>n.scrollWidth<=n.clientWidth+1 && n.getBoundingClientRect().bottom<=innerHeight+1)');
    if (!output) return;
    fs.mkdirSync(output,{recursive:true});
    fs.writeFileSync(path.join(output,name+'.png'),(await w.capturePage()).resize({width:w.getContentSize()[0]}).toPNG());
  };
  const open=async()=>{
    await click('请其他成员复核');
    await step('change("选择复核成员","gemini:test-reviewer")');
  };
  const toggle=async name=>step('field('+JSON.stringify(name)+').click()');
  const focusModes=()=>step('el("dialog [role=group]").scrollIntoView({block:"start"})');
  const editor='field("编辑src/projects.ts")';
  const chosen='src/projects.ts';
  await open();
  await check('btn("必要上下文").ariaPressed==="true" && !reads.length && !field(".env") && !field("src/auth.js")');
  await click('精简');
  await click('必要上下文');
  await check('!reads.length && !commands.includes("pinReview")');
  await toggle(chosen);
  await wait(editor+'?.value.includes("const visible")');
  await check(editor+'.value.includes("const newest") && reads.length===1');
  await focusModes();
  await check(editor+'.scrollHeight<='+editor+'.clientHeight+1');
  await shot('context-980-light');
  await step('change("编辑src/projects.ts",'+editor+'.value+"\\n// context edit")');
  await click('精简');
  await check('!'+editor+'.value.includes("const newest") && !'+editor+'.value.includes("context edit")');
  await focusModes();
  await shot('changes-980-light');
  await step('change("编辑src/projects.ts","+ concise edit")');
  await click('必要上下文');
  await check(editor+'.value.endsWith("context edit") && reads.length===1');
  await click('精简');
  await check(editor+'.value==="+ concise edit" && reads.length===1');
  await step('change("编辑src/projects.ts","password=example")');
  await check('btn("预览复核材料").disabled');
  await step('change("编辑src/projects.ts","x".repeat(7999))');
  await check('btn("预览复核材料").disabled && has("8000")');
  await step('change("编辑src/projects.ts","+ concise edit")');
  await toggle('src/next.ts');
  await wait('has("原始差异已截断") && !field("编辑src/next.ts").value.includes("unfinished")');
  await toggle('test/setup.ts');
  await wait('field("test/fourth.ts").disabled && reads.length===3');
  await toggle('test/setup.ts');
  await toggle('src/next.ts');
  await toggle('test/local.ts');
  await wait('has("可能含有凭证") && !field("编辑test/local.ts")');
  await check('!reads.includes("test/fourth.ts")');
  await step('el("dialog details summary").click();change("选择变更文件","src/projects.ts")');
  await click('读取差异');
  await wait('field("文件差异原文")');
  await step('const f=field("文件差异原文");const i=f.value.indexOf("!p.archived");f.focus();f.setSelectionRange(i,i+11);f.dispatchEvent(new MouseEvent("mouseup",{bubbles:true}))');
  await click('加入所选差异');
  await check('field("复核选段").value.endsWith("!p.archived")');
  await click('预览复核材料');
  const draft=await run('el("dialog pre").textContent');
  assert.ok(draft.includes('concise edit') && draft.includes('!p.archived'));
  assert.doesNotMatch(draft,/visible|newest|context edit|password|example|src\/next|test\/local|test\/setup/);
  await check('!drafts.length');
  await click('创建独立咨询草稿');
  await wait('drafts.length===1 && !el("dialog[open]")');
  assert.equal(await run('drafts[0].text'),draft);
  await check('drafts[0].id==="gemini" && drafts[0].origin.candidateId==="run"');
  await step('theme("dark");render("en")');
  await click('Request a second review');
  await step('change("Select reviewer","gemini:test-reviewer")');
  await toggle(chosen);
  await wait('field("Edit src/projects.ts")?.value.includes("const newest")');
  await check('has("Key context") && has("Changes only") && !/[\\u4e00-\\u9fff]/u.test(el("dialog").innerText)');
  await focusModes();
  await shot('context-980-dark');
  await click('Changes only');
  await click('Key context');
  await check('!reads.includes("test/fourth.ts")');
  await click('Preview materials');
  await check('el("dialog pre").textContent.includes("const newest") && drafts.length===1');
  await shot('preview-980-dark');
  await check('commands.every(c=>c==="list"||c==="pinReview")');
  assert.deepEqual(errors,[]);
  console.log('PASS offline review, both modes, one read, opt-in, manual selection, edits, exact draft, privacy, limits, zh/en, 980x640');
  w.destroy();
  app.quit();
}).catch(error=>{console.error(error);app.exit(1);});
