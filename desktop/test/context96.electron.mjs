// macOS: production renderer, preload, storage and meter with an offline native CLI stand-in.
import { app } from 'electron';
import assert from 'node:assert/strict';
import { mkdirSync,readFileSync,writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { isolatedDesktop } from './isolatedDesktop.mjs';

const output = process.argv[2] && resolve(process.argv[2]);
const {data, projectsDir, agents}=isolatedDesktop({review:false});
const dir=join(projectsDir,'ledger');
mkdirSync(dir,{recursive:true});
const config=join(data,'config.json');
writeFileSync(config,JSON.stringify({...JSON.parse(readFileSync(config,'utf8')),
  enabledAgents:['codex'],lead:'codex',reviewer:'codex'}));
const tid='018b3fcc-e57a-7501-81e7-0ee4fb9b2316';
writeFileSync(agents.codex.bin,`#!/bin/sh
case "$1" in
  --version) echo 'codex-cli 0.179.0'; exit 0 ;;
  login) echo 'Logged in with fixture'; exit 0 ;;
esac
[ "$1" = exec ] || exit 1
case "$*" in *"read-only"*) ;; *) exit 2 ;; esac
case "$*" in
  *"resume ${tid}"*) mode=continued; tokens=300 ;;
  *) mode=fresh; tokens=100 ;;
esac
echo "$mode" >> "$AGENT_HUB_HOME/calls"
while [ "$1" != "-o" ] && [ "$#" -gt 0 ]; do shift; done
echo "$mode" > "$2"
echo '{"type":"thread.started","thread_id":"${tid}"}'
echo '{"type":"turn.started"}'
printf '{"type":"turn.completed","usage":{"input_tokens":%s,"output_tokens":10,"cached_input_tokens":20}}\\n' "$tokens"
`,{mode:0o755});
const timer=setTimeout(()=>app.exit(1),50000);
app.once('browser-window-created',(_,win)=>{
  win.hide();
  const js=code=>win.webContents.executeJavaScript(code);
  const until=async condition=>{
    for(let i=0;i<300;i++){if(await js(condition))return; await wait(40)}
    throw Error('Timeout '+condition);
  };
  const picker='document.querySelector("select[aria-label=本轮上下文]")';
  const input=async text=>{
    await js(`(()=>{const node=document.querySelector('textarea[aria-label=独立咨询草稿]');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(node,${JSON.stringify(text)});
      node.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  };
  const send=async count=>{
    const button=`[...document.querySelectorAll('button')].find(b=>!b.disabled&&b.innerText.trim()==='发送给 Codex')`;
    await until('!!('+button+')');await js('('+button+').click()');
    await until("document.querySelectorAll('[data-reply]').length==="+count);
  };
  const mode=async name=>js(`(()=>{const el=${picker};el.value='${name}';el.dispatchEvent(new Event('change',{bubbles:true}))})()`);
  win.webContents.once('did-finish-load',async()=>{
    try{
      await until("!!document.querySelector('button[aria-label=新建会话]')");
      await js("document.querySelector('button[aria-label=新建会话]').click()");
      const add="[...document.querySelectorAll('button')].find(b=>!b.disabled&&b.ariaLabel?.includes('Codex')&&b.ariaLabel.endsWith('单独讨论'))";
      await until('!!('+add+')');await js('('+add+').click()');
      await until(picker+"?.value==='recent'");
      await mode('native');await input('请检查去重顺序');await send(1);
      await until(picker+"?.value==='resume'");
      await input('请检查去重顺序');
      await until("document.body.innerText.includes('与上次问题相同')");
      await js("[...document.querySelectorAll('summary')].find(s=>s.innerText.includes('与上次问题相同')).click()");
      await wait(350);
      assert.equal(readFileSync(join(data,'calls'),'utf8').trim(),'fresh');
      if(output){mkdirSync(output,{recursive:true}); writeFileSync(join(output,'previous.png'),(await win.webContents.capturePage()).toPNG())}
      await input('请补充跨账户的边界');await send(2);
      await until("document.querySelectorAll('[data-reply]')[1].innerText.includes('continued')");
      const get=()=>js("agentHub.consultations("+JSON.stringify(dir)+",{type:'list'})");
      const snapshot=await get();
      assert.ok(!JSON.stringify(snapshot).includes(tid));
      assert.equal(snapshot.topics[0].tokens,310);
      await until(picker+"?.value==='resume'");
      await mode('current');await input('只检查本题');await send(3);
      assert.equal(readFileSync(join(data,'calls'),'utf8').trim(),'fresh\ncontinued\nfresh');
      assert.equal((await get()).topics[0].nativeReady,undefined);
      console.log('PASS real IPC, private Codex resume, repeat preview without a call, incremental total and fresh reset');
      clearTimeout(timer);app.exit(0);
    } catch(e){console.error(e,await js('document.body.innerText.slice(-450)').catch(()=>''));app.exit(1)}
  });
});
await import('../dist-electron/main.mjs');
