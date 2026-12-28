// Isolated installation, real renderer + IPC + Git, with an offline replacement CLI.
import { app, dialog, ipcMain } from 'electron';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { isolatedDesktop } from './isolatedDesktop.mjs';

const { data, projectsDir, agents } = isolatedDesktop({review:false});
const config = join(data,'config.json');
const dir = join(dirname(data),'Ledger');
const base = join(projectsDir,'Original');
const shots = process.argv[2];
mkdirSync(base,{recursive:true});
mkdirSync(dir);
writeFileSync(config,JSON.stringify({...JSON.parse(readFileSync(config,'utf8')),
  lead:'claude',reviewer:'codex',enabledAgents:['claude','codex']}));
writeFileSync(join(data,'desktop-connections.json'),JSON.stringify({version:1,disabled:['claude']}));
writeFileSync(join(dir,'package.json'),JSON.stringify({scripts:{test:'node check.cjs'}}));
writeFileSync(join(dir,'check.cjs'),`console.log('PRIVATE_TEST_OUTPUT');
const fs=require('node:fs');
const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(join(data,'finish-check'))}))clearInterval(timer)},100);
setTimeout(()=>process.exit(9),25000).unref();`);
const git=(...args)=>execFileSync('git',args,{cwd:dir});
git('init','-b','main');
git('add','-A');
git('commit','-m','initial');
writeFileSync(agents.codex.bin,`#!/bin/sh
case "$1" in
 --version) echo 'codex-cli 0.179.0'; exit 0 ;;
 login) echo 'Logged in with fixture'; exit 0 ;;
 exec) ;;
 *) exit 1 ;;
esac
echo call >> "$AGENT_HUB_HOME/count"
echo '{"type":"thread.started","thread_id":"0197ea63-4dc7-7b61-9480-f1370d996a80"}'
for i in $(seq 1 250); do
  [ -e "$AGENT_HUB_HOME/reply" ] && break
  sleep 0.1
done
echo '# 本月收支汇总' > report.md
while [ "$1" != "-o" ] && [ "$#" -gt 0 ]; do shift; done
echo '已添加收支汇总说明。' > "$2"
echo '{"type":"turn.completed","usage":{"input_tokens":18,"output_tokens":8}}'
`,{mode:0o755});
// On macOS import confirms even a typed path. Limit the fake file picker to
// this disposable project, never open an OS dialog during the offline run.
dialog.showOpenDialog = async (_win,options)=>{
  assert.equal(options.defaultPath,dir);
  assert.deepEqual(options.properties,['openDirectory','dontAddToRecent']);
  assert.equal(options.buttonLabel,'导入');
  return {canceled:false,filePaths:[dir]};
};
dialog.showMessageBox = async (...args)=>{
  const {buttons,message}=args.at(-1);
  if (buttons[1]==='导入' || buttons[1]==='确认执行' || buttons[1]==='允许这一次') return {response:1};
  throw Error('Unexpected dialog '+message);
};
const handle = ipcMain.handle.bind(ipcMain);
let hold=false,release;
ipcMain.handle=(name,fn)=>handle(name,async(...args)=>{
  const output=await fn(...args);
  if(name==='hub:getUsage' && hold && args[1]===dir && args[2]==='week'){
    hold=false;
    await new Promise(resolve=>{release=resolve;});
  }
  return output;
});
const timeout=setTimeout(()=>app.exit(1),75000);
app.once('browser-window-created',(_,win)=>{
  const js=code=>win.webContents.executeJavaScript(code);
  const until=async condition=>{
    for(let i=0;i<450;i++){
      if(await js(condition))return;
      await wait(30);
    }
    throw Error('Timed out '+condition);
  };
  const click=async selector=>{await until('!!('+selector+')');await js('('+selector+').click()');};
  const button=text=>click('[...document.querySelectorAll("button")].find(b=>b.offsetWidth && !b.disabled && b.innerText.trim()==='+JSON.stringify(text)+')');
  const shot=async(name,theme)=>{
    if(!shots)return;
    if(await js('document.documentElement.dataset.theme')!==theme){
      await click("document.querySelector('button[title^=切换到][title$=模式]')");
      await until('document.documentElement.dataset.theme==='+JSON.stringify(theme));
    }
    await wait(280);
    mkdirSync(shots,{recursive:true});
    writeFileSync(join(shots,name+'.png'),(await win.webContents.capturePage()).resize({width:win.getSize()[0]}).toPNG());
  };
  const input=(selector,value)=>js(`(()=>{
    const el=document.querySelector(${JSON.stringify(selector)});
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el,${JSON.stringify(value)});
    el.dispatchEvent(new Event('input',{bubbles:true}));
  })()`);
  win.webContents.once('did-finish-load',async()=>{
    try{
      win.setSize(980,640);
      win.showInactive();
      await until("!!document.querySelector('button[aria-label=新建会话]')");
      await click("document.querySelector('button[title=新建或导入项目]')");
      await input('form input[placeholder^=留空则自动]',dir);
      await until("document.querySelector('form input[placeholder^=例如]').value==='Ledger'");
      await input('form input[placeholder^=例如]','Personal Ledger');
      await input('form input[placeholder^=留空则自动]',dir+'/other');
      assert.equal(await js("document.querySelector('form input[placeholder^=例如]').value"),'Personal Ledger');
      await input('form input[placeholder^=例如]','Ledger');
      await input('form input[placeholder^=留空则自动]',dir);
      await until("document.querySelector('select[aria-label=导入时的备用负责人]')?.value==='codex'");
      await shot('import-light','light');
      await button('导入并确认备用负责人');
      await until("document.querySelector('button[title^=项目团队]')?.title.includes('Codex')");
      await js('window.flowDir='+JSON.stringify(dir));
      assert.equal(await js("agentHub.getConfig(flowDir).then(c=>c.team?.lead)"),'codex');
      assert.equal(await js("agentHub.getConfig().then(c=>c.effective.lead)"),'claude');
      assert.equal(await js('agentHub.getConfig('+JSON.stringify(base)+').then(c=>c.team?.lead)'),undefined);
      console.log('PASS disabled default, explicit import, other project and global settings unchanged');
      await click("document.querySelector('button[aria-label=新建会话]')");
      await click("[...document.querySelectorAll('button')].find(b=>!b.disabled&&b.ariaLabel?.includes('Codex')&&b.ariaLabel.endsWith('修改副本'))");
      await until("!!document.querySelector('textarea[aria-label=工作草稿]')");
      const first='为记账项目添加月度报表。';
      await input('textarea[aria-label=工作草稿]',first+'只修改 desktop/src/shared/VeryLongFileNameForReport.ts 并生成报告。');
      await button('开始工作');
      await until("document.querySelector('button[title^=用量中心]')?.title.includes('今日 1 次')");
      await until("document.querySelector('button[aria-label=检查]')?.innerText.includes('看进度')");
      await click("document.querySelector('button[aria-label=检查]')");
      await until("document.querySelector('[data-progress-dock]')?.innerText.includes('工具与活动')");
      await shot('progress-light','light');
      await click("document.querySelector('button[aria-label=关闭检查栏]')");
      assert.equal(await js("agentHub.workSessions(flowDir,{type:'list'}).then(s=>s.sessions[0].title)"),first);
      const openUsage=async()=>{
        await click("document.querySelector('button[aria-label=设置]')");
        await button('用量');
      };
      await openUsage();
      await button('调用明细');
      await until("document.querySelector('dialog input[aria-label=筛选用量明细] ~ details > summary')?.innerText.includes('调用中')");
      await input('input[aria-label=筛选用量明细]','codex');
      await shot('usage-light','light');
      hold=true;
      await button('近 7 天');
      for(let i=0; !release && i<100;i++)await wait(20);
      assert.ok(release);
      await button('今天');
      writeFileSync(join(data,'reply'),'ok');
      await until("document.querySelector('dialog input[aria-label=筛选用量明细] ~ details > summary')?.innerText.includes('26 Token')");
      release();
      await wait(400);
      assert.ok(await js("document.querySelector('dialog input[aria-label=筛选用量明细] ~ details > summary')?.innerText.includes('26 Token')"));
      assert.equal(await js("document.querySelector('input[aria-label=筛选用量明细]').value"),'codex');
      await click("document.querySelector('button[aria-label=关闭用量中心]')");
      await openUsage();
      await until("!!document.querySelector('input[aria-label=筛选用量明细]')");
      await click("document.querySelector('button[aria-label=关闭用量中心]')");
      console.log('PASS live reservation and token update, title, slow old report ignored, filters and current tab preserved');
      await until("[...document.querySelectorAll('[data-live-check]')].some(el=>el.innerText.includes('第 2/2 项') && el.innerText.includes('上次输出'))");
      assert.ok(!await js("document.body.innerText.includes('PRIVATE_TEST_OUTPUT')"));
      await until("document.body.innerText.includes('候选涉及 1 个文件')");
      await until("[...document.querySelectorAll('[data-live-check]')].some(el=>/已运行 [1-9]/.test(el.innerText))");
      await shot('checks-dark','dark');
      // Keep the live drawer open through completion. It should follow this round only.
      await click("document.querySelector('button[aria-label=检查]')");
      await until("!!document.querySelector('[data-progress-dock]')");
      writeFileSync(join(data,'finish-check'),'done');
      await until("agentHub.workSessions(flowDir,{type:'list'}).then(s=>s.sessions[0].rounds[0]?.verification==='passed')");
      await until("document.querySelector('[data-inspector]')?.innerText.includes('report.md') && !document.querySelector('[data-progress-dock]')");
      await click("document.querySelector('button[aria-label=关闭检查栏]')");
      console.log('PASS live progress followed the completed round to its own results');
      await until("!document.querySelector('[data-live-check]')");
      const dockCount="document.querySelectorAll('[data-session-dock]').length";
      assert.equal(await js(dockCount),1);
      await until("document.querySelector('[data-inline-candidate] article')?.innerText.includes('本月收支汇总')");
      await input('textarea[aria-label=工作草稿]', '保留原来的补充');
      assert.ok(await js("document.querySelector('[data-result-reply]')?.parentElement.innerText.match(/已添加收支汇总说明[\\s\\S]*2 项检查通过/)"));
      await shot('result-light','light');
      const panel="document.querySelector('[data-inspector]')";
      const inside=name=>click("[...document.querySelectorAll('[data-inspector] button')].find(el=>el.innerText.trim()==="+JSON.stringify(name)+")");
      await button('审阅改动');
      await until(panel+"?.innerText.includes('report.md')");
      assert.ok(await js(panel+".matches('dialog[open]')"));
      await click("document.querySelector('[data-inspector] [title=\"report.md\"]')?.closest('button')");
      await until(panel+"?.innerText.includes('本月收支汇总')");
      await shot('changes-light','light');
      await inside('检查');
      await until("!!document.querySelector('[data-inspection-actions] summary')");
      await until(panel+"?.innerText.includes('npm run test')");
      win.setSize(1440,880);
      await until(panel+"?.matches('aside')");
      await inside('预览');
      await until(panel+"?.querySelector('article')?.innerText.includes('本月收支汇总')");
      await shot('preview-light','light');
      await shot('preview-dark','dark');
      await inside('带回工作草稿');
      await until("!document.querySelector('[data-inspector]')");
      const draft=await js("document.querySelector('textarea[aria-label=工作草稿]').value");
      assert.ok(draft.startsWith('保留原来的补充') && draft.includes('report.md') && draft.includes('待采纳版本'));
      assert.equal(await js(dockCount),1);
      await button('预览效果');
      await until(panel+"?.querySelector('article')?.innerText.includes('本月收支汇总')");
      await click("document.querySelector('[data-session-dock] button[aria-label^=切换到主线]')");
      await until("!document.querySelector('[data-inspector]')");
      await click("document.querySelector('[data-session-dock] button[aria-label^=切换到工作]')");
      await until("document.querySelector('textarea[aria-label=工作草稿]')?.value==="+JSON.stringify(draft));
      console.log('PASS single session list, pending diff, checks, preview, exact draft, switch, no second dispatch');
      assert.equal(readFileSync(join(data,'count'),'utf8').trim(),'call');
      assert.ok(!existsSync(join(dir,'report.md')));
      console.log('PASS real check output timing, no raw live text, single model dispatch, no auto-accept');
      clearTimeout(timeout);
      app.exit(0);
    } catch(e) {
      console.error(e,await js(`({
        visibility:document.visibilityState,
        usage:document.querySelector('button[title^=用量中心]')?.title,
        text:document.body.innerText.slice(-800)
      })`).catch(()=>null),{requested:existsSync(join(data,'count'))});
      app.exit(1);
    }
  });
});
await import('../dist-electron/main.mjs');
