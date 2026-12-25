// Run after desktop:build. Real renderer, preload, history and IPC. No external providers.
import { app } from 'electron';
import { isolatedDesktop } from './isolatedDesktop.mjs';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { once } from 'node:events';
import assert from 'node:assert/strict';

const output=process.argv[2];
const {data, projectsDir, agents}=isolatedDesktop();
const config=join(data,'config.json');
writeFileSync(config,JSON.stringify({...JSON.parse(readFileSync(config)),lead:'codex',reviewer:'codex',enabledAgents:['codex']}));
writeFileSync(agents.codex.bin,`#!/bin/sh
case "$1" in
  --version) echo 'codex-cli 0.179.0' ;;
  login) echo 'Logged in with fixture' ;;
  app-server) if [ "$#" -ne 1 ]; then echo unexpected >> "${data}/dispatch"; fi; exit 1 ;;
  *) echo "$1 $2" >> "${data}/dispatch"; exit 1 ;;
esac
`,{mode:0o755});
for(const dir of ['Alpha','Beta']){
  mkdirSync(join(projectsDir,dir),{recursive:true});
  writeFileSync(join(projectsDir,dir,'sample.ts'),'export const city = "'+dir+'";\nconst notSelected = 42;');
}
const timer=setTimeout(()=>{console.error('Workspace timed out');app.exit(1);},65000);
app.once('browser-window-created',(_,win)=>{
  win.hide();
  win.setContentSize(1350,810);
  const wc=win.webContents;
  const run=js=>wc.executeJavaScript(js);
  const until=async expr=>{
    for(let i=0;i<250;i++){
      if(await run('Boolean('+expr+')'))return;
      await wait(30);
    }
    throw Error('Timed out '+expr);
  };
  const shot=async name=>{
    if(!output)return;
    mkdirSync(output,{recursive:true});
    await wait(160);
    writeFileSync(join(output,name+'.png'),(await wc.capturePage()).resize({width:1350}).toPNG());
  };
  const input='document.querySelector(\'textarea[aria-label="消息"]\')';
  const set=(selector,text)=>run(`(()=>{
    const el=${selector};
    const p=el.tagName==='INPUT'?HTMLInputElement:HTMLTextAreaElement;
    Object.getOwnPropertyDescriptor(p.prototype,'value').set.call(el,${JSON.stringify(text)});
    el.dispatchEvent(new Event('input',{bubbles:true}));
  })()`);
  const keyboard=()=>run("document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{code:'KeyK',key:'k',ctrlKey:true,bubbles:true,cancelable:true}))");
  const search=async text=>{
    await keyboard();
    await until("document.querySelector('[aria-label=搜索项目会话]')");
    await keyboard();
    await until("document.querySelector('[aria-label=搜索所有项目]')");
    await set("document.querySelector('[aria-label=搜索所有项目]')",text);
    await until("document.querySelector('[aria-label=跨项目搜索结果] [role=option]')?.innerText.includes("+JSON.stringify(text)+")");
  };
  const open=()=>run("document.querySelector('[aria-label=跨项目搜索结果] [role=option]').click()");
  wc.once('did-finish-load',async()=>{
    try{
      await until(input+" && document.querySelector('button[aria-label=检查]')");
      const projects=await run('window.agentHub.projectIndex()');
      const current=await run("localStorage.getItem('agent-hub-last-project')");
      const one=projects.find(p=>p.path===current),two=projects.find(p=>p.path!==current);
      assert.ok(one?.projectKey&&two?.projectKey);
      const dir=join(data,'workspaces',two.projectKey+'.chats'), id=randomUUID();
      mkdirSync(dir,{recursive:true});
      writeFileSync(join(dir,id+'.json'),JSON.stringify({conversationId:id,conversationTitle:'Second project',
        messages:[{id:randomUUID(),role:'user',content:'Orchid987',timestamp:new Date().toISOString()}],liveTasks:[],runWarnings:[]}));
      const pref="document.querySelector('[aria-label=本机保存新主线草稿]')";
      await run("document.querySelector('button[aria-label=设置]').click()");
      await until(pref+"?.getAttribute('aria-checked')==='false'");
      await run(pref+'.click()');
      await until(pref+".getAttribute('aria-checked')==='true'");
      await run("document.querySelector('button[aria-label=设置]').click()");
      await set(input,'private-draft');
      await wait(400);
      const persisted=await run('agentHub.getOpenWorkspaces()');
      const cid=persisted.find(p=>p.path===one.path).conversationId;
      const lead=JSON.stringify(one.path)+','+JSON.stringify(cid);
      assert.equal(await run('agentHub.leadDraft('+lead+')'),'private-draft');
      assert.ok(readFileSync(join(data,'workspaces',one.projectKey+'.json'),'utf8').includes(cid));
      await run("document.querySelector('button[aria-label=检查]').click()");
      const files="[data-inspector] [aria-label=检查栏内容] button";
      await until("document.querySelector('[data-inspector]')");
      await run("Array.from(document.querySelectorAll('"+files+"')).find(b=>b.textContent==='文件').click()");
      await until("document.querySelector('[data-project-file]')");
      await run("document.querySelector('[data-project-file]').click()");
      await until("document.querySelector('[data-inspector] pre')?.textContent.includes('notSelected')");
      await shot('files');
      await run(`(()=>{
        const pre=document.querySelector('[data-inspector] pre');
        const selection=window.getSelection();
        selection.selectAllChildren(pre);
        const end=Array.from(pre.childNodes).find(node=>node.textContent.includes(';'));
        selection.extend(end,end.textContent.indexOf(';')+1);
        pre.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));
      })()`);
      await until("Array.from(document.querySelectorAll('[data-inspector] button')).some(b=>b.textContent==='引用到草稿'&&!b.disabled)");
      await run("Array.from(document.querySelectorAll('[data-inspector] button')).find(b=>b.textContent==='引用到草稿').click()");
      await until(input+".value.includes('export const city')");
      const draft=await run(input+'.value');
      assert.ok(draft.startsWith('private-draft')&&!draft.includes('notSelected'));
      await run(`(()=>{
        const list=new DataTransfer();
        list.items.add(new File(['draft-only-body'],'private-image.png',{type:'image/png'}));
        document.querySelector('textarea[aria-label=消息]').dispatchEvent(new ClipboardEvent('paste',{bubbles:true,clipboardData:list}));
      })()`);
      await until("document.querySelector('button[title*=\"private-image.png\"]')");
      await wait(400);
      const saved=JSON.parse(readFileSync(join(data,'workspaces',one.projectKey+'.json')));
      assert.equal(saved.messages.length,0);
      assert.ok(!JSON.stringify(saved).includes('private-draft'));
      assert.equal((await run("agentHub.workspaceSearch({query:'private-draft'})")).total,0);
      const load=once(wc,'did-finish-load');wc.reload();await load;
      await until(input+"?.value.includes('private-draft')");
      assert.equal(await run(input+'.value'),draft);
      await until("document.querySelector('button[aria-label=关闭附件提醒]')");
      assert.equal(await run("JSON.stringify(localStorage).includes('private-image.png')"),false);
      await run("document.querySelector('button[aria-label=关闭附件提醒]').click()");
      await search('Orchid987');
      await shot('search');
      await open();
      await until("localStorage.getItem('agent-hub-last-project')==="+JSON.stringify(two.path)+" && !document.querySelector('dialog[open]') && document.body.innerText.includes('Orchid987')");
      assert.equal(await run(input+'.value'),'');
      assert.equal((await run('agentHub.getOpenWorkspaces()')).find(w=>w.path===two.path).conversationId,id);
      await search(one.name);
      await open();
      await until(input+"?.value.includes('private-draft')");
      assert.equal(await run(input+'.value'),draft);
      await keyboard();
      await until("document.querySelector('[aria-label=搜索项目会话]')");
      await run("Array.from(document.querySelectorAll('[aria-label=搜索范围] button')).find(b=>b.textContent==='快捷操作').click()");
      await until("document.querySelector('dialog[open]')?.innerText.includes('用量中心')");
      await run("Array.from(document.querySelectorAll('dialog[open] button')).find(b=>b.textContent.includes('用量中心')).click()");
      await until("document.querySelector('button[aria-label=关闭用量中心]')");
      await until("document.querySelector('#usage-title').closest('dialog').innerText.includes('项目调用')");
      await run("document.querySelector('button[aria-label=关闭用量中心]').click()");
      await wait(320);
      assert.throws(()=>readFileSync(join(data,'dispatch')), {code:'ENOENT'});
      console.log('PASS real global search → archived conversation → original draft, source selection, attachment reminder, reload, usage shortcut, zero dispatch');
      clearTimeout(timer);
      app.exit(0);
    }catch(e){
      console.error(e,await run('document.body.innerText.slice(0,900)').catch(()=>null));
      app.exit(1);
    }
  });
});
await import('../dist-electron/main.mjs');
