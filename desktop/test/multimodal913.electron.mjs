// Real application, renderer, isolated preload, project storage and Git worktree.
// The local CLI fixture supplies deterministic receipts instead of using an account.
import { app, dialog } from 'electron';
import { isolatedDesktop } from './isolatedDesktop.mjs';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';

const { data, projectsDir, agents } = isolatedDesktop({ review: false });
const shots = process.argv[2] && resolve(process.argv[2]);
const seed = fileURLToPath(new URL('../public/mascots/codex-idle.png',import.meta.url));
const artwork = fileURLToPath(new URL('../public/mascots/codex-happy.png',import.meta.url));
const calls = join(data, 'dispatches.jsonl');
const config = join(data, 'config.json');
writeFileSync(config, JSON.stringify({ ...JSON.parse(readFileSync(config, 'utf8')),
  lead:'codex',reviewer:'codex',enabledAgents:['codex'] }));
const dir = join(projectsDir, 'Tiny Studio');
mkdirSync(dir, {recursive:true});
const git = (...args) => execFileSync('git', args, {cwd:dir});
git('init','-b','main');
writeFileSync(join(dir,'index.html'),'<main>Studio</main>');
git('add','-A');
git('commit','-m','initial');
const plan = {goal:'给工作室首页加入新角色',summary:'使用刚生成的像素角色更新首页。',
  tasks:[{id:'hero',title:'接入首页主图',type:'frontend',agent:'codex',dependsOn:[],
    instructions:'将本次新图保存为 hero.png 并接入 index.html。',acceptance:'页面中能看到角色。'}]};

function fixture(args) {
  const fs=require('node:fs');
  const cli=process.argv.slice(2);
  if(cli[0]==='--version')return console.log('codex-cli 0.179.0');
  if(cli[0]==='login')return console.log('Logged in with offline test profile');
  if(cli[0]!=='exec')process.exit(3);
  const input=cli.at(-1)==='-'?fs.readFileSync(0,'utf8'):cli.at(-1);
  const out=cli[cli.indexOf('-o')+1];
  const images=cli.flatMap((flag,i)=>flag==='--image'?[cli[i+1]]:[]);
  const role=cli.includes('read-only')?'planning':input.includes('image_generation')?'image':'development';
  fs.appendFileSync(args.calls,JSON.stringify({role,cwd:process.cwd(),images})+'\n');
  const equal=(path,source)=>path&&fs.readFileSync(path).equals(fs.readFileSync(source));
  if(cli.includes('danger-full-access'))process.exit(4);
  console.log(JSON.stringify({type:'thread.started',thread_id:require('node:crypto').randomUUID()}));
  if(role==='planning') {
    const schema=JSON.parse(fs.readFileSync(cli[cli.indexOf('--output-schema')+1],'utf8'));
    if(!schema.properties.image || !equal(images[0],args.seed) || !input.includes('作画要求 M913'))process.exit(5);
    fs.writeFileSync(out,JSON.stringify({reply:'由 Codex 生成像素角色。确认分工后，再把新图接到首页。',
      image:{agent:'codex',prompt:'像素风的小小工作室角色，笑脸，保持原配色。'},plan:args.plan}));
  } else if(role==='image') {
    if(images.length!==1 || !equal(images[0],args.seed) || input.includes('M913'))process.exit(6);
    fs.copyFileSync(args.artwork,'result.png');
    fs.writeFileSync(out,'已生成。');
  } else {
    if(!equal(images[0],args.artwork)||!equal(images[1],args.seed)||!input.includes('作画要求 M913'))process.exit(7);
    fs.copyFileSync(images[0],'hero.png');
    fs.writeFileSync('index.html','<main><img src="hero.png" alt="Studio"></main>');
    fs.writeFileSync(out,'已用新图更新首页。');
  }
  console.log(JSON.stringify({type:'turn.completed',usage:{input_tokens:10,output_tokens:5}}));
}
writeFileSync(agents.codex.bin,'#!/usr/bin/env node\n('+fixture.toString()+')('+
  JSON.stringify({seed,artwork,calls,plan})+')\n',{mode:0o755});
let generation=0, approval=0;
dialog.showMessageBox=async (...args)=>{
  const {buttons,message,detail}=args.at(-1);
  if(buttons[1]==='授权并开始') {
    assert.match(detail,/generated-\d+\.png/);
    assert.match(detail,/blue\.png/);
    assert.match(detail,/brief\.md/);
    approval++;
    return {response:1};
  }
  if(buttons[1]==='允许这一次') {
    if (message.includes('生成一张图片')) {
      assert.match(detail,/blue\.png/);
      assert.doesNotMatch(detail,/brief\.md/);
      generation++;
    }
    return {response:1};
  }
  throw Error('Unexpected dialog '+message);
};
const timer=setTimeout(()=>app.exit(1),120000);
app.once('browser-window-created',(_,win)=>{
  const js=code=>win.webContents.executeJavaScript(code);
  const until=async code=>{
    for(let i=0;i<450;i++) {
      if(await js(code))return;
      await wait(55);
    }
    throw Error('Timeout '+code);
  };
  const click=async query=>{
    await until('!!('+query+') && !('+query+').disabled');
    await js('('+query+').click()');
  };
  const labelled=name=>click('document.querySelector('+JSON.stringify('[aria-label="'+name+'"]')+')');
  const button=label=>click('[...document.querySelectorAll("button")].find(b=>b.offsetWidth&&!b.disabled&&b.innerText.trim()==='+JSON.stringify(label)+')');
  async function capture(name){
    if(!shots)return;
    mkdirSync(shots,{recursive:true}); await wait(380);
    const img=await win.webContents.capturePage();
    assert.ok(!img.isEmpty());
    writeFileSync(join(shots,name+'.png'),img.toPNG());
  }
  win.webContents.once('did-finish-load',async()=>{
    try{
      await until("!!document.querySelector('[data-session-dock]')");
      win.setSize(980,640);win.showInactive();
      const scope='agentHub.getOpenWorkspaces().then(all=>all.find(s=>s.path==='+JSON.stringify(dir)+'))';
      const cid=await js(scope+'.then(s=>s.conversationId)');
      await labelled('素材库');
      await until("!!document.querySelector('dialog[open] input[type=file]')");
      const png=readFileSync(seed).toString('base64');
      await js("(()=>{const el=document.querySelector('dialog[open] input[type=file]');const data=new DataTransfer();"+
        "data.items.add(new File([Uint8Array.from(atob("+JSON.stringify(png)+"),ch=>ch.charCodeAt(0))],'blue.png',{type:'image/png'}));"+
        "data.items.add(new File(['作画要求 M913'],'brief.md',{type:'text/markdown'}));el.files=data.files;el.dispatchEvent(new Event('change',{bubbles:true}))})()");
      await labelled('选择素材 blue.png');
      await labelled('选择素材 brief.md');
      await labelled('预览素材 blue.png');
      await until("!!document.querySelector('dialog[open] img')?.naturalWidth");
      await capture('01-project-library');
      await button('加入草稿 (2)');
      await until("!document.querySelector('dialog[open]')");
      assert.ok(!existsSync(calls));
      const composer="document.querySelector('textarea[placeholder^=\"输入消息\"]')";
      await until('!!'+composer);
      await js("(()=>{const el="+composer+";Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,'请让 Codex 参考这张图，生成一张微笑的像素角色，然后把它接入首页。');el.dispatchEvent(new Event('input',{bubbles:true}));})()");
      await capture('02-draft');
      await labelled('发送');
      await until("!!document.querySelector('[data-image-job=generated]')");
      await until("document.querySelector('[data-request-usage]')?.innerText.includes('媒体 1 次')");
      win.setSize(1240,830);
      await wait(350);
      await js("document.querySelector('[data-image-job]').parentElement.scrollIntoView({block:'start'})");
      await capture('03-generated');
      const last=await js(scope+'.then(s=>s.messages.at(-1))');
      assert.equal(last.planDecision,'pending');
      assert.equal(last.planningUsage.planningCalls,1);
      assert.equal(last.planningUsage.calls,2);
      assert.deepEqual(last.planningUsage.rows.map(r=>r.stage),['planning','media']);
      assert.equal(last.references.length,3);
      assert.equal(generation,1);
      assert.equal(approval,0);
      assert.equal(readFileSync(calls,'utf8').trim().split('\n').length,2);
      await button('交给 Lead 协调');
      await button('核对授权');
      await capture('04-plan');
      await button('按此计划协调');
      await until(scope+'.then(s=>!!s.messages.at(-1).coordinationId)');
      const id=await js(scope+'.then(s=>s.messages.at(-1).coordinationId)');
      const status='agentHub.coordinate(...'+JSON.stringify([dir,cid,last.id,{type:'status',id}])+')';
      await until(status+'.then(s=>!!s.ended)');
      const record=await js(status);
      assert.equal(record.phase,'completed',JSON.stringify(record.tasks.map(t=>[t.message,t.round?.message])));
      assert.equal(approval,1);
      assert.equal(record.calls,1);
      assert.deepEqual(record.tasks[0].round.referenceNames,last.references.map(f=>f.name));
      assert.equal(existsSync(join(dir,'hero.png')),false);
      assert.equal(git('status','--porcelain').length,0);
      await capture('05-candidate');
      const log=readFileSync(calls,'utf8').trim().split('\n').map(line=>JSON.parse(line));
      assert.deepEqual(log.map(l=>l.role),['planning','image','development']);
      assert.ok(log.flatMap(l=>l.images).every(path=>!existsSync(path)));
      assert.ok(!existsSync(log[1].cwd));
      assert.ok(readFileSync(join(log[2].cwd,'hero.png')).equals(readFileSync(artwork)));
      await labelled('素材库');
      await button('对话素材');
      await labelled('预览素材 '+last.artifact.name);
      await until("!!document.querySelector('dialog[open] img')?.naturalWidth");
      await capture('06-chat-library');
      console.log('PASS 0.9.13: real desktop, IPC, library, native fixture, image + plan, pinned worktree, temp cleanup');
      clearTimeout(timer);
      app.exit(0);
    }catch(error){
      console.error(error,await js('document.body.innerText.slice(-1400)').catch(()=>null));
      await capture('failure').catch(()=>{});
      app.exit(1);
    }
  });
});
await import('../dist-electron/main.mjs');
