// macOS. Run after desktop:build. Isolated production main + preload + renderer.
// Only the native folder picker, window visibility and member CLI are simulated.
// The user profile, Git repository, editor, IPC and page views are real.
import assert from 'node:assert/strict';
import { app, dialog } from 'electron';
import { mkdirSync, readdirSync, existsSync, writeFileSync, readFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import childProcess, { execFileSync } from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { isolatedDesktop } from './isolatedDesktop.mjs';

const start = performance.now();
const shots = process.argv[2] && !process.argv[2].startsWith('--') ? resolve(process.argv[2]) : null;
if (shots) mkdirSync(shots,{recursive:true});
const zh = process.argv.includes('--zh');
const noAccount = process.argv.includes('--no-account');
const withoutGit = process.argv.includes('--without-git');
const viaProjects = process.argv.includes('--from-project-dialog');
const differentLead = viaProjects || process.argv.includes('--different-lead');
const connectFirst = viaProjects || process.argv.includes('--connect-first');
// Optional, test-only. CI has already verified the extracted app's signature.
// Load its unmodified entry points and runtime archive in our hidden test shell.
const resources = process.argv.find(arg=>arg.startsWith('--resources='))?.slice('--resources='.length);
if (resources) assert(withoutGit && noAccount && process.platform==='darwin');
assert(!withoutGit || noAccount);
assert(!(connectFirst && noAccount));
const {agents,data} = isolatedDesktop({profile:process.env.AGENT_HUB_BRIDGE_PROFILE,review:false,language:zh?'zh-CN':null});
const temp = dirname(data);
let unexpectedGit=0;
if(withoutGit) {
  // Simulate an empty machine without invoking the macOS developer tools stub.
  // Use only the two system folders and the packaged Node cache.
  process.env.PATH='/usr/bin:/bin';
  if (resources) {
    const pkg=JSON.parse(readFileSync(join(resources,'app/package.json'),'utf8'));
    assert.equal(pkg.version,JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8')).version);
    Object.defineProperty(process,'resourcesPath',{value:resources});
    Object.defineProperty(app,'isPackaged',{value:true});
    app.getVersion=()=>pkg.version;
    // Hide the host's Node installation from the first version probe. The
    // real private runtime must then pass its own version checks.
    const bin=join(temp,'empty-machine');
    mkdirSync(bin);
    writeFileSync(join(bin,'node'),'#!/bin/sh\nexit 1\n',{mode:0o700});
    process.env.PATH=bin+':'+process.env.PATH;
  }
  const exec=childProcess.execFile;
  const program=file=>{
    if(file==='/usr/bin/xcode-select')return '/usr/bin/false';
    if(file==='git'||file==='/usr/bin/git'){unexpectedGit++;return '/usr/bin/false';}
    return file;
  };
  const execAsync=promisify(exec);
  childProcess.execFile=(file,...args)=>exec(program(file),...args);
  // Preserve the real {stdout, stderr} contract for Node, npm and tar.
  childProcess.execFile[promisify.custom]=(file,...args)=>execAsync(program(file),...args);
  const spawn=childProcess.spawn;
  childProcess.spawn=(file,...args)=>spawn(program(file),...args);
  syncBuiltinESMExports();
}
const parent = join(temp,'公测 samples');
const nested = join(temp,'other');
mkdirSync(parent);
mkdirSync(nested);
mkdirSync(join(nested,'.git'));
mkdirSync(join(parent,'Agent-Hub-Starter'));
writeFileSync(join(parent,'Agent-Hub-Starter','keep'),'keep');
const config=join(data,'config.json');
writeFileSync(config,JSON.stringify({...JSON.parse(readFileSync(config,'utf8')),lead:differentLead?'gemini':'codex'}));
const log = join(temp,'calls');
const calls = () => existsSync(log) ? readFileSync(log,'utf8').trim().split('\n') : [];
const gate = join(temp,'allow');
if (!noAccount) writeFileSync(agents.codex.bin,`#!/bin/sh
case "$1" in
  --version)
    n=0
    while [ ! -e "$HOME/allow" ] && [ "$n" -lt 80 ]; do sleep .05; n=$((n+1)); done
    echo 'codex-cli 0.179.0';;
  login) echo 'Logged in with fixture';;
  exec)
    case " $* " in
      *" --output-schema "*) kind=plan; reply='{"reply":"garden plan received","plan":{"goal":"theme","summary":"switch colors","tasks":[{"id":"theme","agent":"codex","type":"frontend","title":"theme","instructions":"use styles.css","dependsOn":[]}]}}';;
      *) kind=ping; reply='OK';;
    esac
    echo "$kind" >> "$HOME/calls"
    while [ "$#" -gt 1 ]; do
      if [ "$1" = "-o" ]; then printf '%s\\n' "$reply" > "$2"; exit 0; fi
      shift
    done
    exit 1;;
  *) exit 1;;
esac
`,{mode:0o700});

process.argv.push('--background');
app.dock?.hide();
app.focus=()=>{};
app.on('web-contents-created',(_,wc)=>wc.setBackgroundThrottling(false));
let pickCount=0;
dialog.showOpenDialog=async(_win,opts)=>{
  assert.ok(opts.properties.includes('openDirectory'));
  assert.ok(!opts.properties.includes('multiSelections'));
  pickCount++;
  if(pickCount===1)return {canceled:true,filePaths:[]};
  return {canceled:false,filePaths:[pickCount===2 ? nested : parent]};
};
dialog.showMessageBox=async (...args)=>({response:args.at(-1)?.cancelId??0});
dialog.showMessageBoxSync=(...args)=>args.at(-1)?.cancelId??0;
dialog.showErrorBox=(_title,text)=>{console.error(text);app.exit(1);};
const timeout=setTimeout(()=>{console.error('First run timed out');app.exit(1);},75000);
const elapsed=()=>Math.round(performance.now()-start);
const name=(zh?'zh':'en')+(withoutGit?'-offline':viaProjects?'-modal':differentLead?'-lead':connectFirst?'-verified':'');
const stage = (s) => console.log('PASS', s, elapsed()+'ms', calls());
app.once('browser-window-created',(_,win)=>{
  assert(!win.isVisible());
  const visible=win.isVisible.bind(win);
  const focused=win.isFocused.bind(win);
  win.setFocusable(false);
  win.setIgnoreMouseEvents(true);
  win.setOpacity(0);
  win.show=win.showInactive=win.focus=()=>{};
  // Exercise the checks that would run for a visible main window.
  win.isVisible=win.isFocused=()=>true;
  win.setContentSize(980,640);
  const wc=win.webContents;
  const errors=[];
  wc.on('console-message',e=>{if(e.level==='error')errors.push(e.message.slice(0,150));});
  const js=expr=>wc.executeJavaScript(expr);
  const until=async(expr)=>{
    for(let n=0;n<230;n++) {
      if(await js('Boolean('+expr+')'))return;
      await delay(60);
    }
    throw Error('Timed out '+expr);
  };
  const q=selector=>'document.querySelector('+JSON.stringify(selector)+')';
  const click=async expr=>{
    await until('('+expr+') && !('+expr+').disabled');
    await js('('+expr+').click()');
  };
  const button=(text,scope='')=>'[...document.querySelectorAll('+JSON.stringify(scope+' button')+')].find(b=>b.innerText.trim()==='+JSON.stringify(text)+')';
  const shot=async step=>{
    assert(!visible() && !focused());
    if(!shots)return;
    await delay(180);
    const image=await wc.capturePage();
    assert(!image.isEmpty());
    writeFileSync(join(shots,name+'-'+step+'.png'),image.toPNG());
  };
  const reload=async()=>{
    const loaded=new Promise(resolve=>wc.once('did-finish-load',resolve));
    wc.reload();
    await loaded;
  };
  const child=async interactive=>{
    for(let n=0;n<150;n++){
      const view=win.contentView.children.find(c=>!c.webContents?.isDestroyed() &&
        c.webContents?.getLastWebPreferences()?.javascript===interactive && c.webContents?.getURL()?.startsWith('hub-preview:'));
      if(view) return view.webContents;
      await delay(60);
    }
    throw Error('No preview view');
  };
  const guide='[data-onboarding-guide]';
  const sample=q('[data-start-sample]');
  const task=q('[data-first-task]');
  const flag="localStorage.getItem('agent-hub-setup')";
  const testCodex=async()=>{
    await until(q(guide));
    await click(q('[data-onboarding-agent="codex"]'));
    await click(button(zh?'测试连接':'Test',guide+' #connection-codex'));
    const confirm=button(zh?'开始测试':'Start test');
    await until(confirm);
    assert.deepEqual(calls(),[]);
    await click(confirm);
    await until(q('[data-onboarding-step=ready]'));
    assert.deepEqual(calls(),['ping']);
    await shot('7-verified');
  };
  wc.once('did-finish-load',async()=>{
    try {
      await until(q(guide));
      assert.equal(await js(flag),'pending');
      assert(await js('Object.isFrozen(agentHub) && typeof agentHub.createStarter==="function" && typeof window.require==="undefined"'));
      if(!noAccount){
        assert(await js(q(guide)+'.innerText.includes('+JSON.stringify(zh?'正在检测':'Checking installed')+')'));
        stage('guide before member detection');
      }
      await shot('1-welcome');
      writeFileSync(gate,'yes');
      await until(q(guide+' [data-setup-check]'));
      const environment=await js('agentHub.setupCheck()');
      assert.equal(environment.git.state,withoutGit?'tools':'ready');
      assert.equal(environment.storage,'ready');
      assert(!JSON.stringify(environment).includes(temp));
      const again=button(zh?'重新检测':'Check again',guide);
      await until('('+again+') && !('+again+').disabled');
      if (resources) {
        const runtime=await js('agentHub.getMeta().then(r=>r.nodeRuntime)');
        assert.equal(runtime.source,'managed',JSON.stringify(runtime));
        assert.match(runtime.npm,/^\d+\.\d+\.\d+$/);
        assert.equal(runtime.node,JSON.parse(readFileSync(new URL('../node-runtime.json',import.meta.url),'utf8')).version);
        stage('packaged app resources, no system Node, verified private runtime');
      }
      await click(q('[data-setup-check] > button'));
      await until(q('[data-setup-check]')+'.innerText.includes("Git")');
      await shot('2-ready');
      await click(q('[data-setup-check] > button'));
      await click(sample);
      await until('!'+sample+'.disabled');
      assert.equal(pickCount,1);
      assert.equal(await js(flag),'pending');
      await click(sample);
      await until(q(guide+' footer [role="alert"]'));
      assert.equal(pickCount,2);
      assert.deepEqual(readdirSync(nested),['.git']);
      assert(!await js(q(guide)+'.innerText.includes('+JSON.stringify(temp)+')'));
      await shot('3-choose');
      stage('cancel, reject nested destination, no path leaked');
      if(connectFirst)await testCodex();
      let launch=sample;
      if(viaProjects) {
        await click(button(zh?'开始使用':'Get started',guide));
        await until(q('input[name="team"][value="verified"]:checked'));
        await shot('3b-new-project');
        launch=q('[data-new-project-sample]');
      }
      await until(launch+' && !'+launch+'.disabled');
      await js(launch+'.click();'+launch+'.click()');
      await until(task);
      assert.equal(pickCount,3);
      const root=await js("localStorage.getItem('agent-hub-last-project')");
      assert.equal(root,join(parent,'Agent-Hub-Starter-2'));
      assert.equal(readFileSync(join(parent,'Agent-Hub-Starter','keep'),'utf8'),'keep');
      if (!withoutGit) assert.equal(execFileSync('git',['status','--porcelain'],{cwd:root,encoding:'utf8'}),'');
      else assert(!existsSync(join(root,'.git')));
      assert.equal(await js(flag),connectFirst?'done':'pending');
      assert.deepEqual(calls(),connectFirst?['ping']:[]);
      await until("document.body.innerText.includes("+JSON.stringify(zh?'专注花园 2':'Focus Garden 2')+")");
      await shot('4-sample');
      const opened='agentHub.getConfig('+JSON.stringify(root)+').then(c=>c.effective.lead)';
      const chooseLead=async()=>{
        await until(q('[data-sample-lead]'));
        assert.equal(await js(opened),'gemini');
        await click(q('[data-sample-lead]'));
        await until('!'+q('[data-sample-lead]'));
        assert.equal(await js(opened),'codex');
        assert.equal(await js('agentHub.getConfig().then(c=>c.effective.lead)'),'gemini');
        await shot('7b-choose-lead');
        stage('explicit sample lead, unchanged global team');
      };
      if (differentLead && connectFirst) await chooseLead();
      stage(withoutGit?'offline sample without Git':'offline start and a clean initial Git commit');
      await click(q('[data-sample-preview]'));
      const page = await child(false);
      assert.equal(page.getTitle(),zh?'专注花园':'Focus Garden');
      await click(button(zh?'开启交互':'Enable interaction'));
      const active=await child(true);
      assert.equal(active.getLastWebPreferences().nodeIntegration,false);
      assert.equal(await active.executeJavaScript(`document.querySelector('[data-minutes="5"]').click();document.querySelector('[role=timer]').textContent`),'05:00');
      // Interactive DOM responses can arrive before the first compositor
      // frame. Match the production PageView capture window.
      let rendered;
      for (let i=0;i<6;i++) {
        await delay(80);
        rendered=await active.capturePage();
        if(!rendered.isEmpty())break;
      }
      assert(!rendered.isEmpty(),'Expected the sample preview to paint');
      if(shots)writeFileSync(join(shots,name+'-5-preview.png'),rendered.toPNG());
      await click(q(zh?'[aria-label="关闭项目预览"]':'[aria-label="Close project preview"]'));
      await click(q('[data-sample-edit]'));
      await until(q('[data-code-path="styles.css"] .cm-content'));
      await shot('6-edit');
      await reload();
      await until(task);
      assert(!await js(q(guide)));
      assert.equal(await js(flag),connectFirst?'done':'pending');
      assert.deepEqual(calls(),connectFirst?['ping']:[]);
      assert(!await js("localStorage.getItem('agent-hub-starter').includes('samples')"));
      assert.equal(unexpectedGit,0,'Git must not be launched when developer tools are absent');
      stage('static view, interactive timer, code editor and resume');
      if (!noAccount) {
        if(!connectFirst) {
          await click(q('[data-sample-prompt]'));
          await testCodex();
          await click(button(zh?'进入对话':'Open chat',guide));
        }
        await until(flag+"==='done'");
        await until(task);
        if (differentLead && !connectFirst) await chooseLead();
        assert.equal(await js(opened),'codex');
        const box=q('textarea');
        await click(q('[data-sample-prompt]'));
        await until(box+'?.value.includes('+JSON.stringify(zh?'专注花园':'Focus Garden')+')');
        const draft=await js(box+'.value');
        await click(q('[data-sample-prompt]'));
        assert.equal(await js(box+'.value'),draft);
        assert.deepEqual(calls(),['ping']);
        await shot('8-draft');
        await click(q(zh?'button[aria-label=发送]':'button[aria-label=Send]'));
        await until("document.body.innerText.includes('garden plan received')");
        assert.deepEqual(calls(),['ping','plan']);
        assert.equal(execFileSync('git',['status','--porcelain'],{cwd:root,encoding:'utf8'}),'');
        stage('separate explicit test, draft only, single plan request');
      }
      // Let the usage and draft refresh triggered by the last reply drain
      // before isolatedDesktop removes its temporary profile.
      await delay(650);
      assert(!visible()&&!focused());
      assert.deepEqual(errors,[]);
      clearTimeout(timeout);
      app.exit(0);
    } catch(e) {
      console.error(e,await js('document.body.innerText.slice(-1320)').catch(()=>null),errors);
      await shot('failed').catch(()=>{});
      app.exit(1);
    }
  });
});
if (resources) await import(pathToFileURL(join(resources,'app/dist-electron/main.mjs')).href);
else await import('../dist-electron/main.mjs');
