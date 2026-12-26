// Isolated, offline test of the shipped preload, renderer, worktrees, review and undo.
import { app, BrowserWindow, dialog } from 'electron';
import { isolatedDesktop } from './isolatedDesktop.mjs';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';

const namedPair = process.argv.includes('--named-pair');
const split = namedPair || process.argv.includes('--split-check');
const same = process.argv.includes('--continue');
const goal = same || process.argv.includes('--goal');
const handoff = process.argv.includes('--handoff-test');
const { data, projectsDir, agents } = isolatedDesktop({ review: false });
const config = join(data, 'config.json');
writeFileSync(
  config,
  JSON.stringify({
    ...JSON.parse(readFileSync(config, 'utf8')),
    lead: 'codex',
    ...(split ? {routing:{backend:'codex', frontend:'claude'}, concurrency:2} : {}),
    enabledAgents: handoff || split ? ['codex','claude'] : ['codex'],
    reviewer: 'codex',
  }),
);
const dir = join(projectsDir, 'Ledger');
mkdirSync(dir, { recursive: true });
const git = (...args) => execFileSync('git', args, { cwd: dir });
git('init', '-b', 'main');
const html =
  '<!doctype html><meta charset="utf-8"><label>搜索<input type="search"></label><output></output><script src="search.js"></script><script src="view.js"></script>';
const view =
  "const input=document.querySelector('input'), output=document.querySelector('output'); const draw=()=>output.textContent=filter(['咖啡','午餐'],input.value).join(','); draw();";
writeFileSync(join(dir, 'index.html'), html);
writeFileSync(join(dir, 'search.js'), 'function filter(rows,q){return rows}');
writeFileSync(join(dir, 'view.js'), view);
git('add', '-A');
git('commit', '-m', 'broken ledger');
const plan = {
  goal: '让记账应用的明细随搜索内容更新',
  summary: '先修正筛选，再连接页面输入事件。',
  tasks: [
    {
      id: 'filter',
      title: '筛选账单',
      type: 'backend',
      agent: 'codex',
      instructions: '修改 search.js 实现本地筛选。',
      dependsOn: [],
      acceptance: '按关键字筛选结果',
    },
    {
      id: 'view',
      title: '同步搜索结果',
      type: 'frontend',
      agent: 'codex',
      instructions: '修改 view.js，在输入时重新渲染。',
      dependsOn: ['filter'],
      acceptance: '搜索午餐后不再显示咖啡',
    },
  ],
};
const calls = join(data, 'calls');
if (split) {
  plan.summary='两个独立模块共用只读的页面接口，最后联调。';
  for (const t of plan.tasks) {
    t.agent=namedPair ? (t.id==='filter'?'codex':'claude') : null;
    t.dependsOn=[];
    t.instructions='参考 index.html 并'+t.instructions;
  }
  if (!namedPair) plan.tasks.push({id:'verify',type:'testing',title:'核对最终搜索效果',agent:null,dependsOn:['filter','view'],
    instructions:'只读验证。检查搜索午餐后的真实页面。',acceptance:'仅显示午餐。'});
  function renderWorker(path) {
    const fs=require('node:fs');
    const args=process.argv.slice(2);
    if(args[0]==='--version')return console.log('2.1.0 (Claude Code)');
    if(args[0]==='auth')return console.log(JSON.stringify({loggedIn:true}));
    fs.appendFileSync(path,process.cwd()+'\n');
    if(fs.readFileSync('search.js','utf8').includes('rows.filter'))process.exit(5);
    fs.appendFileSync('view.js',"\ninput.addEventListener('input',draw);");
    console.log(JSON.stringify({type:'result',subtype:'success',result:'已独立接入事件',session_id:require('node:crypto').randomUUID(),
      usage:{input_tokens:18,output_tokens:8}}));
  }
  writeFileSync(agents.claude.bin,'#!/usr/bin/env node\n('+renderWorker.toString()+')('+JSON.stringify(calls)+')\n',{mode:0o755});
}
if (handoff) {
  writeFileSync(agents.claude.bin, '#!/bin/sh\ncase "$1" in\n --version) echo "2.1.0 (Claude Code)" ;;\n auth) echo \'{"loggedIn":true}\' ;;\n *) echo unexpected >> "' + calls + '"; exit 1 ;;\nesac\n', {mode:0o755});
}
function fixture(plan, calls, handoff) {
  const fs = require('node:fs');
  const args = process.argv.slice(2);
  if (args[0] === '--version') {
    console.log('codex-cli 0.179.0');
    return;
  }
  if (args[0] === 'login') {
    console.log('Logged in with fixture');
    return;
  }
  if (args[0] !== 'exec') process.exit(3);
  const readonly = args.includes('read-only');
  const input = args.at(-1) === '-' ? fs.readFileSync(0, 'utf8') : args.at(-1);
  const out = args[args.indexOf('-o') + 1];
  fs.appendFileSync(calls, process.cwd() + '\n');
  console.log(JSON.stringify({ type: 'thread.started', thread_id: args.includes('resume') ? args.find(a=>/^[\da-f-]{36}$/.test(a)) : require('node:crypto').randomUUID() }));
  if (readonly) fs.writeFileSync(out, JSON.stringify({ reply: '我建议两步完成，第二项沿用第一项的筛选逻辑。', plan }));
  else if (handoff) { console.error('fixture failed'); process.exit(4); }
  else if (input.includes('在输入时重新渲染')) {
    if (!fs.readFileSync('search.js', 'utf8').includes('rows.filter')) process.exit(4);
    fs.appendFileSync('view.js', "\ninput.addEventListener('input',draw);");
    fs.writeFileSync(out, '已接入搜索事件。');
  } else {
    if (!input.includes('实现本地筛选')) process.exit(5);
    fs.writeFileSync('search.js', 'function filter(rows,q){return rows.filter(x=>x.includes(q))}');
    fs.writeFileSync(out, '已实现按文字筛选。');
  }
  console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: args.includes('resume')?36:18, output_tokens: args.includes('resume')?16:8 } }));
}
writeFileSync(
  agents.codex.bin,
  '#!/usr/bin/env node\n(' + fixture.toString() + ')(' + JSON.stringify(plan) + ',' + JSON.stringify(calls) + ',' + handoff + ')\n',
  { mode: 0o755 },
);
async function search() {
  const test = new BrowserWindow({
    show: false,
    webPreferences: { sandbox: true, nodeIntegration: false, contextIsolation: true },
  });
  try {
    await test.loadFile(join(dir, 'index.html'));
    return await test.webContents.executeJavaScript(
      "(()=>{const el=document.querySelector('input');el.value='午餐';el.dispatchEvent(new Event('input'));return document.querySelector('output').textContent})()",
    );
  } finally {
    test.destroy();
  }
}
let approved = 0;
let reminders = 0;
dialog.showMessageBox = async (...args) => {
  const { buttons, message, detail } = args.at(-1);
  if (buttons[1] === '仅继续一次') {
    assert.match(detail, /26 Token/);
    reminders++;
    return {response:1};
  }
  if (buttons[1] === '授权并开始') {
    assert.ok(detail.includes('搜索午餐') && detail.includes(namedPair?'两项独立工作':split?'组合验收清单':goal?'持续开发':'第二位成员'));
    if(namedPair)assert.ok(detail.includes('完成后尝试组合并检查')&&!detail.includes('组合验收清单'));
    else if(split)assert.ok(detail.includes(plan.tasks[2].instructions)&&detail.includes(plan.tasks[2].acceptance));
    approved++;
    return { response: 1 };
  }
  if (buttons[1] === '允许这一次') return { response: 1 };
  if (['采纳改动', '撤销改动'].includes(buttons[0])) return { response: 0 };
  throw Error('Unexpected confirmation ' + message);
};
const timer = setTimeout(() => app.exit(1), 120000);
app.once('browser-window-created', (_, win) => {
  const js = (code) => win.webContents.executeJavaScript(code);
  async function until(code) {
    for (let i = 0; i < 1000; i++) {
      if (await js(code)) return;
      await wait(40);
    }
    throw Error('Timeout ' + code);
  }
  async function click(label) {
    const query =
      '[...document.querySelectorAll("button")].find(b=>!b.disabled&&b.offsetWidth&&b.innerText.trim()===' +
      JSON.stringify(label) +
      ')';
    await until('!!' + query);
    await js(query + '.click()');
  }
  async function capture(name) {
    if (!process.argv[2] || process.argv[2].startsWith('--')) return;
    mkdirSync(process.argv[2], { recursive: true });
    await js("document.querySelector('[data-coordination]')?.scrollIntoView({block:'start'})");
    await wait(380);
    const image = await win.webContents.capturePage();
    assert.ok(!image.isEmpty());
    writeFileSync(join(process.argv[2], name + '.png'), image.toPNG());
  }
  win.webContents.once('did-finish-load', async () => {
    try {
      await until("!!document.querySelector('[data-session-dock]')");
      win.setSize(980, 640);
      win.showInactive();
      const before = await search();
      const defaults=await js("agentHub.leadSkills()");
      assert.deepEqual(defaults,{disabled:[],preference:''});
      await js("agentHub.leadSkills({disabled:['memory'],preference:'Brief.'})");
      assert.equal((await js("agentHub.leadSkills()")).preference,"Brief.");
      await js("agentHub.leadSkills({disabled:[],preference:''})");
      assert.equal(before, '咖啡,午餐');
      const scope = 'agentHub.getOpenWorkspaces().then(all=>all.find(s=>s.path===' + JSON.stringify(dir) + '))';
      const cid = await js(scope + '.then(s=>s.conversationId)');
      if (process.argv.includes('--local-route')) {
        const text = '修复 search.js 的账单查询，保持原有页面兼容。新增 4 项测试并运行 npm test。';
        await js('agentHub.chat('+JSON.stringify(dir)+','+JSON.stringify(text)+',undefined,'+JSON.stringify(cid)+')');
        await until("document.body.innerText.includes('本地推荐')");
        assert.equal(existsSync(calls), false);
        await click('核对分工与授权');
        await until("document.body.innerText.includes('核对授权')");
        await click('核对授权');
        await until("document.body.innerText.includes('按此计划协调')");
        assert.equal(approved,0);
        assert.equal(await js(scope+".then(s=>s.messages.at(-1).plan.tasks[0].acceptance)"),"新增 4 项测试并运行 npm test。");
        assert.ok(await js("document.body.innerText.includes('新增 4 项测试并运行 npm test。')"));
        await capture('local-approval');
        await click('取消');
        await until("document.body.innerText.includes('核对授权')");
        await click('返回原计划');
        await click('恢复原需求到草稿');
        await until("[...document.querySelectorAll('textarea')].some(t=>t.value==="+JSON.stringify(text)+")");
        await js("document.querySelector('input[type=radio][value=deep]').click()");
        await until('agentHub.getUsage('+JSON.stringify(dir)+').then(r=>r.settings.leadMode==="deep")');
        assert.equal((await js('agentHub.getUsage('+JSON.stringify(dir)+')')).records.length,0);
        assert.equal(existsSync(calls), false);
        console.log('PASS local routing, preflight, draft restore and project preference with zero calls');
        clearTimeout(timer);
        app.exit(0);
        return;
      }
      await js('agentHub.chat(' + JSON.stringify(dir) + ',"修复搜索明细",undefined,' + JSON.stringify(cid) + ')');
      await click('交给 Lead 协调');
      await until("document.body.innerText.includes('核对授权')");
      const picker="document.querySelector('[data-strategy] select')";
      await until('!!'+picker);
      assert.equal(await js(picker+'.value'),split?'parallel':'continue');
      if(split){
        const checklist="!!document.querySelector('[data-join-check]')";
        assert.equal(await js(checklist),!namedPair);
        await capture('split-plan');
        await click('调整分工');
        await until(`!![...document.querySelectorAll('input[type=checkbox]')].find(e=>e.disabled===${!namedPair}&&e.checked&&e.parentNode.innerText.includes('组合两个候选'))`);
        await click('返回计划');
        await click('核对授权');
        await until("document.body.innerText.includes('按此计划协调')");
        await capture('split-confirm');
        await click('按此计划协调');
        await until(scope+'.then(s=>!!s.messages.at(-1).coordinationId)');
        const last=await js(scope+'.then(s=>s.messages.at(-1))');
        const status='agentHub.coordinate(...'+JSON.stringify([dir,cid,last.id,{type:'status',id:last.coordinationId}])+')';
        await until(status+'.then(r=>!!r.ended)');
        const rec=await js(status);
        assert.equal(rec.phase,'completed',JSON.stringify(rec));
        assert.equal(rec.grant.joinCheck?.taskId,namedPair?undefined:'verify');
        assert.equal(rec.grant.strategy,'parallel');
        assert.deepEqual(rec.grant.tasks.map(t=>t.member),['codex','claude']);
        assert.equal(approved,1);
        assert.equal(rec.usage.calls,3);
        assert.equal(rec.usage.planningCalls,1);
        assert.equal(rec.usage.rows.filter(row=>row.stage==='execution'&&row.promptChars>0).length,2);
        assert.equal(rec.combination.phase,'pending');
        assert.equal(await search(),before);
        await until("document.body.innerText.includes('协调结束')");
        assert.equal(await js(checklist),!namedPair);
        await capture('split-result');
        const decide=action=>js('agentHub.decideReview(...'+JSON.stringify([rec.combination.id,rec.combination.head,action])+')');
        await decide('accept');
        assert.equal(await search(),'午餐');
        await decide('undo');
        assert.equal(await search(),before);
        console.log('PASS',namedPair?'named Lead pair':'split with original checklist','in two native checkouts, shared usage, actual render, adoption and undo');
        clearTimeout(timer);
        app.exit(0);
        return;
      }
      if (!same) await js("(()=>{const s="+picker+";s.value='manual';s.dispatchEvent(new Event('change',{bubbles:true}))})()");
      if (goal) {
        if (!same) await js("document.querySelector('[data-goal-options] input[type=checkbox]').click()");
        await click('逐步确认');
      }
      await click('调整分工');
      await until("!!document.querySelector('input[aria-label=\"本次委托 Token 提醒\"]')");
      // Exercise the real input, renderer, preload and approval boundary.
      await js("(()=>{const el=document.querySelector('input[aria-label=\"本次委托 Token 提醒\"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,'25'); el.dispatchEvent(new Event('input',{bubbles:true}));})()");
      await click('返回计划');
      await until("document.body.innerText.includes('25 Token 提醒')");
      await capture('plan');
      await click('核对授权');
      await click('按此计划协调');
      await until(scope + '.then(s=>!!s.messages.at(-1).coordinationId)');
      const last = await js(scope + '.then(s=>s.messages.at(-1))');
      const id = last.coordinationId;
      const status = 'agentHub.coordinate(...' + JSON.stringify([dir, cid, last.id, { type: 'status', id }]) + ')';
      if(goal){
        await until(status + '.then(r=>!!r.progress?.canResume || !!r.ended)');
        const boundary=await js(status);
        assert.equal(boundary.progress.state,'waiting',JSON.stringify(boundary));
        assert.equal(boundary.calls,1);
        const items="agentHub.goalInbox({type:'list'}).then(s=>s.items)";
        assert.equal((await js(items))[0].kind,'decision');
        await js("document.querySelector('button[aria-label=\"待处理中心\"]').click()");
        await until("document.body.innerText.includes('打开只定位到目标')");
        await capture('waiting');
        await js("Array.from(document.querySelectorAll('button')).find(b=>b.innerText.includes('Ledger · 同步搜索结果')).click()");
        assert.equal((await js(status)).calls,1);
        await click('继续推进');
        await click('确认继续推进');
      }
      await until(status + '.then(r=>!!r.ended)');
      const record = await js(status);
      if (handoff) {
        assert.equal(record.phase,'failed',JSON.stringify(record));
        const offer=record.advice.offers.find(o=>o.taskId==='filter');
        assert.ok(offer?.members.some(m=>m.id==='claude'));
        await until("document.body.innerText.includes('调整分工草稿')");
        await click('调整分工草稿');
        const select="document.querySelector('select[aria-label=\"接收成员\"]')";
        await until('!!'+select);
        await js("(()=>{const el="+select+";el.value='claude';el.dispatchEvent(new Event('change',{bubbles:true}))})()");
        await until("document.body.innerText.includes('确认生成独立草稿')");
        await click('确认生成独立草稿');
        await until("document.body.innerText.includes('打开独立草稿')");
        const fresh=await js(status);
        const receipt=fresh.tasks[0].reassigned;
        assert.equal(receipt.member,'claude');
        const request={type:'list'};
        const state=await js('agentHub.workSessions(...'+JSON.stringify([dir,request])+')');
        const draft=state.sessions.find(s=>s.id===receipt.sessionId);
        assert.equal(draft.draft,offer.text);
        assert.equal(draft.rounds.length,0);
        assert.equal(readFileSync(calls,'utf8').trim().split('\n').length,2);
        assert.equal(fresh.calls,1);
        assert.equal(approved,1);
        assert.equal(await search(), before);
        await capture('handoff');
        console.log('PASS failed turn, confirmed reassignment through preload, independent draft, zero dispatch');
        clearTimeout(timer);
        app.exit(0);
        return;
      }
      assert.equal(record.phase, 'completed', JSON.stringify(record));
      if(same) {
        assert.equal(record.grant.strategy,'continue');
        assert.equal(record.tasks[0].sessionId,record.tasks[1].sessionId);
        assert.equal(record.usage.calls,3);
        assert.equal(record.usage.tokens,78);
        assert.equal(record.usage.planningCalls,1);
        const paths=readFileSync(calls,'utf8').trim().split('\n');
        assert.equal(paths[1],paths[2]);
      }
      assert.equal(record.calls, 2);
      assert.equal(approved, 1);
      assert.equal(reminders, 1);
      assert.equal(record.grant.tokenAlert, 25);
      assert.equal(record.reportedTokens, 52);
      const usage = 'agentHub.getUsage(' + JSON.stringify(dir) + ')';
      const ledger = await js(usage);
      const rows = ledger.records.filter(r => r.grantId === id);
      assert.equal(rows.length, 2);
      assert.ok(rows.every(r => r.tokens === 26 && r.contextChars.prompt > 0 && r.tokenUsage.input === 18));
      if (goal) {
        assert.equal(record.progress.state,'review');
        assert.deepEqual(record.tasks.map(t => t.round.goalStage), [{ id, index: 0 }, { id, index: 1 }]);
        assert.deepEqual(record.progress.done,['filter','view']);
        assert.equal(record.tasks[1].round.from,record.tasks[0].round.head);
        assert.equal(record.combination,undefined);
        const items="agentHub.goalInbox({type:'list'}).then(s=>s.items)";
        assert.equal((await js(items))[0].kind,'review');
        const candidate=record.tasks[1].round;
        const decide=action=>js('agentHub.decideReview(...'+JSON.stringify([candidate.id,candidate.head,action])+')');
        await until("document.body.innerText.includes('规划下一步')");
        await capture('review');
        await click('规划下一步');
        await until("[...document.querySelectorAll('textarea')].some(t=>t.value.includes('筛选账单')&&t.value.includes('同步搜索结果'))");
        assert.equal(readFileSync(calls,'utf8').trim().split('\n').length,3);
        assert.equal(await search(),before);
        await decide('accept');
        const accepted=await js(status);
        assert.equal(accepted.tasks.at(-1).round.phase,'published');
        assert.ok(accepted.tasks.at(-1).round.canReview);
        assert.ok(!accepted.advice.signals.some(s=>s.kind==='review'));
        assert.deepEqual(await js(items),[]);
        assert.equal(await search(),'午餐');
        await decide('undo');
        assert.equal(await search(),before);
        assert.equal(readFileSync(calls,'utf8').trim().split('\n').length,3);
        console.log('PASS continuous goal, real inbox navigation and explicit consent, token alert, acceptance and undo');
        clearTimeout(timer);
        app.exit(0);
        return;
      }
      const member = record.tasks[1];
      const again = {type:'recheck', projectKey:record.grant.projectKey, id:member.sessionId, candidateId:member.round.id,head:member.round.head};
      const sessions = await js('agentHub.workSessions(...'+JSON.stringify([dir,again])+')');
      const rechecked = sessions.sessions.find(s => s.id===member.sessionId).rounds.at(-1);
      assert.equal(rechecked.recheck.head, member.round.head);
      assert.equal((await js(usage)).records.length,ledger.records.length);
      assert.equal(record.tasks[1].round.from, record.tasks[0].round.head);
      const combo = record.combination;
      assert.equal(combo.phase, 'pending');
      assert.deepEqual(record.tasks.map(t=>t.evidence), ['current','current']);
      assert.equal(record.advice.strategy, 'sequence');
      assert.deepEqual(record.advice.criteria.map(c=>c.acceptance), ['按关键字筛选结果','搜索午餐后不再显示咖啡']);
      assert.deepEqual(record.advice.criteria.map(c=>c.head), [combo.head,combo.head]);
      assert.equal(record.advice.signals[0].kind,'review');
      assert.ok(!record.advice.signals.some(s=>s.kind==='budget'));
      await until("!!document.querySelector('[data-criteria]')");
      await js("document.querySelector('[data-criteria]').open=true");
      assert.equal(await search(), before);
      assert.ok(!JSON.stringify(record).includes('thread_id'));
      await until("document.body.innerText.includes('协调结束')");
      await js("document.querySelector('button[title^=切换到][title$=模式]').click()");
      win.setSize(1260, 840);
      await capture('result');
      const decide = (action) => js('agentHub.decideReview(...' + JSON.stringify([combo.id, combo.head, action]) + ')');
      await decide('accept');
      assert.equal(await search(), '午餐');
      const applied=await js(status);
      assert.equal(applied.combination.phase,'published');
      assert.ok(!applied.combination.stale);
      assert.ok(!applied.advice.signals.some(s=>s.kind==='review'));
      await decide('undo');
      assert.equal(await search(), before);
      const undone=await js(status);
      assert.ok(undone.advice.signals.some(s=>s.kind==='stale'));
      assert.ok(!undone.advice.criteria.some(c=>c.head===combo.head && c.state==='checksPassed'));
      assert.ok(existsSync(calls));
      const log = readFileSync(calls, 'utf8').trim().split('\n');
      assert.equal(log.length, 3);
      assert.equal(new Set(log).size, 3);
      console.log(
        'PASS ledger before, two native worktrees, dependent version, review, search and undo',
        record.calls,
        record.tasks.map((t) => t.round.tokens),
      );
      clearTimeout(timer);
      app.exit(0);
    } catch (error) {
      console.error(error, await js('document.body.innerText.slice(-1700)').catch(() => null));
      app.exit(1);
    }
  });
});
await import('../dist-electron/main.mjs');
