// Built main, preload and renderer. Simulate the OS choices and public feed,
// never an account, model answer, IPC acknowledgement or storage change.
import assert from 'node:assert/strict';
import { app, dialog, shell } from 'electron';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { isolatedDesktop } from './isolatedDesktop.mjs';

const flags = process.argv.slice(2);
const zh = flags.includes('--zh');
const resources = flags.find(v=>v.startsWith('--resources='))?.slice('--resources='.length);
const shots = flags[0] && !flags[0].startsWith('--') && resolve(flags[0]);
const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url),'utf8')).version;
if (resources) {
  assert.equal(JSON.parse(readFileSync(join(resources,'app/package.json'),'utf8')).version, version);
  Object.defineProperty(process,'resourcesPath',{value:resources});
  Object.defineProperty(app,'isPackaged',{value:true});
}
if (shots) mkdirSync(shots, {recursive:true});
const {data} = isolatedDesktop({profile:process.env.AGENT_HUB_BRIDGE_PROFILE,language:zh?'zh-CN':null});
const root = dirname(data);
const workspace = join(root,'PRIVATE 本地项目');
const report = join(root,'反馈 report.txt');
mkdirSync(workspace);
writeFileSync(join(workspace,'PRIVATE.ts'), 'PRIVATE project data');
const prefs=join(root,'desktop-settings.json');
writeFileSync(prefs,JSON.stringify({language:zh?'zh-CN':'en',claudeQuotaConsent:true}));
writeFileSync(join(root,'desktop-health.json'), JSON.stringify({events:[{
  issue:'utility',phase:'running',active:3,code:17,at:Date.now(),path:workspace,content:'PRIVATE request',
}]}));
const indexDir = join(root,'workspace-index');
const index = join(indexDir,'b'.repeat(64)+'.names-v1.json');
const keep = join(indexDir,'unrelated.notes');
const payload = JSON.stringify([['',{stamp:'a'.repeat(64),count:1,dirs:[],files:['PRIVATE.ts']}]]);
mkdirSync(indexDir, {mode:0o700});
writeFileSync(index,createHash('sha256').update(payload).digest('hex')+'\n'+payload,{mode:0o600});
writeFileSync(keep,'KEEP');
const open=[], network=[], confirmations=[];
let picked=0,saves=0;
dialog.showOpenDialog=async()=> (++picked===1?{canceled:true,filePaths:[]}:{canceled:false,filePaths:[workspace]});
dialog.showSaveDialog=async()=> (++saves===1?{canceled:true}:{canceled:false,filePath:report});
dialog.showMessageBox=async (...args)=>{
  const opts=args.at(-1);
  if (opts.message?.includes('清理本机文件名索引') || opts.message?.includes('Clear local file name indexes')) {
    assert.equal(opts.defaultId,0);
    assert(!JSON.stringify(opts).includes('PRIVATE'));
    confirmations.push(opts.message);
    return {response:confirmations.length===1?0:1};
  }
  return {response:opts.cancelId??0};
};
dialog.showMessageBoxSync=(...args)=>args.at(-1)?.cancelId??0;
dialog.showErrorBox=(_title,text)=>{console.error(text);app.exit(1);};
shell.openExternal=async url=>{open.push(url);};
const feed='https://api.github.com/repos/David131131/agent-hub/releases';
globalThis.fetch=async(url,opts)=>{
  network.push(String(url));
  assert.equal(opts.credentials,'omit');
  const release={tag_name:'v0.9.8',draft:false,prerelease:false,assets:[]};
  if(url===feed+'/latest') return Response.json(release);
  assert.equal(url,feed+'?per_page=30');
  return Response.json([release,{...release,prerelease:true,tag_name:'v1.0.0-rc.12'}]);
};
process.argv.push('--background');
app.dock?.hide();
app.focus=()=>{};
app.on('web-contents-created',(_,wc)=>wc.setBackgroundThrottling(false));
const timer=setTimeout(()=>{console.error('Timed out');app.exit(1);},60000);
app.once('browser-window-created',(_,win)=>{
  const visible=win.isVisible.bind(win),focused=win.isFocused.bind(win);
  assert(!visible());
  win.setFocusable(false);
  win.setIgnoreMouseEvents(true);
  win.setOpacity(0);
  win.show=win.showInactive=win.focus=()=>{};
  win.isVisible=win.isFocused=()=>true;
  win.setContentSize(980,640);
  const wc=win.webContents;
  const errors=[];
  wc.on('console-message',e=>{ if(e.level==='error')errors.push(e.message.slice(0,200)); });
  const js=s=>wc.executeJavaScript(s);
  const q=s=>'document.querySelector('+JSON.stringify(s)+')';
  const wait=async expr=>{
    for(let n=0;n<160;n++){
      if(await js('Boolean('+expr+')')) return;
      await delay(50);
    }
    throw Error('Timeout '+expr);
  };
  const click=async selector=>{
    const expr=selector.startsWith('['+'...')?selector:q(selector);
    await wait('('+expr+') && !('+expr+').disabled');
    await js('('+expr+').click()');
    await delay(100);
  };
  const button=s=>'[...document.querySelectorAll("button")].find(e=>e.innerText.trim().startsWith('+JSON.stringify(s)+'))';
  const shot=async name=>{
    assert(!visible()&&!focused());
    if(!shots)return;
    await delay(150);
    const image=await wc.capturePage();
    writeFileSync(join(shots,(zh?'zh':'en')+'-'+name+'.png'),image.resize({width:980}).toPNG());
  };
  const status=()=>js("agentHub.appUpdate('status')");
  const update='button[aria-label^="'+(zh?'软件更新':'Software update')+'"]';
  const selector='[data-update-channel]';
  wc.once('did-finish-load',async()=>{
    try {
      await wait(q('[data-open-existing]'));
      await js("localStorage.setItem('hub.autoCheckUpdates','off')");
      assert.equal((await status()).channel,'stable');
      assert.equal((await js("agentHub.desktop('status')")).claude,false);
      await click('[data-open-existing]');
      assert.equal(picked,1);
      assert(await js('!!'+q('[data-onboarding-guide]')));
      await click('[data-open-existing]');
      await wait('!'+q('[data-onboarding-guide]'));
      assert.equal(picked,2);
      assert.equal(await js("localStorage.getItem('agent-hub-last-project')"),workspace);
      assert.equal(await js("localStorage.getItem('agent-hub-setup')"),'pending');
      console.log('PASS cancel and open existing project without a sign-in');
      await click('button[aria-label="'+(zh?'设置':'Settings')+'"]');
      await click(button(zh?'路由与配置':'Routing & settings'));
      await wait(q('[data-community]'));
      await click('[data-community] summary');
      await click('[data-preview-report]');
      const area=q('[data-feedback] textarea');
      await wait(area);
      const draft=await js(area+'.value');
      assert(draft.includes(version) && draft.includes('Stable') && draft.includes('17'),draft);
      assert(!draft.includes('PRIVATE') && !draft.includes(root));
      assert(!JSON.stringify(await js('agentHub.communityInfo()')).includes('PRIVATE'));
      const text='Manual test · 反馈 changed\nPRIVATE reviewer note';
      await js('(()=>{const f='+area+'; Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(f,'+
        JSON.stringify(text)+'); f.dispatchEvent(new Event("input",{bubbles:true}))})()');
      await click('[data-export]');
      assert(!existsSync(report));
      await click('[data-export]');
      assert.equal(readFileSync(report,'utf8'),text);
      assert.equal(statSync(report).mode & 0o077,0);
      await click('[data-community-link=bug]');
      assert.deepEqual(open,['https://github.com/David131131/agent-hub/issues/new?template=bug_report.yml']);
      await js(area+'.scrollIntoView({block:"center"})');
      await shot('feedback');
      await click('[data-community] summary');
      await wait('!'+area);
      console.log('PASS private diagnostics, edited export, cancel and payload-free link');
      await click('[data-community] details:nth-child(2) summary');
      for (let i=0;i<2;i++) {
        await click('[data-inspect]');
        await click('[data-group=index] button');
        await js(q('[data-review-cleanup]')+'.scrollIntoView({block:"center"})');
        if (!i) await shot('cleanup');
        await click('[data-clean]');
        await wait('!'+q('[data-inspect]')+'.disabled');
        assert.equal(confirmations.length,i+1);
        assert.equal(existsSync(index),!i);
        assert.equal(readFileSync(keep,'utf8'),'KEEP');
        assert.equal(readFileSync(join(workspace,'PRIVATE.ts'),'utf8'),'PRIVATE project data');
      }
      console.log('PASS cancel, re-preview, confirm and preserve unrelated data');
      await click(update);
      await wait(q(selector));
      assert.equal(await js(q(selector)+'.value'),'stable');
      await js(q(selector)+'.value="beta";'+q(selector)+'.dispatchEvent(new Event("change",{bubbles:true}))');
      await wait(q(selector)+'.value==="beta"');
      assert.equal((await status()).channel,'beta');
      assert.equal(JSON.parse(readFileSync(prefs,'utf8')).updateChannel,'beta');
      assert.equal(JSON.parse(readFileSync(prefs,'utf8')).claudeQuotaConsent,undefined);
      await click(button(zh?'检查更新':'Check for updates'));
      await wait("document.body.innerText.includes('1.0.0-rc.12')");
      assert.equal((await status()).phase,'available');
      await shot('channel');
      await js(q(selector)+'.value="stable";'+q(selector)+'.dispatchEvent(new Event("change",{bubbles:true}))');
      await wait(q(selector)+'.value==="stable"');
      assert.equal((await status()).latest,undefined);
      assert.equal((await js('agentHub.communityInfo()')).channel,'stable');
      assert(network.includes(feed+'?per_page=30'));
      assert(network.every(url=>[feed+'/latest',feed+'?per_page=30'].includes(url)),network);
      assert.deepEqual(errors,[]);
      assert(!visible() && !focused());
      console.log('PASS channel opt-in, version display, persistence, opt-out and isolated requests');
      clearTimeout(timer);
      app.exit(0);
    }catch(error) {
      console.error(error,errors,await js('document.body.innerText.slice(-1350)').catch(()=>null));
      await shot('failed').catch(()=>{});
      app.exit(1);
    }
  });
});
if(resources) await import(pathToFileURL(join(resources,'app/dist-electron/main.mjs')).href);
else await import('../dist-electron/main.mjs');
