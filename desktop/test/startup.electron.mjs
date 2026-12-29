// macOS CI smoke test. Use the production renderer, preload, IPC validation and main process.
import { app, session, dialog } from 'electron';
import { checkDelivery, checkSnapshot } from './centerChecks.mjs';
import { isolatedDesktop } from './isolatedDesktop.mjs';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import assert from 'node:assert/strict';
const profile = process.env.AGENT_HUB_BRIDGE_PROFILE;
const restarted = !!profile && process.argv.includes('--check-restart');
const browserChecks = process.argv.includes('--check-browser');
const { projectsDir, agents, data } = isolatedDesktop({ profile, restarted, review: false });
if (browserChecks) {
  const config = join(data, 'config.json');
  writeFileSync(config, JSON.stringify({ ...JSON.parse(readFileSync(config,'utf8')),
    verification:{ enabled:true, maxRepairRounds:2, browserChecks:true } }));
}
// A deliberately broken counter, then a deterministic repair in a new worktree.
const counter = `if [ -f index.html ]; then
   echo '<!doctype html><button type="button" onclick="this.innerText=&quot;计数 1&quot;">计数 0</button>' > index.html
 else
   echo '<!doctype html><button type="button">计数 0</button>' > index.html
 fi`;
const cli = `#!/bin/sh
case "$1" in
  --version) echo 'codex-cli 1.0' ;;
  login) echo 'Logged in using fixture' ;;
  exec)
    case " $* " in
      *" --image "*)
        case " $* " in *" --sandbox read-only "*) ;; *) exit 48 ;; esac
        [ -s input-1.png ] || exit 47
        reply='["clear"]' ;;
      *" --sandbox workspace-write "*)
        case "$PWD" in
          "$HOME"/*) ${browserChecks ? counter : "printf '%s\\n' 'bridge fixture' > bridge.txt"} ;;
          ${browserChecks ? '*/agent-hub-repair-*) [ -f index.html ] && [ -f .git ] && grep -q "$HOME" .git || exit 46; ' + counter + ' ;;' : ''}
          *) exit 45 ;;
        esac
        reply='created bridge.txt' ;;
      *" --output-schema "*) reply='{"reply":"fixture handshake completed","plan":{"goal":"fixture","summary":"create bridge.txt","tasks":[{"id":"write","agent":"codex","type":"backend","title":"create bridge.txt","instructions":"write bridge.txt","dependsOn":[]}]}}' ;;
      *) reply='OK' ;;
    esac
    while [ "$#" -gt 1 ]; do
      if [ "$1" = "-o" ]; then
        printf '%s\\n' "$reply" > "$2"
        exit 0
      fi
      shift
    done
    exit 1 ;;
  *) exit 1 ;;
esac
`;
const timeout = setTimeout(() => {
  console.error('window startup timed out');
  app.exit(1);
}, 75000);
app.once('browser-window-created', (_, win) => {
  win.hide();
  const run = (expression) => win.webContents.executeJavaScript(expression);
  const until = async (expression) => {
    for (let i = 0; i < 180; i++) {
      if (await run('(async()=>Boolean(await (' + expression + ')))()')) return;
      await wait(100);
    }
    throw Error('Timed out: ' + expression);
  };
  win.webContents.once('did-finish-load', async () => {
    try {
      if (restarted) {
        const dir = join(projectsDir, 'sample');
        await until("document.body.innerText.includes('fixture handshake completed')");
        assert.equal(await run("localStorage.getItem('agent-hub-setup')"), 'done');
        assert.equal(await run("localStorage.getItem('agent-hub-last-project')"), dir);
        const { workspace } = await run('agentHub.openProject(' + JSON.stringify(dir) + ')');
        assert.equal(workspace.messages.filter((m) => m.delivery?.outcome === 'reverted').length, 1);
        assert.equal(existsSync(join(dir, 'bridge.txt')), false);
        assert.ok((await run("agentHub.detectAgents(false)")).find(s=>s.id==='codex').disabled);
        assert.equal(await run("agentHub.connectionProgress('codex')"),null);
        assert.equal(await run("agentHub.connectionAction('codex','enable').then(r=>r.ok)"),true);
        assert.equal((await run('agentHub.openProject('+JSON.stringify(dir)+')')).leadReady,true);
        console.log('PASS restart remembers the global pause and reuses the original sign-in when enabled');
        console.log('PASS cold restart reopened the saved project and preserved the undo');
        clearTimeout(timeout);
        app.exit(0);
        return;
      }
      await until("document.querySelector('#setup-title')");
      assert.equal(await run('typeof window.require'), 'undefined');
      assert.equal(await run('typeof agentHub.openProject'), 'function');
      assert.equal(await run('Object.isFrozen(agentHub)'), true);
      const accounts = await run('agentHub.detectAgents(false)');
      assert.ok(accounts.some((s) => s.id === 'ollama' && !s.loginCommandText));
      for (const id of ['compatible', 'qwen', 'minimax', 'glm', 'grok', 'doubao']) {
        const snapshot = await run('agentHub.testAgent(' + JSON.stringify(id) + ')');
        assert.equal(snapshot.auth, 'missing');
        assert.equal(snapshot.loginCommandText, '');
      }
      assert.ok(await run('agentHub.gitAvailable()'));
      const sample = await run(
        "agentHub.createProject({name:'sample',initGit:true},{enabledAgents:['codex'],lead:'codex'})",
      );
      assert.equal(sample.path, join(projectsDir, 'sample'));
      const target = JSON.stringify(sample.path);
      const open = () => run('agentHub.openProject(' + target + ')');
      const first = await open();
      assert.equal(first.leadReady, false);
      assert.deepEqual(first.config.effective.enabledAgents, ['codex']);
      writeFileSync(agents.codex.bin, cli, { mode: 0o700 });
      await run("localStorage.setItem('agent-hub-last-project'," + target + ')');
      const reloaded = new Promise((resolve) => win.webContents.once('did-finish-load', resolve));
      win.webContents.reload();
      await reloaded;
      await until("document.querySelector('#setup-title')");
      await run(
        "window.button=t=>[...document.querySelectorAll('button')].find(b=>b.innerText.startsWith(t));button('稍后设置').click()",
      );
      const testCodex = "[...document.querySelectorAll('#connection-codex button')].find(b=>b.innerText==='测试连接' && !b.disabled)";
      await until(testCodex);
      assert.equal(await run("document.querySelector('#connection-codex [role=switch]').ariaChecked"), 'true');
      assert.doesNotMatch(await run("document.body.innerText"), /npm (?:i|install) |codex login|claude auth|agy login/);
      assert.equal(await run("localStorage.getItem('agent-hub-setup')"), 'pending');
      await run(testCodex + '.click()');
      await until("button('开始测试')");
      assert.equal(await run("localStorage.getItem('agent-hub-setup')"), 'pending');
      await run("button('开始测试').click()");
      await until("localStorage.getItem('agent-hub-setup')==='done'");
      assert.deepEqual(JSON.parse(await run("localStorage.getItem('agent-hub-quota-providers')")), ['codex']);
      await run("button('工作台').click()");
      await until("document.querySelector('textarea:not(:disabled)')");
      await run(
        "const box=document.querySelector('textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(box,'first message');box.dispatchEvent(new Event('input',{bubbles:true}))",
      );
      await until("document.querySelector('button[aria-label=发送]:not(:disabled)')");
      await run("document.querySelector('button[aria-label=发送]').click()");
      await until("document.body.innerText.includes('fixture handshake completed')");
      console.log('PASS production preload and IPC, no CLI, 6 API slots, create, reload, defer, test, first reply');
      const confirmed = [];
      let reviews = 0;
      dialog.showMessageBox = async (_win, options) => {
        if (browserChecks && options.message.includes('首张截图发送给 Codex')) {
          assert.ok(options.icon && !options.icon.isEmpty());
          return {response:reviews++ === 0 ? 0 : 1};
        }
        if (!['确认执行与验收', '确认采纳本次改动？', '确认撤销本次改动？'].includes(options.message))
          throw Error('unexpected prompt ' + options.message);
        confirmed.push(options.message);
        return { response: 0 };
      };
      if (browserChecks) win.show();
      await until("button('交给 Lead 协调') && button('批量执行') && !button('批量执行').disabled");
      await run("button('批量执行').click()");
      if (browserChecks) {
        await until("button('审阅改动') || document.body.innerText.includes('异常')");
        if (!await run("!!button('审阅改动')")) {
          const [last] = await run('agentHub.listRuns('+target+')');
          const history = await run('agentHub.getRunDetail('+JSON.stringify(last.runId)+')');
          console.log('FAILED REPAIR',history.result?.delivery?.verification.repairs);
          console.log('LOG',readFileSync(join(data,'runs',last.runId,'verification.log'),'utf8').split('\n').map(line=>line.startsWith('[')?JSON.parse(line).filter(s=>s.state!=='passed'):line));
          throw Error('No verified candidate');
        }
      }
      await until("button('审阅改动') && !button('审阅改动').disabled");
      await run("button('审阅改动').click()");
      await until("document.querySelector('[data-inspector] select[aria-label=检查版本]')?.value==='run' && document.querySelector('[data-inspector]')?.innerText.includes('待采纳版本')");
      const file = join(sample.path, 'bridge.txt');
      assert.equal(existsSync(file), false);
      const [record] = await run('agentHub.listRuns(' + target + ')');
      const id = JSON.stringify(record.runId);
      const diff = await run('agentHub.changeList(' + id + ')');
      if (browserChecks) {
        await until("agentHub.getOpenWorkspaces().then(rows=>rows.some(s=>s.activity==='idle' && s.path==="+target+"))");
        const proof = await run('agentHub.latestBrowserCheck({dir:' + target + ',runId:' + id + '})');
        const detail = await run('agentHub.getRunDetail(' + id + ')');
        const verify=detail.result.delivery.verification;
        console.log('BROWSER', proof?.phase, proof?.rounds, verify.repairs, verify.checks.filter(c=>c.state!=='passed'));
        assert.equal(verify.repairs.length,1);
        assert.ok(verify.repairs[0].errors.some(name=>name.includes('计数按钮')));
        assert.ok(proof?.steps.some(s=>s.title==='计数按钮' && s.state==='passed'));
        assert.equal(proof.rounds,1);
        assert.equal(proof.steps.filter(s=>s.kind==='page' && s.shot).length,4);
        assert.equal(proof.steps.filter(s=>s.kind==='repair' && s.shot).length,4);
        assert.equal(existsSync(join(sample.path,'index.html')),false);
        await run("[...document.querySelectorAll('[data-inspector] [aria-label=检查栏内容] button')].find(b=>b.innerText.trim()==='检查').click()");
        await until("button('查看完整记录')");
        await run("button('查看完整记录').click()");
        await until("button('网页验收报告')");
        await run("button('网页验收报告').click()");
        await until("document.querySelector('[aria-label=网页验收报告]').innerText.includes('计数按钮')");
        await run('agentHub.decideReview(' + id + ',' + JSON.stringify(diff.head) + ',"accept")');
        assert.match(readFileSync(join(sample.path,'index.html'),'utf8'),/onclick/);
        const token = randomUUID(), dir = sample.path;
        const invoke = (name,...args) => run('agentHub.' + name + '(...' + JSON.stringify(args) + ')');
        await invoke('openPage',{dir,token,interactive:true,name:'index.html',bounds:{x:10,y:62,width:620,height:440}});
        const before = (await invoke('getUsage',dir)).today;
        for (const allow of [false,true]) {
          const request = await invoke('startBrowserCheck',{dir,token,devices:['phone'],schemes:['light'],interact:false,vision:true});
          await until("agentHub.browserCheckStatus("+JSON.stringify(request.id)+").then(r=>!!r.endedAt)");
          const evidence = await invoke('browserCheckStatus',request.id);
          assert.ok(evidence.steps.some(s=>s.kind==='model' && s.state===(allow?'passed':'skipped')));
          assert.equal((await invoke('getUsage',dir)).today,before + Number(allow));
        }
        assert.equal(reviews,2);
        await invoke('closePage', token);
        console.log('PASS screenshot approval, isolated fake CLI and one metered review');
        await run('agentHub.decideReview(' + id + ',' + JSON.stringify(diff.head) + ',"undo")');
        assert.equal(existsSync(join(sample.path,'index.html')),false);
        console.log('PASS real desktop failed assertion, isolated repair, visible report, retest, accept and undo');
        // A new, manually opened broken page. Only its comparison settings should cross preview lifetimes.
        writeFileSync(join(dir, 'broken.html'), '<!doctype html><button type="button">计数 0</button>');
        const nextToken = randomUUID();
        await invoke('openPage', { dir, token: nextToken, interactive: true, name: 'broken.html',
          bounds: { x: 10, y: 62, width: 620, height: 440 } });
        dialog.showMessageBox = async (_win, options) => {
          assert.equal(options.message, '允许在当前预览里测试交互？');
          return { response: 1 };
        };
        const manual = await invoke('startBrowserCheck', {
          dir, token: nextToken, devices: ['phone'], schemes: ['light'],
          interact: true, vision: false, goal: '检查计数按钮',
        });
        await until('agentHub.browserCheckStatus(' + JSON.stringify(manual.id) + ').then(r=>!!r.endedAt)');
        const settings = await invoke('browserReplay', dir, { save: manual.id });
        assert.equal(settings.goal, '检查计数按钮');
        assert.ok(settings.steps.some(s => s.title === '计数按钮' && s.state === 'failed'));
        assert.ok(settings.steps.every(s => !s.shot && !s.detail));
        await invoke('closePage', nextToken);
        assert.deepEqual(await invoke('browserReplay', dir), settings);
        await invoke('browserReplay', dir, { clear: settings.id });
        assert.equal(await invoke('browserReplay', dir), undefined);
        assert.equal((await invoke('getUsage', dir)).today, before + 1);
        console.log('PASS manual browser replay settings across preview close, no screenshots or extra calls');
        clearTimeout(timeout);
        app.exit(0);
        return;
      }
      assert.deepEqual(
        diff.files.map((item) => item.name),
        ['bridge.txt'],
      );
      assert.match((await run('agentHub.filePatch(' + id + ',"bridge.txt")')).text, /bridge fixture/);
      const decide = (action) =>
        run('agentHub.decideReview(' + id + ',' + JSON.stringify(diff.head) + ',' + JSON.stringify(action) + ')');
      await checkDelivery({run,until,open,record,dir:sample.path});
      assert.equal(existsSync(file),false);
      await decide('accept');
      assert.equal(readFileSync(file, 'utf8'), 'bridge fixture\n');
      await decide('undo');
      assert.equal(existsSync(file), false);
      await checkSnapshot({run,record,dir:sample.path});
      assert.equal(confirmed.length, 3);
      const finished = new Promise((resolve) => win.webContents.once('did-finish-load', resolve));
      win.webContents.reload();
      await finished;
      await until("document.body.innerText.includes('fixture handshake completed')");
      assert.equal(
        (await open()).workspace.messages.some((m) => m.delivery?.outcome === 'reverted'),
        true,
      );
      const prior = (await open()).workspace;
      for (const method of ['startDevPage', 'devPageStatus', 'capturePage', 'controlTask']) {
        assert.equal(await run('typeof agentHub.' + method), 'function');
      }
      writeFileSync(join(sample.path, 'index.html'), '<!doctype html><h1>preview fixture</h1>');
      // On smaller screens the inspector is modal. After attaching the screenshot
      // it must not come back on top of the chat draft.
      win.setSize(980, 640);
      await until("matchMedia('(max-width: 1219px)').matches");
      const inspect = "document.querySelector('button[aria-label=检查]')";
      await until(inspect);
      await run(inspect + '.click()');
      await until("document.querySelector('dialog[open][data-inspector] select[aria-label=检查版本]')");
      await run(`(()=>{
        const versions=document.querySelector('[data-inspector] select[aria-label=检查版本]');
        versions.value='current';
        versions.dispatchEvent(new Event('change',{bubbles:true}));
      })()`);
      const preview="[...document.querySelectorAll('[data-inspector] button')].find(b=>b.innerText.trim()==='打开项目预览')";
      await until(preview);
      await run(preview + '.click()');
      const attachShot = "document.querySelector('button[title=\"截图将加入 负责人 的草稿\"]')";
      await until(attachShot + "?.innerText.trim()==='附到聊天' && !" + attachShot + ".disabled");
      await run(attachShot + '.click()');
      await until("!document.querySelector('dialog[open]') && document.querySelector('button[title^=移除][title$=png]')");
      const afterShot = (await open()).workspace;
      assert.equal(afterShot.conversationId, prior.conversationId);
      assert.equal(afterShot.messages.length, prior.messages.length);
      assert.equal(afterShot.activity, 'idle');
      console.log('PASS real preview capture attached to the active draft without sending');
      assert.equal(await run("!!document.querySelector('[data-inspector]')"), false);
      await run("document.querySelector('button[aria-label=设置]').click()");
      await until("document.querySelector('[data-project-tools] button') && getComputedStyle(document.querySelector('[data-project-tools]')).visibility==='visible'");
      await run("[...document.querySelectorAll('[data-project-tools] button')].find(b=>b.innerText.startsWith('账号与工具')).click()");
      const toggle = "document.querySelector('#connection-codex [role=switch]')";
      await until(toggle + "?.ariaChecked==='true'");
      await run(toggle + '.click()');
      const confirmDisable = "[...document.querySelectorAll('button')].find(b=>b.innerText.trim()==='确认关闭' && !b.disabled)";
      await until(confirmDisable);
      await run(confirmDisable + '.click()');
      await until(toggle + "?.ariaChecked==='false' && !"+toggle+".disabled");
      assert.equal((await open()).leadReady, false);
      assert.equal(await run('agentHub.getQuotas(true,'+target+',["codex"]).then(q=>q.length)'),0);
      console.log('PASS official switch pauses the lead and subscription reads');
      session.defaultSession.flushStorageData();
      console.log('PASS real IPC plan, isolated edit, diff, acceptance, undo, reload');
      clearTimeout(timeout);
      app.exit(0);
    } catch (error) {
      console.error(error, await run('document.body.innerText.slice(0,1100)').catch(() => null));
      app.exit(1);
    }
  });
});
await import('../dist-electron/main.mjs');
