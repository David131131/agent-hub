import { editorActions } from './editorActions.mjs';
// Exercise the production renderer, bridge, permissions, CLI adapter and review path offline.
import { fileURLToPath } from 'node:url';
import { app, dialog } from 'electron';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { isolatedDesktop } from './isolatedDesktop.mjs';

const live = process.platform === 'darwin' && process.argv.includes('--live');
const recovery = process.argv.includes('--recovery');
const { data, projectsDir, agents } = isolatedDesktop({ review: false });
const editorMode = live && process.argv.includes('--editor');
if (editorMode) writeFileSync(join(data, 'observe-editor'), 'true');
const config = join(data, 'config.json');
writeFileSync(
  config,
  JSON.stringify({
    ...JSON.parse(readFileSync(config, 'utf8')),
    lead: 'codex',
    reviewer: 'codex',
    enabledAgents: recovery ? ['codex','gemini'] : ['codex'],
  }),
);
const dir = join(projectsDir, 'Ledger');
mkdirSync(dir, { recursive: true });
const git = (...args) => execFileSync('git', args, { cwd: dir });
git('init', '-b', 'main');
writeFileSync(join(dir, 'README.md'), '# Ledger\n');
const ready = join(data, 'test-ready');
if (recovery) {
  writeFileSync(agents.gemini.bin, `#!/bin/sh
case "$1" in
  --version) echo "agy 1.6.3"; exit 0 ;;
  login) exit 0 ;;
  usage|models) echo "$1" >> "$AGENT_HUB_HOME/metadata"; exit 1 ;;
  -p) echo review >> "$AGENT_HUB_HOME/discussions"
      echo '{"response":"请保留原来的收支明细。","status":"success","conversation_id":"fixture-consultation"}'; exit 0 ;;
  *) echo "unexpected $1" >> "$AGENT_HUB_HOME/calls"; exit 1 ;;
esac
`, {mode:0o755});
  writeFileSync(join(dir, 'package.json'), JSON.stringify({scripts:{test:'node check.cjs'}}));
  writeFileSync(join(dir,'check.cjs'), "process.exit(require('node:fs').existsSync("+JSON.stringify(ready)+") ? 0 : 1)");
}
git('add', '-A');
git('commit', '-m', 'initial');
const native = '0197ea63-4dc7-7b61-9480-f1370d996a80';
const calls = join(data, 'calls');
const fixture = fileURLToPath(new URL('./steerFixture.cjs', import.meta.url));
writeFileSync(
  agents.codex.bin,
  `#!/bin/sh
case "$1" in
 --version) echo 'codex-cli 0.179.0'; exit 0 ;;
 login) echo 'Logged in with fixture'; exit 0 ;;
 app-server) exec node "${fixture}" ;;
 exec) ;;
 *) exit 1 ;;
esac
echo "$PWD" >> "$AGENT_HUB_HOME/calls"
echo '{"type":"thread.started","thread_id":"${native}"}'
case "$*" in
 *"resume ${native}"*)
  [ -f summary.md ] || exit 2
  echo '净收入 = 本月收入 - 本月支出' > balance.md
  summary='已在上次成果上补充净收入计算说明。' ;;
 *)
  [ ! -f summary.md ] || exit 3
  echo '# 每月收支汇总' > summary.md
  summary='已添加每月收支汇总说明。' ;;
esac
while [ "$1" != "-o" ] && [ "$#" -gt 0 ]; do shift; done
echo "$summary" > "$2"
echo '{"type":"turn.completed","usage":{"input_tokens":18,"output_tokens":8}}'
`,
  { mode: 0o755 },
);
const approvals = [];
dialog.showMessageBox = async (...args) => {
  const { buttons, message } = args.at(-1);
  approvals.push(message);
  if (recovery && buttons[1] === '本次全部允许') return { response: 1 };
  if (buttons[1] === '确认执行' || buttons[1] === '允许这一次') return { response: 1 };
  if (buttons[0] === '采纳改动' || buttons[0] === '撤销改动') return { response: 0 };
  throw Error('Unexpected confirmation ' + message);
};
const timer = setTimeout(() => app.exit(1), 90000);
app.once('browser-window-created', (_, win) => {
  const js = (code) => win.webContents.executeJavaScript(code);
  const until = async (condition) => {
    for (let i = 0; i < 750; i++) {
      if (await js(condition)) return;
      await wait(30);
    }
    throw Error('Timeout ' + condition);
  };
  const click = async (label) => {
    const query =
      '[...document.querySelectorAll("button")].find(b=>!b.disabled && b.offsetWidth && b.innerText.trim()===' +
      JSON.stringify(label) +
      ')';
    await until('Boolean(' + query + ')');
    await js(query + '.click()');
  };
  const input = async (value, selector = 'textarea[aria-label=工作草稿]') => {
    await until('!!document.querySelector(' + JSON.stringify(selector) + ')');
    await js(`(()=>{const el=document.querySelector(${JSON.stringify(selector)});
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(el,${JSON.stringify(value)});
      el.dispatchEvent(new Event('input',{bubbles:true}))})()`);
  };
  const capture = async (name, theme) => {
    const folder = process.argv[2]?.startsWith('--') ? undefined : process.argv[2];
    if (!folder) return;
    mkdirSync(folder, { recursive: true });
    if ((await js('document.documentElement.dataset.theme')) !== theme) {
      await js("document.querySelector('button[title^=切换到][title$=模式]').click()");
      await until('document.documentElement.dataset.theme===' + JSON.stringify(theme));
    }
    await wait(300);
    const shot = await win.webContents.capturePage();
    assert.ok(!shot.isEmpty());
    writeFileSync(join(folder, name + '.png'), shot.toPNG());
  };
  const visible = (text) => 'document.body.innerText.includes(' + JSON.stringify(text) + ')';
  win.webContents.once('did-finish-load', async () => {
    try {
      await until("!!document.querySelector('button[aria-label=新建会话]')");
      await js('window.fixtureDir=' + JSON.stringify(dir));

      win.setSize(980, 640);
      win.showInactive();
      await js("document.querySelector('button[aria-label=新建会话]').click()");
      const switchTo=async kind=>{
        const selector='[data-session-dock] button[aria-label^="切换到'+kind+' · "]';
        await until('!!document.querySelector('+JSON.stringify(selector)+')');
        await js('document.querySelector('+JSON.stringify(selector)+').click()');
      };
      const pick = "[...document.querySelectorAll('button')].find(b=>!b.disabled&&b.ariaLabel?.includes('Codex')&&b.ariaLabel.endsWith('修改副本'))";
      await until('!!' + pick);
      await js(pick + '.click()');
      const list = "agentHub.workSessions(fixtureDir,{type:'list'})";
      const rounds = () => js(list + '.then(s=>s.sessions[0].rounds)');
      const done = async (n) => {
        await until(list + '.then(s=>s.sessions[0].rounds.length===' + n + ' && !!s.sessions[0].rounds.at(-1)?.ended)');
        const result = await rounds();
        assert.ok(!JSON.stringify(result).includes(native));
        const latest = result.at(-1);
        assert.equal(latest.phase, 'pending', latest.message);
        assert.equal(latest.calls, live && n === 1 ? 2 : 1);
        assert.deepEqual(await js('agentHub.currentWork()'), {});
        return latest;
      };
      await input('给记账项目加一份每月收支汇总说明');
      if (live) {
        await js("document.querySelector('button[aria-label=项目文件]').click()");
        await editorActions(win.webContents).selectIntoDraft('README.md');
        await until("document.querySelector('textarea[aria-label=工作草稿]').value.includes('# Ledger')");
        assert.ok(!existsSync(calls));
        console.log('PASS project source selection appends to draft, no dispatch');
        await until(visible('本轮允许实时补充'));
        await js(
          "[...document.querySelectorAll('label')].find(l=>l.innerText.includes('本轮允许实时补充')).querySelector('input').click()",
        );
      }
      await click('开始工作');
      if (live) {
        await until(visible('补充本轮'));
        if (editorMode) {
          const ui = editorActions(win.webContents);
          await ui.button('项目文件');
          await ui.button('工作副本文件活动');
          await ui.click('[data-editor-activity] button[title="summary.md"]');
          await ui.until("document.querySelector('.cm-content')?.textContent.includes('工作中的汇总')");
          assert.equal(await js("document.querySelector('.cm-content').contentEditable"),'false');
          assert.equal(existsSync(join(dir,'summary.md')),false);
          await capture('editor-live','light');
          await ui.button('收起编辑器');
          console.log('PASS native session recent file names and read-only in-progress content');
        }
        await input('加上预算对照表');
        await click('补充本轮');
        await until(visible('本轮已收到'));
        assert.equal(approvals.filter((t) => t.includes('正在执行的这一轮')).length, 1);
      }
      const first = await done(1);
      if (recovery) {
        assert.equal(first.verification, 'failed');
        await until("!![...document.querySelectorAll('summary')].find(s=>s.innerText.includes('检查选项'))");
        await js("[...document.querySelectorAll('summary')].find(s=>s.innerText.includes('检查选项')).click()");
        await click('请其他成员复核');
        await until('document.querySelector("select[aria-label=选择复核成员]")?.options.length===2');
        const select = async label => js(`(()=>{
          const s=document.querySelector('select[aria-label=${label}]');
          s.selectedIndex=1;s.dispatchEvent(new Event('change',{bubbles:true}));
        })()`);
        await select('选择复核成员');
        await js('document.querySelector("dialog summary").click()');
        await select('选择变更文件');
        await click('读取差异');
        await until('!!document.querySelector("textarea[aria-label=文件差异原文]")');
        await js(`(()=>{
          const p=document.querySelector('textarea[aria-label=文件差异原文]');
          p.focus(); p.setSelectionRange(p.value.indexOf('+#'),p.value.length);
          p.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));
        })()`);
        await click('加入所选差异');
        await click('预览复核材料');
        await until('!!document.querySelector("dialog pre")');
        const preview=await js('document.querySelector("dialog pre").textContent');
        assert.ok(preview.includes('+# 每月收支汇总') && preview.includes(first.head) && !preview.includes('diff --git'));
        await capture('excerpt-light','light');
        await click('创建独立咨询草稿');
        await until('document.querySelector("textarea[aria-label=独立咨询草稿]")?.value==='+JSON.stringify(preview));
        const topics=await js("agentHub.consultations(fixtureDir,{type:'list'}).then(s=>s.topics)");
        assert.equal(topics[0].member.id,'gemini');
        assert.equal(topics[0].messages.length,0);
        assert.equal(topics[0].draft,preview);
        console.log('PASS selected Git hunk → exact Gemini draft via production bridge, no send');
        assert.equal(topics[0].reviewSource.candidateId, first.id);
        assert.equal(topics[0].reviewSource.head, first.head);
        await switchTo('工作');
        await input('原有工作草稿');
        await switchTo('单独讨论');
        const send = "[...document.querySelectorAll('button')].find(b=>!b.disabled&&b.innerText.trim().startsWith('发送给 Gemini'))";
        await until('!!('+send+')');
        await js('('+send+').click()');
        await click('带回复核意见');
        await click('选取全文');
        const back = "[...document.querySelectorAll('dialog button')].find(b=>!b.disabled&&b.innerText.trim().startsWith('带回 Codex'))";
        await until('!!('+back+')');
        await capture('review-return-light','light');
        await js('('+back+').click()');
        await until("document.querySelector('textarea[aria-label=工作草稿]')?.value.includes('请保留原来的收支明细。')");
        const text=await js("document.querySelector('textarea[aria-label=工作草稿]').value");
        assert.ok(text.startsWith('原有工作草稿'));
        assert.equal(text.split('请保留原来的收支明细。').length,2);
        assert.equal((await js(list)).sessions[0].draft,text);
        assert.equal(readFileSync(join(data,'discussions'),'utf8').trim(),'review');
        assert.equal((await rounds()).length,1);
        await capture('returned-dark','dark');
        console.log('PASS one offline review → existing original draft, no new work round');
        writeFileSync(ready,'ready');
        await until("!![...document.querySelectorAll('summary')].find(s=>s.innerText.includes('检查选项'))");
        await js("[...document.querySelectorAll('summary')].find(s=>s.innerText.includes('检查选项')&&!s.parentElement.open)?.click()");
        await click('重新检查候选');
        await until(visible('复验已通过'));
        await capture('comparison-dark','dark');
        await until(`(()=>{
          const el=document.querySelector('[data-check-comparison]');
          if (!el) return false;
          const r=el.getBoundingClientRect();
          return document.elementFromPoint(r.left+12,r.top+10)?.closest('[data-check-comparison]')===el;
        })()`);
        await until("!![...document.querySelectorAll('summary')].find(s=>s.innerText.includes('检查选项'))");
        await js("[...document.querySelectorAll('summary')].find(s=>s.innerText.includes('检查选项')&&!s.parentElement.open)?.click()");
        await click('按原计划重新验收');
        await until(list+'.then(s=>s.sessions[0].rounds.length===2)');
        const [old,fresh]=await rounds();
        assert.equal(old.verification,'failed');
        assert.equal(fresh.revalidatedFrom,first.id);
        assert.equal(fresh.head,first.head);
        assert.equal(fresh.phase,'pending');
        assert.equal(fresh.calls,0);
        assert.equal(fresh.verification,'passed');
        const metadata = join(data, 'metadata');
        if (existsSync(metadata)) console.log('Offline CLI metadata queries', readFileSync(metadata,'utf8').trim().split('\n'));
        const runs = readFileSync(calls,'utf8').trim().split('\n');
        assert.equal(runs.length,1,runs.join(' '));
        assert.ok(!existsSync(join(dir,'summary.md')));
        await until(`document.querySelector('[data-inline-candidate="${fresh.id}"] article')?.innerText.includes('每月收支汇总')`);
        const decide = action => js('agentHub.decideReview(' + [fresh.id,fresh.head,action].map(v=>JSON.stringify(v)).join(',') + ')');
        await decide('accept');
        await until(visible('已采纳到项目'));
        assert.ok(existsSync(join(dir,'summary.md')));
        await until("document.querySelector('[data-inline-result]')?.innerText.includes('交付快照')");
        assert.ok(!await js(visible('继续修改候选')) && !await js(visible('预览候选')));
        await capture('accepted-light','light');
        await decide('undo');
        assert.ok(!existsSync(join(dir,'summary.md')));
        await until(list + ".then(s=>s.sessions[0].rounds.at(-1)?.phase==='reverted')");
        await until("!document.querySelector('[data-inline-result]')");
        await wait(450);
        console.log('PASS local failure → diagnostic → exact retry → separate review → accept → undo, one mock worker call');
        clearTimeout(timer);
        app.exit(0);
        return;
      }
      if (live) {
        assert.equal(first.guidance[0].status, 'received');
        assert.equal(first.canSteer, undefined);
        assert.equal(first.tokens, 26);
        assert.equal(await js(list + '.then(s=>s.sessions[0].title)'), '给记账项目加一份每月收支汇总说明');
        assert.equal(await js(list + '.then(s=>s.sessions[0].draft)'), '');
        await until("!!document.querySelector('[data-inline-candidate]')");
        await js("document.querySelector('[data-inline-candidate]').scrollIntoView({block:'center'})");
        await until("!!document.querySelector('[data-inline-result] article')");
        assert.ok(await js("document.querySelector('[data-inline-result]').innerText.includes('预算对照表')"));
        console.log('PASS live guidance, receipt, accounting and actual candidate in chat');
      }
      assert.equal(first.continuity, 'new');
      await until(visible('已添加每月收支汇总说明'));
      if (live) {
        win.setSize(1410, 900);
        await wait(200);
        await js("document.querySelector('[data-inline-result]').scrollIntoView({block:'center'})");
        await capture('workspace-light', 'light');
        await capture('workspace-dark', 'dark');
        if (editorMode) {
          const ui=editorActions(win.webContents);
          await ui.button('项目文件');
          await ui.button('候选改动');
          await ui.click('[data-editor-activity] button[title="summary.md"]');
          await ui.until("document.querySelectorAll('.cm-mergeView .cm-content').length===2");
          const sides=await js('[...document.querySelectorAll(".cm-mergeView .cm-content")].map(n=>n.textContent)');
          assert.ok(!sides[0] && sides[1].includes('预算对照表'));
          assert.ok(await js("!!document.querySelector('[data-compare]')?.innerText.includes('无此文件')"));
          assert.ok(await js("[...document.querySelectorAll('.cm-mergeView .cm-content')].every(n=>n.contentEditable==='false')"));
          const source = {dir,projectKey:await js(list+".then(s=>s.projectKey)"),candidate:{runId:first.id,head:first.head}};
          const command = value=>js('agentHub.editor('+JSON.stringify(value)+')');
          const change = await command({type:'read',source,path:'summary.md'});
          assert.ok(change.ok && change.file.text.includes('预算对照表'));
          await assert.rejects(command({type:'save',source,input:{path:'summary.md',revision:change.file.revision,text:'never'}}));
          assert.equal((await command({type:'read',source:{...source,candidate:{...source.candidate,head:'a'.repeat(40)}},path:'summary.md'})).error,'stale');
          assert.equal(existsSync(join(dir,'summary.md')),false);
          await capture('editor-compare','dark');
          await ui.button('退出对比');
          await ui.button('收起编辑器');
          console.log('PASS pending candidate, read-only diff with an added file, stale version and write rejected');
          await ui.button('看结果');
          const inspectFile = "[...document.querySelectorAll('[aria-label=项目检查栏] button[aria-pressed]')].find(b=>b.innerText.includes('summary.md'))";
          await ui.until('!!'+inspectFile);
          await js(inspectFile+'.click()');
          await ui.button('并排对比');
          await ui.until("document.querySelectorAll('.cm-mergeView .cm-content').length===2");
          await ui.until("document.querySelector('[aria-label=文件树来源]')?.value==='candidate'");
          assert.ok(await js("document.querySelector('[data-compare]')?.innerText.includes("+JSON.stringify(first.head.slice(0,8))+")"));
          assert.equal(await js('!!document.querySelector("[aria-label=项目检查栏]")'),false);
          await ui.until("!!document.querySelector('[data-editor-path=\"summary.md\"]')");
          await ui.button('退出对比');
          await ui.until("document.querySelector('.cm-content')?.textContent.includes('预算对照表')");
          assert.equal(await js("document.querySelector('.cm-content').contentEditable"),'false');
          await ui.button('收起编辑器');
          console.log('PASS inspector reopens exact candidate in editor and remains read-only after comparison');
        }
        const timing = await js(`(async()=>{
          const times=[];
          for(let i=0;i<12;i++) {
            const next=i%2?'工作':'主线';
            const b=[...document.querySelectorAll('[data-session-dock] button')].find(el=>el.ariaLabel?.startsWith('切换到'+next+' · '));
            const start=performance.now();
            b.click();
            await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
            if (b.getAttribute('aria-current')!=='true') throw Error(next);
            times.push(Math.round(performance.now()-start));
          }
          return times;
        })()`);
        console.log('Cached Lead/worker to second animation frame (ms)', JSON.stringify(timing));
        await js(
          "document.dispatchEvent(new KeyboardEvent('keydown',{key:'k',metaKey:true,bubbles:true,cancelable:true}))",
        );
        await until("!!document.querySelector('dialog[open] input[aria-label=搜索项目会话]')");
        assert.equal(await js("document.querySelectorAll('dialog[open]').length"), 1);
        await js("document.querySelector('dialog[open]').dispatchEvent(new Event('cancel'))");
        await until("!document.querySelector('dialog[open]')");
        await click('在成果中打开');
        await until("!!document.querySelector('[data-file=\\'summary.md\\'][aria-pressed=true]')");
        await until("document.querySelector('section[aria-label=成果中心] article')?.innerText.includes('预算对照表')");
        await js("[...document.querySelectorAll('nav[aria-label=主导航] button')].find(el=>el.innerText.includes('工作台')).click()");
        await until(visible('全部会话'));
        await switchTo('工作');
        await until("!!document.querySelector('[data-inline-result] article')");
        console.log('PASS exact inline file opens in the results center and returns to work');
        win.setSize(980, 640);
      } else await capture('work-light', 'light');
      assert.ok(!existsSync(join(dir, 'summary.md')));
      console.log('PASS approved work created a pending candidate with an opaque native binding');
      await new Promise((resolve) => {
        win.webContents.once('did-finish-load', resolve);
        win.webContents.reload();
      });
      console.log('PASS reloaded window');
      await js('window.fixtureDir=' + JSON.stringify(dir));
      await switchTo('工作');
      await until(visible('已添加每月收支汇总说明'));
      if (live) assert.equal((await rounds())[0].guidance[0].status, 'received');
      await input('再加一份净收入的计算说明，保留之前的内容');
      await click('继续修改');
      const second = await done(2);
      assert.equal(second.continuity, 'verified');
      assert.equal(second.from, first.head);
      const [one, two, ...extra] = readFileSync(calls, 'utf8').trim().split('\n');
      assert.equal(one, two);
      assert.notEqual(one, dir);
      assert.equal(extra.length, 0);
      assert.ok(!existsSync(join(dir, 'balance.md')));
      await until(visible('补充净收入计算说明'));
      await capture('work-dark', 'dark');
      const changes = await js('agentHub.changeList(' + JSON.stringify(second.id) + ')');
      assert.deepEqual(changes.files.map((f) => f.name).sort(), ['balance.md', 'summary.md']);
      console.log('PASS reloaded renderer resumed exact CLI ID on same worktree with cumulative diff');
      await click('审阅改动');
      await until("document.querySelector('[data-inspector]')?.innerText.includes('balance.md')");
      await js("[...document.querySelectorAll('[data-inspector] button')].find(b=>b.innerText.trim()==='审阅改动').click()");
      await until("document.querySelector('dialog[open] dialog[open]')?.innerText.includes('balance.md') || [...document.querySelectorAll('dialog[open]')].filter(d=>d.innerText.includes('balance.md')).length>1");
      await capture('work-review', 'dark');
      const decide = (action) =>
        js('agentHub.decideReview(' + [second.id, second.head, action].map((v) => JSON.stringify(v)).join(',') + ')');
      if (live) await until("document.querySelector('[data-inline-result]')?.innerText.includes('待审阅版本')");
      await decide('accept');
      if (live) await until("document.querySelector('[data-inline-result]')?.innerText.includes('交付快照')");
      assert.ok(existsSync(join(dir, 'summary.md')) && existsSync(join(dir, 'balance.md')));
      await decide('undo');
      if (live) await until("!document.querySelector('[data-inline-result]')");
      assert.ok(!existsSync(join(dir, 'summary.md')) && !existsSync(join(dir, 'balance.md')));
      assert.equal(approvals.filter((t) => t.includes('独立工作')).length, 2);
      console.log('PASS full review, explicit acceptance and undo');
      await until(list + ".then(s=>s.sessions[0].rounds.at(-1)?.phase==='reverted')");
      await wait(450);
      clearTimeout(timer);
      app.exit(0);
    } catch (error) {
      console.error(error, await js('document.body.innerText.slice(-1100)').catch(() => null));
      app.exit(1);
    }
  });
});
await import('../dist-electron/main.mjs');
