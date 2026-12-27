// Run with Electron after desktop:build. This exercises the actual renderer,
// preload, editor IPC, filesystem and quit guard with an isolated offline profile.
import { app, dialog } from 'electron';
import { isolatedDesktop } from './isolatedDesktop.mjs';
import { editorActions } from './editorActions.mjs';
import { chmodSync, existsSync, readFileSync, mkdirSync, writeFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import assert from 'node:assert/strict';
const out = process.argv[2];
const {agents,projectsDir,data} = isolatedDesktop();
const config = join(data,'config.json');
writeFileSync(config,JSON.stringify({...JSON.parse(readFileSync(config)),lead:'codex',reviewer:'codex',enabledAgents:['codex','gemini']}));
for (const id of ['codex','gemini']) {
  writeFileSync(agents[id].bin,`#!/bin/sh
case "$1" in
 --version) echo '${id==='codex'?'codex-cli 0.179.0':'agy 1.6.4'}' ;;
 login) echo 'Logged in with fixture' ;;
 usage|models|app-server) exit 1 ;;
 *) echo unexpected >> "$AGENT_HUB_HOME/calls"; exit 1 ;;
esac
`,{mode:0o755});
}
const base = `type Entry = {
  id: string
  title: string
  amount: number
  kind: 'income' | 'expense'
}

export function summarize(entries: readonly Entry[]) {
  const totals = { income: 0, expense: 0 }

  for (const entry of entries) {
    totals[entry.kind] += entry.amount
  }

  return {
    ...totals,
    balance: totals.income - totals.expense,
  }
}
`;
for (const name of ['Orbit','Willow']) {
  const dir=join(projectsDir,name);
  for(const folder of ['src','test','docs','.gitignored','node_modules'])mkdirSync(join(dir,folder),{recursive:true});
  writeFileSync(join(dir,'src','summary.ts'),'\ufeff'+base.replaceAll('\n','\r\n'));
  chmodSync(join(dir,'src','summary.ts'),0o600);
  writeFileSync(join(dir,'src','index.ts'),"export { summarize } from './summary'\n");
  writeFileSync(join(dir,'src','table.tsx'),'export function Table() { return <section /> }\n');
  writeFileSync(join(dir,'docs','README.md'),'# Documentation for '+name+'\n');
  writeFileSync(join(dir,'README.md'),'# '+name+'\n\nA small ledger for everyday expenses.\n');
  writeFileSync(join(dir,'package.json'),JSON.stringify({name,version:'0.1.0'},null,2));
  writeFileSync(join(dir,'tsconfig.json'),'{}\n');
  writeFileSync(join(dir,'.env'),'NEVER_READ=test\n');
  writeFileSync(join(dir,'test','sample.bin'),Buffer.from([0,1,0,2]));
}
let quitAttempts = 0;
dialog.showMessageBoxSync = (...args)=>{
  const info=args.at(-1);
  assert.match(info.message,/放弃所有未保存/);
  quitAttempts++;
  return 0;
};
const timer=setTimeout(()=>{console.error('editor test timed out');app.exit(1);},95000);
app.once('browser-window-created',(_,win)=>{
  win.hide();
  win.setContentSize(1460,852);
  const wc=win.webContents, events=editorActions(wc);
  const {js,until,get,click,button,open,selectLine,set}=events;
  const errors=[];
  wc.on('console-message',ev=>{
    if(ev.level==='error' && !ev.message.includes('favicon')) errors.push(ev.message);
  });
  async function shot(name) {
    await wait(230);
    const layout = await js(`[...document.querySelectorAll('[data-editor-dock], [data-editor-workspace], [data-editor-workspace] header, [data-editor-workspace] footer, [role=tabpanel], header.app-drag')]
      .filter(n=>n.scrollWidth>n.clientWidth+2 || n.getBoundingClientRect().bottom>innerHeight+1)
      .map(n=>[n.outerHTML.slice(0,72),n.scrollWidth,n.clientWidth])`);
    if(out) {
      mkdirSync(out,{recursive:true});
      const shot=await wc.capturePage();
      assert.ok(!shot.isEmpty());
      writeFileSync(join(out,name+'.png'),shot.resize({width:win.getContentSize()[0]}).toPNG());
    }
    assert.deepEqual(layout,[]);
  }
  const text='.hub-code .cm-content';
  const modified = () => js('!!document.querySelector(\'[data-editor-tab][aria-selected=true][title*="未保存"]\')');
  async function replaceLine(line,value){
    await selectLine(line);
    await wc.insertText(value);
    await until(get(text)+'.textContent.includes('+JSON.stringify(value)+')');
  }
  const key = (key,options={}) => js(`(document.activeElement||document.body).dispatchEvent(new KeyboardEvent("keydown",${JSON.stringify({key,metaKey:process.platform==='darwin',ctrlKey:process.platform!=='darwin',cancelable:true,bubbles:true,...options})}))`);
  wc.once('did-finish-load',async()=>{
    try {
      await until("!!document.querySelector('textarea[aria-label=消息]') && !!document.querySelector('[aria-label=项目文件]')");
      const dir=await js("localStorage.getItem('agent-hub-last-project')");
      const project=(await js('agentHub.projectIndex()')).find(p=>p.path===dir);
      assert.ok(project?.projectKey);
      assert.equal(await js('performance.getEntriesByType("resource").some(e=>/Workspace-.*js/.test(e.name))'),false);
      assert.equal(await js('!!document.querySelector("[data-editor-workspace]")'),false);
      await button('项目文件');
      await until("document.querySelectorAll('[data-editor-path]').length>=5");
      await until("!!document.querySelector('[aria-label=像素工位]')");
      assert.equal(await js('!!document.querySelector(\'[data-editor-path=".env"],[data-editor-path="node_modules"]\')'),false);
      assert.equal(await js('document.querySelector("[data-editor-dock]").dataset.editorDock'),'split');
      await open('README.md');
      await click('[data-editor-path="src"]');
      await open('src/index.ts');
      await open('src/summary.ts');
      await until(get(text)+'?.querySelector(".cm-line span")');
      assert.equal(await js('document.querySelectorAll("[data-editor-tab]").length'),3);
      await shot('01-workbench');
      console.log('PASS lazy entry, pixel studio, real file tree, 3 tabs, TypeScript syntax');
      await replaceLine(0,'export type Entry = {');
      assert.equal(await modified(),true);
      await click('[data-editor-tab][title^="README.md"]');
      await until(get(text)+'.textContent.includes("ledger")');
      await click('[data-editor-tab][title^="src/summary.ts"]');
      await until(get(text)+'.textContent.startsWith("export type")');
      await button('收起编辑器');
      await until('!document.querySelector("[data-editor-workspace]")');
      await button('项目文件');
      await until(get(text)+'?.textContent.startsWith("export type")');
      await events.focus();
      await key('z');
      await until(get(text)+'.textContent.startsWith("type Entry")');
      assert.equal(await modified(),false);
      await replaceLine(0,'export type Entry = {');
      await key('s');
      const saved=join(dir,'src','summary.ts');
      await until('document.body.innerText.includes("已保存 src/summary.ts")');
      assert.equal(readFileSync(saved,'utf8'),'\ufeffexport '+base.replaceAll('\n','\r\n'));
      assert.equal(statSync(saved).mode&0o777,0o600);
      await button('在文件中查找');
      await until('!!document.querySelector(".cm-search input")');
      await shot('02-find');
      await key('Escape',{metaKey:false,ctrlKey:false});
      await until('!document.querySelector(".cm-search") && !!document.querySelector("[data-editor-workspace]")');
      console.log('PASS undo across switches and hiding, Cmd/Ctrl S, CRLF, BOM, mode and search');
      await replaceLine(0,'type LocalEntry = {');
      writeFileSync(saved,base.replace('type Entry','type ExternalEntry'));
      await key('s');
      await until('document.body.innerText.includes("磁盘文件已改变")');
      assert.equal(await modified(),true);
      assert.ok(readFileSync(saved,'utf8').startsWith('type ExternalEntry'));
      await button('对照磁盘文件');
      await until('document.querySelectorAll(".cm-mergeView .cm-content").length===2');
      const sides=await js('[...document.querySelectorAll(".cm-mergeView .cm-content")].map(n=>n.textContent)');
      assert.ok(sides[0].startsWith('type LocalEntry') && sides[1].startsWith('type ExternalEntry'));
      await shot('03-conflict');
      await button('退出对比');
      await until('!document.querySelector("[data-compare]")');
      app.quit();
      await wait(150);
      assert.equal(quitAttempts,1);
      assert.equal(await modified(),true);
      wc.reload();
      await until('!!document.querySelector("[data-editor-workspace]")');
      await wait(300);
      assert.equal(quitAttempts,2);
      assert.equal(await modified(),true);
      await js('void (window.confirm=()=>false)');
      await button('重新读取文件');
      assert.ok(await modified());
      await js('void (window.confirm=()=>true)');
      await button('重新读取文件');
      await until(get(text)+'.textContent.startsWith("type ExternalEntry")');
      assert.equal(await modified(),false);
      console.log('PASS conflict, side-by-side, quit/reload veto and explicit discard');
      await button('新建文件');
      const field='[data-editor-workspace] input[placeholder="src/example.ts"]';
      await until('!!'+get(field));
      await set(field,'src/report.ts');
      await button('创建文件标签');
      await until('!!document.querySelector(\'[data-code-path="src/report.ts"] .cm-content\')');
      assert.equal(existsSync(join(dir,'src','report.ts')),false);
      await events.focus();
      await wc.insertText('export const report = 12');
      await until(get(text)+'.textContent.includes("report = 12")');
      await key('s');
      await until('document.body.innerText.includes("已保存 src/report.ts")');
      assert.equal(readFileSync(join(dir,'src','report.ts'),'utf8'),'export const report = 12');
      await button('放大编辑区');
      await shot('04-expanded');
      await button('还原编辑区');
      win.setContentSize(980,640);
      await until('document.querySelector("[data-editor-dock]")?.dataset.editorDock==="full"');
      await js("document.querySelector('button[title^=切换到][title$=模式]').click()");
      await until('document.documentElement.dataset.theme==="dark"');
      await key('p');
      const search='[data-editor-workspace] input[type=search]';
      await until('document.activeElement==='+get(search));
      await set(search,'docs/read');
      await until('!!document.querySelector(\'[data-editor-path="docs/README.md"]\')');
      await shot('05-quick');
      await open('docs/README.md');
      await shot('06-narrow-dark');
      assert.ok((await js(get(text)+'.textContent')).includes('Documentation for'));
      await selectLine(0);
      await click('[data-editor-workspace] button[aria-label^="引用到 "]');
      await until('document.querySelector("textarea[aria-label=消息]")?.value.includes("Documentation for")');
      const draft=await js('document.querySelector("textarea[aria-label=消息]").value');
      assert.ok(draft.includes('docs/README.md') && draft.includes('第 1 行'));
      assert.equal(existsSync(join(data,'calls')),false);
      assert.deepEqual(errors,[], "renderer errors");
      console.log('PASS new file on save, resize, dark mode, quick open, Lead selection, zero dispatch');
      const other=(await js("agentHub.projectIndex()")).find(p=>p.path!==dir);
      const switchProject=async dest=>{
        await click('button[title="'+dest+'"]');
        await until("localStorage.getItem('agent-hub-last-project')==="+JSON.stringify(dest)+
          " && !!document.querySelector('button[aria-label=项目文件]') && !document.querySelector('[data-editor-workspace]')");
        await button('项目文件');
        await until('!!document.querySelector("[data-editor-workspace]")');
      };
      await button('项目文件');
      await until(get(text)+'?.textContent.includes("Documentation for ")');
      await replaceLine(0,'# keep this draft');
      await until('!!document.querySelector("[aria-label=文件有未保存的更改]")');
      await switchProject(other.path);
      assert.equal(await js('document.querySelectorAll("[data-editor-tab]").length'),0);
      await click('[data-editor-path="docs"]');
      await open('docs/README.md');
      assert.ok((await js(get(text)+'.textContent')).includes(other.name));
      await replaceLine(0,'# separate unsaved text');
      await until('document.querySelectorAll("[aria-label=文件有未保存的更改]").length===2');
      await switchProject(dir);
      await until(get(text)+'?.textContent.includes("keep this draft")');
      await events.focus();
      await key('z');
      await until('document.querySelectorAll("[aria-label=文件有未保存的更改]").length===1');
      await switchProject(other.path);
      await until(get(text)+'?.textContent.includes("separate unsaved text")');
      await events.focus();
      await key('z');
      await until('document.querySelectorAll("[aria-label=文件有未保存的更改]").length===0');
      for(const p of [project,other]) assert.equal(readFileSync(join(p.path,'docs','README.md'),'utf8'),'# Documentation for '+p.name+'\n');
      assert.equal(existsSync(join(data,'calls')),false);
      assert.deepEqual(errors,[]);
      console.log('PASS isolated buffers, unsaved project badges and undo across two projects');
      await button('收起编辑器');
      await click('button[aria-label=新建会话]');
      await click('button[aria-label*="Gemini"][aria-label$="单独讨论"]');
      const consultation='textarea[aria-label=独立咨询草稿]';
      await until('!!'+get(consultation));
      await set(consultation,'请解释这一行');
      await button('项目文件');
      await until(get(text)+'?.textContent.includes('+JSON.stringify(other.name)+')');
      await replaceLine(0,'const password = "fixture"');
      await selectLine(0);
      const cite='[data-editor-workspace] button[aria-label^="引用到 "][aria-label*="Gemini"]';
      await click(cite);
      await until('document.body.innerText.includes("选段可能含有凭证")');
      assert.equal(await js(get(consultation)+'.value'),'请解释这一行');
      await events.focus();
      await key('z');
      await until(get(text)+'?.textContent.includes('+JSON.stringify(other.name)+')');
      await selectLine(0);
      await click(cite);
      await until('!document.querySelector("[data-editor-workspace]")');
      const sent=await js(get(consultation)+'.value');
      assert.ok(sent.startsWith('请解释这一行\n\n') && sent.endsWith('# Documentation for '+other.name));
      assert.ok(!sent.includes('fixture') && !sent.includes(other.path));
      await until('agentHub.consultations('+JSON.stringify(other.path)+',{type:"list"}).then(s=>s.topics[0].draft==='+JSON.stringify(sent)+' && s.topics[0].messages.length===0)');
      assert.equal(existsSync(join(data,'calls')),false);
      console.log('PASS attaches just the selected line to an independent Gemini draft, rejects sensitive text, no send');
      clearTimeout(timer);
      app.exit(0);
    } catch(error) {
      console.error(error,errors,await js('document.body.innerText.slice(-900)').catch(()=>null));
      if (out) await shot('error').catch(()=>{});
      app.exit(1);
    }
  });
});
await import('../dist-electron/main.mjs');
