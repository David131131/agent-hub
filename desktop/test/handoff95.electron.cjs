// npm --prefix desktop run build:renderer
// desktop/node_modules/.bin/electron desktop/test/handoff95.electron.cjs [screenshot directory]
// Reuse the offline work-session fixture, including its delayed responses and dispatch log.
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'handoff95-'));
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
    // The group dictionary is merged by the app entry on the integration branch.
    stdin: {resolveDir:__dirname, contents:[
      "import { setLanguage } from '../src/i18n/index';",
      "import { english } from '../src/i18n/strings';",
      "import { handoff95 } from '../src/i18n/handoff95';",
      "import './workSessionsUI.fixture.jsx';",
      "Object.assign(english,handoff95); window.language=setLanguage;",
    ].join('\n')},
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
  await wait('window.btn && btn("工作会话")');
  await click('工作会话');
  await wait('btn("继续修改")');
  await step('patch(()=>{last().ended=last().started+32000;last().recheck={at:last().ended+67000,head:last().head,checks:last().checks}})');
  await wait('btn("忽略提醒") && has("这个版本已复验")');
  await click('忽略提醒');
  await step('change("工作草稿",last().prompt)');
  await wait('has("最近已提交过相同要求") && !btn("继续修改").disabled');
  await shot('repeat-980-light');
  await click('忽略提醒');
  await check('!btn("忽略提醒") && !btn("继续修改").disabled && field("工作草稿").value===last().prompt && !all("run").length');
  await step('change("工作草稿","")');
  await step('patch(()=>last().files.push(".env","src/auth.ts","key.pem"))');
  const open = async ()=>{
    await click('请其他成员复核');
    await step('const select=field("选择复核成员");select.selectedIndex=1;select.dispatchEvent(new Event("change",{bubbles:true}))');
  };
  await open();
  await check('btn("预览复核材料").disabled && !el("dialog input:checked") && !all("patch").length && !all("pinReview").length');
  await check('!field(".env") && !field("src/auth.ts") && !field("key.pem")');
  await step('flags.delay="pinReview";field("test/projectFilter.test.ts").click()');
  await wait('delayed.length===1');
  await click('取消');
  await step('delayed.shift()()');
  await check('!el("dialog[open]") && !all("patch").length && !all("consultDraft").length');
  await open();
  await step('field("本轮需求").click()');
  await step('field("成员回复摘要").click()');
  await step('change("编辑本轮需求","只看活跃项目");change("编辑成员回复摘要","password=example")');
  await check('btn("预览复核材料").disabled && has("凭证")');
  await step('field("成员回复摘要").click()');
  await step('field("检查结果").click()');
  await check('!all("patch").length && all("pinReview").length===1');
  await step('field("src/ProjectList.tsx").click()');
  await wait('field("编辑src/ProjectList.tsx")?.value.includes("privateNote")');
  await check('all("patch").length===1 && all("patch")[0].name==="src/ProjectList.tsx"');
  await step('change("编辑src/ProjectList.tsx","+ const active = true;");change("关注问题","请核对空列表的表现。")');
  w.setContentSize(1440,900);
  await shot('select-1440-light');
  await click('预览复核材料');
  const preview = await run('el("dialog pre").textContent');
  for (const included of ['只看活跃项目','检查结果','src/ProjectList.tsx','+ const active = true;','请核对空列表的表现。'])
    assert.ok(preview.includes(included));
  for (const omitted of ['password','privateNote','成员回复摘要','test/projectFilter','断言','项目筛选回归','给项目列表加'])
    assert.ok(!preview.includes(omitted));
  await check('has("'+preview.length+' / 8000 字") && !all("consultDraft").length');
  await click('返回编辑');
  await step('field("检查结果").click()');
  await click('预览复核材料');
  const final = await run('el("dialog pre").textContent');
  assert.ok(!final.includes('检查') && !final.includes('privateNote'));
  w.setContentSize(980,640);
  await step('theme("dark")');
  await shot('preview-980-dark');
  await step('btn("创建独立咨询草稿").click();btn("创建独立咨询草稿")?.click()');
  await wait('all("consultDraft").length===1 && !el("dialog[open]")');
  assert.equal((await run('all("consultDraft")[0]')).text,final);
  await open();
  await step('field("本轮需求").click()');
  await click('预览复核材料');
  await step('flags.delay="pinReview";btn("创建独立咨询草稿").click()');
  await wait('delayed.length===1');
  await step('patch(()=>last().recheck.at++)');
  await wait('btn("创建独立咨询草稿").disabled && has("成员或材料有变化")');
  await step('delayed.shift()()');
  await wait('!btn("返回编辑").disabled && btn("创建独立咨询草稿").disabled');
  await check('all("consultDraft").length===1 && !all("run").length && !all("steer").length && !all("send").length');
  await click('返回编辑');
  await click('取消');
  await open();
  await step('field("本轮需求").click()');
  await click('预览复核材料');
  await step('flags.delay="pinReview";btn("创建独立咨询草稿").click()');
  await wait('delayed.length===1');
  await step('patch(s=>s.members[0].fingerprint="changed")');
  await wait('!el("dialog[open]") || has("成员或材料有变化")');
  await step('delayed.shift()()');
  await check('all("consultDraft").length===1 && !all("run").length && !all("steer").length && !all("send").length');
  await wait('!el("dialog[open]") || !btn("返回编辑").disabled');
  if (await run('!!el("dialog[open]")')) {
    await click('返回编辑');
    await click('取消');
  }
  await step('language("en");theme("light");patch(s=>s.members[0].fingerprint="codex-original");render()');
  await click('Request a second review');
  await check('field("Request for this round") && field("Member reply summary") && field("Check results")');
  await step('const s=field("Select reviewer");s.selectedIndex=1;s.dispatchEvent(new Event("change",{bubbles:true}))');
  await step('field("Check results").click()');
  await check('field("Edit Check results").value.includes("(reference only) Passed 1")');
  await shot('select-980-en');
  await click('Preview materials');
  await check('has("Create consultation draft") && !/[\\u4e00-\\u9fff]/u.test(el("dialog").innerText)');
  await check('all("consultDraft").length===1 && !all("run").length && !all("send").length');
  assert.deepEqual(errors,[]);
  console.log('PASS review opt-in, privacy, editable checked rows, exact preview, duplicate click, cancelled read, stale recheck/member, dismissible reminders, English, no send');
  w.destroy();
  app.quit();
}).catch(error=>{console.error(error);app.exit(1);});
