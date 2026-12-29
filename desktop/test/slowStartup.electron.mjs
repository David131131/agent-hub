// Production main + preload + renderer. Slow down only the fixture projects' Git.
import { app, dialog, ipcMain } from 'electron';
import assert from 'node:assert/strict';
import child from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, basename } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { isolatedDesktop } from './isolatedDesktop.mjs';

const start = performance.now();
const slowMember=process.argv.includes('--slow-member');
const ime=slowMember&&process.argv.includes('--ime');
const movedFocus=slowMember&&process.argv.includes('--move-focus');
let opened=false;
const {projectsDir, data, agents} = isolatedDesktop({ profile: process.env.AGENT_HUB_BRIDGE_PROFILE });
const config = join(data, 'config.json');
writeFileSync(config, JSON.stringify({...JSON.parse(readFileSync(config,'utf8')),lead:'codex', enabledAgents:['codex']}));
writeFileSync(agents.codex.bin, '#!/bin/sh\n'+(slowMember?'sleep 1\n':'')+'case "$1" in\n --version) echo "codex-cli 0.179.0";;\n login) echo "Logged in with fixture";;\n *) exit 1;; esac\n', {mode:0o755});
const folders = ['A-Slow','B-Fast','C-Other',...(movedFocus?['D','E','F','G']:[])].map(x=>join(projectsDir,x));
for(const dir of folders){
  mkdirSync(dir,{recursive:true});
  child.execFileSync('git',['init','-q'],{cwd:dir});
  writeFileSync(join(dir,'note.txt'),'fixture');
}
const navigate = process.argv.includes('--navigate');
let release, pending;
if (navigate || ime) {
  const handle = ipcMain.handle.bind(ipcMain);
  ipcMain.handle = (channel, handler) => channel !== 'hub:openProject' ? handle(channel, handler) :
    handle(channel, async (event, ...args) => {
      const result = await handler(event, ...args);
      if (args[0] === folders[0]) opened=true;
      if (navigate && args[0] === folders[1]) {
        pending = true;
        await new Promise(resolve => { release = resolve; });
      }
      return result;
    });
}
const spawn=child.spawn;
const calls=[];
let confirmed=false;
child.spawn=(cmd,args,options)=>{
  if(basename(cmd)==='git' && folders.includes(options?.cwd)){
    calls.push([basename(options.cwd),args[0]]);
    if(!confirmed && options.cwd!==folders[1]) return spawn('/bin/sh',['-c','sleep 3; exec "$@"','slow-git',cmd,...args],options);
  }
  return spawn(cmd,args,options);
};
syncBuiltinESMExports();
const timer = setTimeout(()=>app.exit(2),22000);
function finish() {
  clearTimeout(timer);
  // Exercise the real shutdown path. A forced exit can orphan the installer
  // while the harness is removing the disposable profile.
  const runtime = join(app.getPath('userData'), 'runtime');
  const closing = setTimeout(() => app.exit(2), 120000);
  app.once('will-quit', () => {
    clearTimeout(closing);
    if (existsSync(runtime) && readdirSync(runtime).some(name => name.startsWith('.install-'))) {
      console.error('Runtime extraction was still staged during quit');
      process.exit(1);
    }
  });
  app.quit();
}
app.once('browser-window-created',(_,win)=>{
  win.hide();
  if (slowMember) {
    // Simulate focus inside this hidden test window only.
    win.webContents.debugger.attach('1.3');
    void win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true});
  }
  const js = x=>win.webContents.executeJavaScript(x);
  const until=async expression=>{
    for(let i=0;i<450;i++){if(await js('Boolean('+expression+')'))return Math.round(performance.now()-start); await wait(30);}
    throw Error(expression);
  };
  win.webContents.once('did-finish-load',async()=>{
    try {
      const sidebar=await until('document.body.innerText.includes("B-Fast")');
      const input=await until('document.querySelector("textarea:not([disabled])")');
      if (slowMember) {
        await until('!!document.querySelector("textarea[aria-label=负责人草稿]")');
        const type = (text,compose=false)=>js(`(()=>{
          const el=document.querySelector('textarea[aria-label=负责人草稿]');
          if (!el) return false;
          el.focus();
          if (${compose}) el.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
          if (${ime&&!compose}) el.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,data:'工作'}));
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,${JSON.stringify(text)});
          el.dispatchEvent(new Event('input',{bubbles:true}));
          el.setSelectionRange(2,4,'backward');
          return document.activeElement===el;
        })()`);
        assert(await type(ime?'接着上次的gong':'接着上次的工作',ime));
        if (movedFocus) assert(await js(`(() => {
          const field=document.querySelector("input[aria-label=搜索项目]");
          field.focus();
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,'Slow');
          field.dispatchEvent(new Event('input',{bubbles:true}));
          return document.activeElement === field;
        })()`));
        if (ime) {
          for(let i=0;i<220&&!opened;i++)await wait(35);
          assert(opened);
          await wait(200);
          assert(await js(`document.activeElement.ariaLabel==='负责人草稿'`),'preserve an ongoing composition');
          assert(await type('接着上次的工作'));
        }
      }
      const ready=await until('localStorage.getItem("agent-hub-last-project")==='+JSON.stringify(folders[0]));
      if(slowMember) {
        await until('!document.querySelector("textarea[aria-label=负责人草稿]") && [...document.querySelectorAll("textarea")].some(t=>t.value==="接着上次的工作")');
        if (movedFocus) assert.deepEqual(await js('[document.activeElement.ariaLabel,document.activeElement.value]'),['搜索项目','Slow']);
        else assert.deepEqual(await js('[document.activeElement.ariaLabel,document.activeElement.selectionStart,document.activeElement.selectionEnd,document.activeElement.selectionDirection]'),['消息',2,4,'backward']);
        console.log('PASS early draft and intended focus preserved when the member is ready', {ime,movedFocus});
      }
      console.log('Startup ms from entry' ,{sidebar,input,ready,calls});
      assert.ok(!calls.some(c=>c[0]==='C-Other'),'never scan unrelated Git roots');
      assert.ok(input<3000,'can type before the first Git check finishes');
      if(process.argv.includes('--folder')){
        await until('document.body.innerText.includes("A-Slow 的 Git 状态检查超时")');
        let count=0;
        dialog.showOpenDialog=async(_win,opts)=>{
          assert.equal(opts.defaultPath,folders[0]);
          assert.deepEqual(opts.properties,['openDirectory','dontAddToRecent']);
          count++;
          if(count===1) return {canceled:true,filePaths:[]};
          if(count===2) return {canceled:false,filePaths:[folders[1]]};
          confirmed=true;
          return {canceled:false,filePaths:[folders[0]]};
        };
        const button='[...document.querySelectorAll("button")].find(b=>b.innerText==="重新选择文件夹"&&!b.disabled)';
        await until(button);
        await js(button+'.click()');
        await until(button);
        assert.equal(count,1);
        assert.equal(calls.length,1);
        await js(button+'.click()');
        await until('document.body.innerText.includes("请重新核对原项目文件夹")');
        assert.equal(calls.length,1);
        assert.equal(await js('localStorage.getItem("agent-hub-last-project")'),folders[0]);
        await js(button+'.click()');
        await until('!document.body.innerText.includes("重新选择文件夹") && !!document.querySelector("textarea[aria-label=消息]")');
        await until('!!document.querySelector(\'button[aria-label="检查"]\')');
        assert.equal(count,3);
        console.log('PASS confirmed the same folder after cancellation and a mismatch');
      }
      if(process.argv.includes('--retry')){
        await until('document.body.innerText.includes("A-Slow 的 Git 状态检查超时")');
        await js('[...document.querySelectorAll("button")].find(b=>b.innerText==="重新检查").click()');
        await until('!document.body.innerText.includes("Git 状态检查超时")');
        await wait(3600);
        assert.ok(!await js('document.body.innerText.includes("Git 状态检查超时")'));
        assert.ok(await js('!!document.querySelector("textarea[aria-label=消息]")'));
        assert.equal(calls.filter(c=>c[0]==='A-Slow'&&c[1]==='--no-optional-locks').length,2);
        console.log('PASS slow Git recheck gets a larger budget and preserves chat');
      }
      if(process.argv.includes('--timeout')){
        await until('document.body.innerText.includes("A-Slow 的 Git 状态检查超时")');
        await js('[...document.querySelectorAll("button")].find(b=>b.innerText==="稍后检查").click()');
        await until('!document.body.innerText.includes("Git 状态检查超时")');
        assert.ok(await js('!!document.querySelector("textarea[aria-label=消息]")'));
        console.log('PASS timeout can be deferred without losing access to the chat');
      }
      if (movedFocus) {
        assert(!await js('document.body.innerText.includes("B-Fast")'));
        await js('document.activeElement.dispatchEvent(new KeyboardEvent("keydown", {key:"Escape",bubbles:true}))');
        await until('document.body.innerText.includes("B-Fast")');
      }
      await js('[...document.querySelectorAll("button")].find(b=>b.innerText.includes("B-Fast")).click()');
      if (navigate) {
        for (let i = 0; i < 300 && !pending; i++) await wait(35);
        assert(pending);
        await js('document.querySelector("button[title=项目管理]").click()');
        await until('document.querySelector("[data-project-list]")');
        release();
        await wait(600);
        assert.equal(await js('localStorage.getItem("agent-hub-last-project")'), folders[0]);
        assert(await js('!!document.querySelector("[data-project-list]")'));
        console.log('PASS late open did not replace an explicit navigation');
        finish();
        return;
      }
      await until('localStorage.getItem("agent-hub-last-project")==='+JSON.stringify(folders[1]));
      await wait(3200);
      await until("!!document.querySelector('button[aria-label=检查]')");
      await js("document.querySelector('button[aria-label=检查]').click()");
      await until("!!document.querySelector('[data-inspector]')");
      await js("[...document.querySelectorAll('[data-inspector] button')].find(b=>b.innerText.trim()==='改动').click()");
      await until("document.querySelector('[data-inspector]')?.innerText.includes('note.txt')");
      assert.ok(!await js('document.body.innerText.includes("A-Slow 的 Git 状态检查超时")'));
      assert.equal(await js('localStorage.getItem("agent-hub-last-project")'),folders[1]);
      assert.equal(calls.filter(c=>c[0]==='A-Slow').length,(process.argv.includes('--retry')||confirmed)?2:1);
      assert.equal(calls.filter(c=>c[0]==='B-Fast').length,1);
      console.log('PASS selected project only, no duplicate probes or stale switch');
      finish();
    }catch(e){console.error(e,calls,await js('document.body.innerText.slice(0,350)').catch(()=>'')); app.exit(1);}
  });
});
await import('../dist-electron/main.mjs');
