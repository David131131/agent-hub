// Production renderer bridge and main process, disposable Electron project, simulated native consent.
import { app, dialog } from 'electron';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { basename, join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { buildSync } from 'esbuild';
import { isolatedDesktop } from './isolatedDesktop.mjs';
const fs = createRequire(import.meta.url)('original-fs');
if (!process.env.AGENT_HUB_BRIDGE_PROFILE) throw Error('Run with node desktop/test/desktopCheck.mjs');
const { data } = isolatedDesktop({ review: false, profile: process.env.AGENT_HUB_BRIDGE_PROFILE });
const desktop = resolve(import.meta.dirname, '..');
const timeout = setTimeout(() => app.exit(1), 90000);
const html = `<!doctype html><meta charset="utf-8"><h1>记账工具</h1>
<button type="button" role="tab" aria-selected="false" onclick="this.setAttribute('aria-selected','true');msg.innerText='切换完成'">账单</button>
<details><summary>详情</summary>明细</details>
<input type="search" oninput="msg.innerText=this.value+'记录'">
<p id="msg">首页</p><div id="box"></div>`;
const program = `
const { app, BrowserWindow }=require('electron'), fs=require('node:fs');
app.whenReady().then(async () => {
  if(process.send || process.env.AGENT_HUB_HOME) process.exit(10);
  const w=global.win=new BrowserWindow({width:580,height:410,show:false});
  w.showInactive();
  await w.loadFile('screen.html');
  let previous='';
  setInterval(async () => {
    const stage=fs.existsSync('stage') && fs.readFileSync('stage','utf8');
    if (!stage || previous===stage) return;
    previous=stage;
    if(stage==='private') await w.webContents.executeJavaScript("box.innerHTML='<input type=password>'");
    if(stage==='done') await w.webContents.executeJavaScript("box.innerText='回到首页'");
    fs.writeFileSync('ack',stage);
  },50);
});
`;
async function until(get, condition) {
  let last;
  for (let i = 0; i < 200; i++) {
    last = await get();
    if (condition(last)) return last;
    if (last?.phase && ['failed', 'stopped', 'passed', 'incomplete', 'exited'].includes(last.phase)) break;
    await wait(80);
  }
  throw Error('Unexpected state ' + JSON.stringify(last));
}

app.once('browser-window-created', (_, win) => {
  const run = (code) => win.webContents.executeJavaScript(code);
  const call = (name, ...args) => run('agentHub.' + name + '(...' + JSON.stringify(args) + ')');
  win.webContents.once('did-finish-load', async () => {
    let runtimeId, trial;
    try {
      win.show();
      await until(() => run('!!document.querySelector("#setup-title")'), Boolean);
      const { path: dir } = await call('createProject', { name: 'check-fixture', initGit: true });
      await call('openProject', dir);
      fs.writeFileSync(
        join(dir, 'package.json'),
        JSON.stringify({ name: 'fixture', main: 'main.cjs', devDependencies: { electron: '*' } }),
      );
      fs.writeFileSync(join(dir, 'main.cjs'), program);
      fs.writeFileSync(join(dir, 'screen.html'), html);
      fs.cpSync(join(desktop, 'node_modules/electron'), join(dir, 'node_modules/electron'), {
        recursive: true,
        verbatimSymlinks: true,
        mode: fs.constants.COPYFILE_FICLONE,
      });
      fs.writeFileSync(join(dir, '.env'), 'fixture');
      if (process.platform !== 'win32') fs.symlinkSync('screen.html', join(dir, 'unexpected.html'));
      // Exercise physical .asar copy and the macOS framework layout in real Electron.
      const bundle = join(data, 'trial.mjs');
      buildSync({
        entryPoints: [join(desktop, 'electron/trialCopy.ts')],
        outfile: bundle,
        bundle: true,
        format: 'esm',
        platform: 'node',
      });
      const { trialCopy } = await import(pathToFileURL(bundle).href);
      const model = join(data, 'desktop-check-model.mjs');
      buildSync({
        entryPoints: [join(desktop, 'src/components/desktopChecks/model.ts')],
        outfile: model,
        bundle: true,
        format: 'esm',
        platform: 'node',
      });
      const { draftText, planOf, matches } = await import(pathToFileURL(model).href);
      trial = await trialCopy(dir, new AbortController().signal, true);
      assert(!fs.existsSync(join(trial.target, '.env')));
      assert(!fs.existsSync(join(trial.target, 'unexpected.html')));
      const { target } = trial;
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] });
      assert.equal(await call('pickFolder'), target);
      await call('openProject', target);
      const source = { dir: target };
      const [d] = (await call('detectRuntime', source)).filter((x) => x.kind === 'electron');
      assert(d && !d.unavailable, JSON.stringify(d));
      let consent = true;
      const approvals = [];
      dialog.showMessageBox = async (_w, options) => {
        if (options.buttons.includes('信任并启动') || options.buttons.includes('创建临时副本')) return { response: 1 };
        assert(options.buttons.includes('确认本次验收'));
        approvals.push(options.detail);
        if (consent === 'delay') await wait(500);
        return { response: consent ? 1 : 0 };
      };
      const runtime = await call('startRuntime', {
        ...source,
        kind: 'electron',
        fingerprint: d.fingerprint,
        desktop: true,
      });
      runtimeId = runtime.id;
      await until(
        () => call('getRuntimeStatus', runtimeId),
        (s) => s.window === 'ready',
      );
      console.log('PASS candidate copy, .asar, independent process and ready window');
      const steps = [
        { action: 'window' },
        { action: 'tab', target: '账单', expected: '切换完成' },
        { action: 'expand', target: '详情' },
        { action: 'search', expected: '测试记录' },
      ];
      const start = (items = steps, capture = false) =>
        call('startDesktopCheck', { ...source, runtimeId, steps: items, capture });
      const status = (id, phase) =>
        until(
          () => call('desktopCheckStatus', id),
          (s) => s.phase === phase,
        );
      const command = (id, op) => call('controlDesktopCheck', id, op);
      await call('desktopCheckPlan', source, steps);
      assert.deepEqual(await call('desktopCheckPlan', source), steps);
      assert.deepEqual(await call('desktopCheckPlan', { dir }), [{ action: 'window' }]);
      const [savedCase] = await call('desktopCases', target, { name: '账单查询', steps });
      assert.deepEqual(savedCase.steps, steps);
      assert.deepEqual(await call('desktopCases', target), [savedCase]);
      assert.deepEqual(await call('desktopCases', dir), []);
      assert.deepEqual(await call('desktopCases', target, {
        name: savedCase.name, remove: true, expectedUpdatedAt: savedCase.updatedAt,
      }), []);
      console.log('PASS named cases, project isolation and confirmed removal through the production bridge');
      consent = false;
      await status((await start()).id, 'stopped');
      consent = true;
      const check = await start(steps, true);
      await status(check.id, 'running');
      await command(check.id, 'pause');
      await status(check.id, 'paused');
      await command(check.id, 'resume');
      const report = await status(check.id, 'passed');
      assert(report.steps.every((s) => s.state === 'passed'));
      assert(report.steps[0].shot);
      assert(
        await run(
          "agentHub.desktopCheckShot('" +
            check.id +
            "','" +
            report.steps[0].shot +
            "').then(b=>b.length>100 && b[0]===137)",
        ),
      );
      assert(approvals[1].includes('账单') && approvals[1].includes('测试记录'));
      console.log('PASS plan scope, denial, pause, four real checks and consented PNG');

      async function stage(value) {
        fs.writeFileSync(join(target, 'stage'), value);
        await until(
          () => fs.existsSync(join(target, 'ack')) && fs.readFileSync(join(target, 'ack'), 'utf8'),
          (v) => v === value,
        );
      }
      await stage('private');
      const manual = await start([{ action: 'window' }, { action: 'assert', expected: '回到首页' }], true);
      const pending = await status(manual.id, 'manual');
      assert(!pending.steps.some((s) => s.shot));
      await stage('done');
      await command(manual.id, 'resume');
      await status(manual.id, 'passed');
      const failed = await start([{ action: 'window' }, { action: 'assert', expected: '不存在的标题' }]);
      const failure = await status(failed.id, 'failed');
      assert(!failure.steps.some((s) => s.shot));
      assert.equal(failure.steps[1].state, 'failed');
      const history = await call('desktopCheckHistory', source);
      assert.equal(history[0].id, failed.id);
      assert(history.every((h) => !h.steps.some((s) => s.shot)));
      assert.equal((await call('desktopCheckHistory', { dir })).length, 0);
      console.log('PASS sensitive window handoff, resume, failure evidence and project-specific history');
      const cancelled = await start();
      await command(cancelled.id, 'stop');
      await status(cancelled.id, 'stopped');
      assert.equal((await call('getRuntimeStatus', runtimeId)).phase, 'running');
      consent = 'delay';
      const during = await start();
      await call('stopRuntime', runtimeId);
      await wait(650);
      await status(during.id, 'stopped');
      runtimeId = undefined;
      assert.equal(fs.readFileSync(join(dir, 'screen.html'), 'utf8'), html);
      assert(!fs.existsSync(join(dir, 'stage')));
      console.log('PASS stop check keeps app open, stop trial rejects late consent, original untouched');
      await trial.release();

      // Exercise the actual public candidate run ID, independently of the current-project test.
      // The inspected working tree has a local dependency installed but ignored by Git.
      const runId = '20261220-123456-f0ab';
      const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
      const branch = 'agent-hub/' + runId + '/_delivery';
      const repo = basename(dir) + '-' + createHash('sha1').update(dir).digest('hex').slice(0, 8);
      const candidateDir = join(data, 'worktrees', repo, runId, '_delivery');
      const logDir = join(data, 'runs', runId);
      fs.mkdirSync(logDir, { recursive: true });
      fs.writeFileSync(join(dir, '.gitignore'), ['node_modules/', '.env', 'unexpected.html', ''].join('\n'));
      git(dir, 'add', '--', 'package.json', 'main.cjs', 'screen.html', '.gitignore');
      git(dir, 'commit', '-qm', 'base');
      const base = git(dir, 'rev-parse', 'HEAD');
      // Use the same project and the same saved case for the failing current
      // version and the fixed candidate. No external model or account is needed.
      consent = true;
      const inspectVersion = async (version) => {
        const choice = (await call('detectRuntime', version)).find((x) => x.kind === 'electron');
        assert(choice && !choice.unavailable, JSON.stringify(choice));
        const launched = await call('startRuntime', {
          ...version, kind: 'electron', fingerprint: choice.fingerprint, desktop: true,
        });
        runtimeId = launched.id;
        await until(
          () => call('getRuntimeStatus', runtimeId),
          (s) => s.window === 'ready',
        );
        const saved = await call('desktopCheckPlan', version);
        const check = await call('startDesktopCheck', { ...version, runtimeId, capture: false, steps: saved });
        return check.id;
      };
      const originalSteps = [{ action: 'window' }, { action: 'assert', expected: '候选界面' }];
      await call('desktopCheckPlan', { dir }, originalSteps);
      const before = await status(await inspectVersion({ dir }), 'failed');
      const draft = draftText(before, 1);
      assert(draft.includes('当前项目') && draft.includes('候选界面') && draft.includes('失败'));
      assert.deepEqual(planOf(before.steps, true), originalSteps);
      await call('stopRuntime', runtimeId);
      runtimeId = undefined;
      const previousCount = approvals.length;
      assert.equal(git(dir, 'status', '--porcelain'), '');
      git(dir, 'worktree', 'add', '-q', '-b', branch, candidateDir);
      const revised = html.replace('记账工具', '候选界面');
      fs.writeFileSync(join(candidateDir, 'screen.html'), revised);
      git(candidateDir, 'commit', '-qam', 'candidate');
      const head = git(candidateDir, 'rev-parse', 'HEAD');
      fs.cpSync(join(dir, 'node_modules'), join(candidateDir, 'node_modules'), {
        recursive: true,
        verbatimSymlinks: true,
        mode: fs.constants.COPYFILE_FICLONE,
      });
      assert.equal(git(candidateDir, 'status', '--porcelain'), '', 'Expected a clean delivery before preview');
      fs.writeFileSync(join(logDir, 'plan.json'), JSON.stringify({ cwd: dir }));
      fs.writeFileSync(
        join(logDir, 'result.json'),
        JSON.stringify({
          runId,
          logDir,
          mode: 'worktree',
          reviewRoot: dir,
          ref: git(dir, 'symbolic-ref', 'HEAD'),
          startSha: base,
          results: [{ ok: true, filesChanged: ['screen.html'] }],
          delivery: {
            published: false,
            verification: { status: 'unverified', files: ['screen.html'], checks: [] },
            candidateDir,
            candidate: branch,
            outcome: 'pending',
            comparison: { mode: 'worktree', base, head },
          },
        }),
      );
      const proof = await status(await inspectVersion({ dir, runId }), 'passed');
      assert.equal(proof.runId, runId);
      assert.equal(approvals.length, previousCount + 1, 'each rerun requires new consent');
      const [current, previous] = await call('desktopCheckHistory', { dir });
      assert.equal(current.id, proof.id);
      assert.equal(previous.id, before.id);
      assert.equal(matches(previous.steps, current.steps, 1).state, 'failed');
      assert.equal(current.steps[1].state, 'passed');
      await call('stopRuntime', runtimeId);
      runtimeId = undefined;
      assert.equal(git(candidateDir, 'status', '--porcelain'), '');
      assert.equal(fs.readFileSync(join(candidateDir, 'screen.html'), 'utf8'), revised);
      assert.equal(fs.readFileSync(join(dir, 'screen.html'), 'utf8'), html);
      console.log('PASS pending delivery launch with isolated copy, candidate-only text and untouched working trees');
      const decisions = [];
      dialog.showMessageBox = async (_w, options) => {
        assert(['采纳改动', '撤销改动'].includes(options.buttons[0]));
        decisions.push(options.buttons[0]);
        return { response: 0 };
      };
      await call('decideReview', runId, head, 'accept');
      assert.equal(fs.readFileSync(join(dir, 'screen.html'), 'utf8'), revised);
      await call('decideReview', runId, head, 'undo');
      assert.deepEqual(decisions, ['采纳改动', '撤销改动']);
      assert.equal(fs.readFileSync(join(dir, 'screen.html'), 'utf8'), html);
      assert.equal(fs.readFileSync(join(dir, '.env'), 'utf8'), 'fixture');
      assert.equal(git(dir, 'status', '--porcelain'), '');
      console.log('PASS failure, repair draft, candidate rerun, comparison, accept and undo with ignored data intact');
      clearTimeout(timeout);
      setImmediate(() => app.quit());
    } catch (error) {
      console.error(error);
      if (runtimeId) await call('stopRuntime', runtimeId).catch(() => {});
      await trial?.release();
      app.exit(1);
    }
  });
});
await import('../dist-electron/main.mjs');
