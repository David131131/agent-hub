// Two launches of the real app with an isolated, deterministic worker. Use the
// Node runner to own the profile until both Electron processes have exited.
import { app, dialog } from 'electron';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { isolatedDesktop } from './isolatedDesktop.mjs';

const profile=process.env.AGENT_HUB_BRIDGE_PROFILE;
assert(profile && process.platform==='darwin');
const restarted=process.argv.includes('--restarted');
const resources=process.argv.find(a=>a.startsWith('--resources='))?.slice(12);
const shots=process.argv.find(a=>a.startsWith('--shots='))?.slice(8);
if (shots) mkdirSync(resolve(shots),{recursive:true});
const {agents,data,projectsDir}=isolatedDesktop({profile,restarted,review:false});
const parent=join(dirname(data),'开发体验');
const root=join(parent,'Agent-Hub-Starter');
const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim();
const path=join(data,'daily.json');
const calls=join(data,'fake-worker.log');
const log=()=>existsSync(calls)?readFileSync(calls,'utf8').trim().split('\n'):[];
const native='0197ea63-4dc7-7b61-9480-f1370d996a80';
const memo='下次在手机上检查任务列表';
const follow='记住主题选择，再次打开沿用上次的主题。';
const firstTask='为专注花园增加深浅主题切换，保留倒计时和任务列表。';
const prompt='保留按钮和计时器，在手机宽度下加大按钮的点击区域。';
// Use the same two edits for the simulated CLI and the optional real client.
const commands=[`sed 's/<div class="controls">/<div class="controls"><button type="button" data-theme-switch>主题<\\/button>/' index.html > index.tmp
  mv index.tmp index.html
  cat >> app.js <<'END_JS'

document.querySelector('[data-theme-switch]').onclick=()=>document.body.classList.toggle('night');
END_JS
  echo 'body.night { background:#21273b; color:#f6f1e0 } body.night section {background:#303849; color:inherit}' >> styles.css`,`printf '\\n@media(max-width:480px){[data-theme-switch]{padding:16px; min-height:48px}}\\n' >> styles.css`];
let checkLoopback;
if(!restarted){
  mkdirSync(parent);
  const settings=join(data,'config.json');
  writeFileSync(settings,JSON.stringify({...JSON.parse(readFileSync(settings,'utf8')),lead:'codex',reviewer:'codex',enabledAgents:['codex']}));
  if (process.argv.includes('--codex-loopback')) {
    const { prepareCodex } = await import('./dailyBetaCodex.mjs');
    checkLoopback = await prepareCodex(agents.codex.bin, profile, commands, [firstTask, prompt]);
    app.on('before-quit', checkLoopback.close);
  } else writeFileSync(agents.codex.bin,`#!/bin/sh
set -eu
case "$1" in
 --version) echo 'codex-cli 0.179.0'; exit 0;;
 login) echo 'Logged in with fixture'; exit 0;;
 exec) ;;
 *) exit 1;;
esac
case " $* " in *" --output-schema "*) echo unexpected >> "$AGENT_HUB_HOME/fake-worker.log";exit 2;; esac
if [ ! -f index.html ]; then
  echo ping >> "$AGENT_HUB_HOME/fake-worker.log"
  while [ "$#" -gt 1 ]; do if [ "$1" = "-o" ]; then echo OK > "$2"; exit 0; fi; shift; done
  exit 1
fi
echo '{"type":"thread.started","thread_id":"${native}"}'
if grep -q 'data-theme-switch' index.html; then
  case " $* " in *" resume ${native} "*) ;; *) exit 3;; esac
  case " $* " in *" --image "*|*" -i "*) ;; *) exit 4;; esac
  echo with-image >> "$AGENT_HUB_HOME/fake-worker.log"
  ${commands[1]}
  summary='已扩大手机上的点击区域。'
else
  case " $* " in *" resume "*|*" --image "*) exit 5;; esac
  echo first >> "$AGENT_HUB_HOME/fake-worker.log"
  ${commands[0]}
  summary='已添加主题按钮，保留倒计时和任务列表。'
fi
while [ "$#" -gt 1 ] && [ "$1" != "-o" ]; do shift; done
printf '%s\\n' "$summary" > "$2"
echo '{"type":"turn.completed","usage":{"input_tokens":48,"output_tokens":16}}'
`,{mode:0o700});
}
if(resources){
  const pkg=JSON.parse(readFileSync(join(resources,'app/package.json'),'utf8'));
  Object.defineProperty(process,'resourcesPath',{value:resources});
  Object.defineProperty(app,'isPackaged',{value:true});
  app.getVersion=()=>pkg.version;
}
app.dock?.hide();
app.focus=()=>{};
process.argv.push('--background');
app.on('web-contents-created',(_,wc)=>wc.setBackgroundThrottling(false));
dialog.showOpenDialog=async(_win,opts)=>{
  assert(opts.properties.includes('openDirectory'));
  return {canceled:false,filePaths:[parent]};
};
dialog.showMessageBox=async(...args)=>{
  const {buttons,message,cancelId}=args.at(-1);
  if(['确认执行','允许这一次','本次全部允许'].includes(buttons?.[1]))return {response:1};
  if(['采纳改动','撤销改动'].includes(buttons?.[0]))return {response:0};
  console.log('Dialog (default decline)',message,buttons);
  return {response:cancelId??0};
};
dialog.showMessageBoxSync=(...args)=>args.at(-1).cancelId??0;
dialog.showErrorBox=(_,message)=>{console.error(message);app.exit(1);};
const timer=setTimeout(()=>{console.error('daily fixture deadline');app.exit(1);},180000);
let clicks=0;
app.once('browser-window-created',(_,win)=>{
  const visible=win.isVisible.bind(win),focused=win.isFocused.bind(win);
  win.setFocusable(false);win.setIgnoreMouseEvents(true);win.setOpacity(0);
  win.show=win.showInactive=win.focus=()=>{};
  win.isFocused=win.isVisible=()=>true;
  win.setContentSize(1150,780);
  const wc=win.webContents;
  const js=expr=>wc.executeJavaScript(expr);
  const q=selector=>'document.querySelector('+JSON.stringify(selector)+')';
  const waitFor=async(expr)=>{
    for(let i=0;i<330;i++){
      if(await js('Promise.resolve('+expr+').then(Boolean)'))return;
      await wait(90);
    }
    throw Error('Not ready: '+expr);
  };
  const button=label=>'[...document.querySelectorAll("button")].find(b=>b.offsetWidth&&!b.disabled&&b.innerText.trim()==='+JSON.stringify(label)+')';
  const click=async expr=>{
    await waitFor('('+expr+') && !('+expr+').disabled');
    await js('('+expr+').click()');
    clicks++;
  };
  const edit=async text=>{
    const box=q('textarea[aria-label=工作草稿]');
    await waitFor(box+'&&!'+box+'.disabled');
    await js('(()=>{const e='+box+';Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(e,'+JSON.stringify(text)+');e.dispatchEvent(new Event("input",{bubbles:true}))})()');
    await waitFor(box+'.value==='+JSON.stringify(text));
  };
  const shot=async(name,contents=wc)=>{
    assert(!visible()&&!focused());
    // Hidden Chromium views defer device resizes until a frame is requested.
    // Capture the preview even when the test does not write PNGs.
    if(!shots && contents===wc)return;
    await wait(260);
    let image;
    for(let i=0;i<10;i++){
      image=await contents.capturePage();
      if(!image.isEmpty()) break;
      await wait(85);
    }
    assert(!image.isEmpty(),'No compositor frame for '+name);
    if(shots)writeFileSync(join(shots,name+'.png'),image.toPNG());
  };
  const report=msg=>console.log('PASS',msg,'clicks',clicks,'calls',log().join(','));
  const list='agentHub.workSessions('+JSON.stringify(root)+',{type:"list"})';
  const done=async n=>{
    await waitFor(list+'.then(s=>s.sessions[0]?.rounds.length==='+n+'&&s.sessions[0].rounds.at(-1)?.ended)');
    const s=await js(list);
    assert(!JSON.stringify(s).includes(native));
    const session=s.sessions[0], round=session.rounds.at(-1);
    assert.equal(round.phase,'pending',round.message);
    assert.equal(round.calls,1);
    checkLoopback?.verify(n, round);
    assert.equal(round.canReview,true);
    assert.equal(git('status','--porcelain'),'');
    return {session,round};
  };
  async function page(){
    for(let i=0;i<180;i++){
      const contents=win.contentView.children.map(c=>c.webContents).find(c=>c && !c.isDestroyed() &&
        c.getLastWebPreferences()?.javascript && c.getURL().startsWith('hub-preview:'));
      if(contents && !contents.isLoadingMainFrame())return contents;
      await wait(80);
    }
    throw Error('Missing local page');
  }
  async function projects(sessionId) {
    // The matching name must not be confused with a later project in a different folder.
    const twin=join(projectsDir,'专注花园');
    mkdirSync(twin,{recursive:true});
    for(let i=1;i<=24;i++)mkdirSync(join(projectsDir,'项目-'+i));
    const manage=q('button[title=项目管理]');
    const pane=q('[data-project-list]');
    const cards='document.querySelectorAll("[data-project-list] [data-project-key]")';
    const query=q('[data-project-list] input[type=search]');
    const narrow=q('[data-project-attention]');
    await click(manage);
    await click(q('button[title=刷新列表]'));
    await waitFor(cards+'.length===26');
    await waitFor('[...'+cards+'].filter(row=>row.innerText.includes("专注花园")).length===2');
    await waitFor('document.querySelectorAll("aside [data-project-hint]").length===2');
    const hints=await js('Array.from(document.querySelectorAll("aside [data-project-hint]"),e=>e.textContent)');
    assert.deepEqual(hints.sort(),['开发体验','projects'].sort());
    const related=dir=>'[...'+cards+'].find(row=>row.querySelector("button").title.startsWith('+JSON.stringify(dir+' · ')+'))';
    await click('('+related(twin)+').querySelector("button[title=更多操作]")');
    await click(button('置顶项目'));
    await waitFor(cards+'[0]==='+related(twin));
    await js(pane+'.scrollTop=350');
    const top=await js(pane+'.scrollTop');
    assert(top>200);
    await click('('+related(twin)+').querySelector("button")');
    await waitFor('localStorage.getItem("agent-hub-last-project")==='+JSON.stringify(twin));
    await waitFor('!'+pane);
    await click(manage);
    await waitFor(cards+'.length===26');
    assert(Math.abs(await js(pane+'.scrollTop')-top)<8);
    await js('(()=>{const e='+query+'; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(e,"专注花园");e.dispatchEvent(new Event("input",{bubbles:true}))})()');
    await waitFor(cards+'.length===2');
    await click(narrow);
    await waitFor(cards+'.length===1 && '+cards+'[0]==='+related(root));
    const history = 'Array.from(document.querySelectorAll("[aria-label=运行记录列表] > button"))';
    await waitFor(history+'.length===2');
    const records = await js(history+'.map(button=>button.innerText)');
    assert.equal(records.filter(text => text.includes('已有后续版本')).length, 1);
    assert.equal(records.filter(text => text.includes('待审阅')).length, 1);
    assert(records.every(text => text.includes('Codex') && !text.includes('worktree 并行')));
    await shot('05b-attention');
    await click(history+'.find(button=>button.innerText.includes("已有后续版本"))');
    await waitFor('document.body.innerText.includes("无法确认这是最新版本")');
    await click(button('查看改动'));
    await waitFor('Array.from(document.querySelectorAll("button")).some(b=>b.disabled&&b.innerText.includes("此记录无法采纳"))');
    await waitFor(button('丢弃'));
    assert(!await js(button('采纳全部改动')));
    await click(q('button[aria-label=关闭改动对比]'));
    await click(q('button[aria-label=关闭运行详情]'));
    report('Compare a superseded revision without offering to adopt it');
    await click(cards+'[0].querySelector("button")');
    await waitFor('!'+pane+' && localStorage.getItem("agent-hub-last-project")==='+JSON.stringify(root));
    await waitFor(q('textarea[aria-label=工作草稿]'));
    assert.equal((await js(list)).sessions[0].id,sessionId);
    assert.deepEqual(log(),['first','with-image']);
    report('Filter two matching projects to the exact pending version and preserve pin and scroll position');
  }
  async function startGarden(){
    await click(button('开启交互'));
    const current=await page();
    assert.equal(current.getLastWebPreferences().nodeIntegration,false);
    assert.equal(await current.executeJavaScript(`
      document.querySelector('[data-minutes="5"]').click();
      document.querySelector('#toggle').click();
      document.querySelector('#task').value='测试手机布局';
      document.querySelector('form').requestSubmit();
      document.querySelectorAll('li').length`),4);
    return current;
  }
  wc.once('did-finish-load',async()=>{
    try {
      if(restarted){
        const prior=JSON.parse(readFileSync(path,'utf8'));
        const t=performance.now();
        await waitFor(q('[data-follow-up]'));
        await waitFor(q('textarea[aria-label=工作草稿]')+'?.value==='+JSON.stringify(memo));
        assert.equal(git('rev-parse','HEAD'),prior.head);
        assert.equal((await js(list)).sessions[0].id,prior.id);
        assert(!await js(q('[data-onboarding-guide]')+'!==null'));
        assert(!await js(q('[data-first-task]')+'!==null'));
        await shot('07-return');
        const ms=Math.round(performance.now()-t);
        await click(button('基于当前项目继续'));
        await waitFor(q('textarea[aria-label=工作草稿]')+'?.value===""');
        await edit(follow);
        await waitFor(list+'.then(s=>s.sessions.some(r=>r.draft==='+JSON.stringify(follow)+'))');
        const current=await js(list);
        const next=current.sessions.find(s=>s.id!==prior.id);
        assert.equal(next.member.id,'codex');
        assert.equal(next.rounds.length,0);
        assert.equal(next.followUpOf.head,prior.head);
        assert.equal(current.sessions.find(s=>s.id===prior.id).draft,memo);
        assert.deepEqual(log(),['first','with-image']);
        await shot('08-fresh-draft');
        report('Restart and start the next task with the same member, no dispatch. Restored in '+ms+' ms');
      } else {
        await click(q('[data-start-sample]'));
        await waitFor(q('[data-first-task]'));
        assert.equal(await js('localStorage.getItem("agent-hub-last-project")'),root);
        const before=git('rev-parse','HEAD');
        await click(q('[data-sample-preview]'));
        await startGarden();
        await click(q('[aria-label=关闭项目预览]'));
        assert.deepEqual(log(),[]);
        report('Create a real Git garden and run the timer and list offline');
        await click(q('[aria-label=关闭示例引导]'));
        await click(q('button[aria-label=新建会话]'));
        await click('[...document.querySelectorAll("button")].find(b=>b.ariaLabel?.includes("Codex")&&b.ariaLabel.endsWith("修改副本"))');
        await edit(firstTask);
        await shot('01-ready');
        await click(button('开始工作'));
        const one=await done(1);
        const first=one.round;
        assert.equal(git('rev-parse','HEAD'),before);
        assert.deepEqual(log(),['first']);
        await shot('02-candidate');
        report('Direct work on a separate version with no extra Lead or review calls');
        await click(button('预览效果'));
        await click(button('打开候选预览'));
        const live=await startGarden();
        await live.executeJavaScript('document.querySelector("[data-theme-switch]").click()');
        assert(await live.executeJavaScript('document.body.classList.contains("night")'));
        await shot('03-theme',live);
        await live.executeJavaScript('document.querySelector("[data-theme-switch]").click()');
        await click(q('button[aria-label=手机]'));
        await wait(1500);
        assert.equal((await page()).id,live.id);
        const result=await live.executeJavaScript(`[innerWidth,document.body.classList.contains('night'),document.querySelector('[role=timer]').textContent,document.querySelector('li:last-child span').textContent]`);
        assert.equal(result[0],390);
        assert.equal(result[1],false);
        assert.match(result[2],/^04:/);
        assert.equal(result[3],'测试手机布局');
        await shot('04-phone',live);
        report('Two theme changes and phone width, same live timer and task list');
        await click(button('附到聊天'));
        await click('[...document.querySelectorAll("dialog button")].find(b=>b.innerText.includes("Codex")&&!b.disabled)');
        await waitFor(q('img[alt=本轮截图]'));
        await edit(prompt);
        await shot('05-target');
        assert.deepEqual(log(),['first']);
        await click(button('继续修改'));
        const second=(await done(2)).round;
        assert.equal(second.from,first.head);
        assert.notEqual(second.head,first.head);
        assert.equal(second.continuity,'verified');
        assert.equal(git('rev-parse','HEAD'),before);
        assert.deepEqual(log(),['first','with-image']);
        await projects(one.session.id);
        const decide=(round,action)=>js('agentHub.decideReview('+[round.id,round.head,action].map(s=>JSON.stringify(s)).join(',')+')');
        await assert.rejects(decide(first,'accept'));
        assert.equal(git('rev-parse','HEAD'),before);
        await decide(second,'accept');
        await waitFor(q('[data-follow-up]'));
        assert(!await js('[...document.querySelectorAll("button")].some(b=>b.offsetWidth&&b.innerText.trim()==="邀请协作")'));
        assert.equal(git('rev-parse','HEAD'),second.head);
        assert.match(readFileSync(join(root,'styles.css'),'utf8'),/min-height:48px/);
        await edit(memo);
        await js('document.querySelector(\'textarea[aria-label=工作草稿]\').dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",metaKey:true,bubbles:true}))');
        await waitFor(list+'.then(s=>s.sessions[0].draft==='+JSON.stringify(memo)+')');
        writeFileSync(path,JSON.stringify({id:one.session.id,head:second.head}));
        await shot('06-accepted');
        await click(q('button[title=项目管理]'));
        await waitFor(q('[data-project-attention]')+'?.ariaPressed==="true" && '+q('[data-project-list] input[type=search]')+'?.value==="专注花园"');
        await waitFor('document.body.innerText.includes("没有匹配的项目")');
        await click(q('[data-project-attention]'));
        await waitFor('document.querySelectorAll("[data-project-list] [data-project-key]").length===2');
        assert(await js('!!document.querySelector("[data-project-list] [data-project-key]:first-child [aria-label=已置顶]")'));
        report('Send the approved screenshot once, reject the obsolete version and adopt the current result');
      }
      await wait(450);
      clearTimeout(timer);
      app.quit();
    } catch(error) {
      console.error(error,log(),await js('document.body.innerText.slice(-1400)').catch(()=>null));
      await shot('failure').catch(()=>{});
      app.exit(1);
    }
  });
});
if(resources)await import(pathToFileURL(join(resources,'app/dist-electron/main.mjs')).href);
else await import('../dist-electron/main.mjs');
