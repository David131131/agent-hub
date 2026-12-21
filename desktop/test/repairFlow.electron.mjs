// macOS: production IPC, a real disposable Electron installation, and Git.
// Only native confirmation choices and model responses are simulated.
import { app, dialog } from 'electron';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { isolatedDesktop } from './isolatedDesktop.mjs';

const profile = process.env.AGENT_HUB_BRIDGE_PROFILE;
if (!profile) throw Error('Run node desktop/test/repairFlow.mjs');
const restarted = process.argv.includes('--check-restart');
const { data, agents, projectsDir } = isolatedDesktop({ profile, restarted, review: false });
const fs = createRequire(import.meta.url)('original-fs');
const name = 'repair-flow';
const dir = join(projectsDir, name);
const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
const screen = join(dir, 'screen.html');
const saved = join(data, 'repair-fixture.json');
const read = (file) => fs.readFileSync(file, 'utf8');
const callsFile = join(app.getPath('home'), 'repair.calls');
const calls = () => (fs.existsSync(callsFile) ? read(callsFile).trim().split('\n') : []);
const steps = [
  { action: 'window' },
  { action: 'tab', target: '账单', expected: '全部记录' },
  { action: 'search', expected: '测试明细' },
  { action: 'assert', expected: '共一条' },
];

const broken = `<!doctype html><meta charset="utf-8"><h1>记账</h1>
<button type="button" role="tab" aria-selected="false"
  onclick="this.setAttribute('aria-selected','true');panel.hidden=false">账单</button>
<section id="panel" hidden>
  <input type="search" oninput="detail.textContent='全部记录'">
  <p id="detail">全部记录</p>
</section>
`;
const fixed = broken.replace("='全部记录'", "=this.value+'明细 共一条'");
const program = `
const { app, BrowserWindow } = require('electron');
app.whenReady().then(async () => {
  if (process.send || process.env.AGENT_HUB_HOME) process.exit(10);
  const w = global.win = new BrowserWindow({width:580,height:410,show:false});
  w.showInactive();
  await w.loadFile('screen.html');
});
`;

// Fail closed if the real adapter changes sandbox, sends a screenshot or runs
// outside the temporary project's linked worktree. Report deterministic usage.
const cli = String.raw`#!/bin/sh
set -eu
case "$1" in
  --version) echo 'codex-cli 1.0' ;;
  login) echo 'Logged in using fixture' ;;
  exec)
    printf '%s\n' "$PWD" >> "$HOME/repair.calls"
    case " $* " in
      *" --image "*) exit 40 ;;
      *" --sandbox workspace-write "*) ;;
      *) exit 41 ;;
    esac
    [ -f .git ] && grep -Fq "$HOME/" .git && [ -f screen.html ] || exit 42
    [ ! -f .env ] || exit 43
    sed "s/='全部记录'/=this.value+'明细 共一条'/" screen.html > screen.tmp
    mv screen.tmp screen.html
    while [ "$#" -gt 1 ]; do
      if [ "$1" = "-o" ]; then
        echo 'Fixed the search result.' > "$2"
        echo '{"type":"turn.completed","usage":{"input_tokens":37,"output_tokens":5}}'
        exit 0
      fi
      shift
    done
    exit 44 ;;
  *) exit 45 ;;
esac
`;

function seed() {
  fs.writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({ name, main: 'main.cjs', devDependencies: { electron: '*' } }),
  );
  fs.writeFileSync(join(dir, 'main.cjs'), program);
  fs.writeFileSync(screen, broken);
  fs.writeFileSync(join(dir, '.gitignore'), 'node_modules/\n.env\n');
  fs.writeFileSync(join(dir, '.env'), 'user data');
  fs.cpSync(join(import.meta.dirname, '..', 'node_modules/electron'), join(dir, 'node_modules/electron'), {
    recursive: true,
    verbatimSymlinks: true,
    mode: fs.constants.COPYFILE_FICLONE,
  });
  git('add', '--', 'package.json', 'main.cjs', 'screen.html', '.gitignore');
  git('commit', '-qm', 'Broken search in the billing tab');
  assert.equal(git('status', '--porcelain'), '');
}

async function until(get, done) {
  let value;
  for (let i = 0; i < 300; i++) {
    value = await get();
    if (done(value)) return value;
    if (['passed', 'failed', 'incomplete', 'stopped', 'exited'].includes(value?.phase)) break;
    await wait(100);
  }
  throw Error('Unexpected state ' + JSON.stringify(value));
}

const timeout = setTimeout(() => app.exit(1), 110000);
if (!restarted) fs.writeFileSync(agents.codex.bin, cli, { mode: 0o700 });

app.once('browser-window-created', (_, win) => {
  const run = (expression) => win.webContents.executeJavaScript(expression);
  // executeJavaScript otherwise collapses IPC exceptions to "script failed".
  const call = async (name, ...args) => {
    const response = await run(
      '(async()=>{ try { return { value: await agentHub.' +
        name +
        '(...' +
        JSON.stringify(args) +
        ') }; } catch(e) { return { error:String(e) }; } })()',
    );
    if (response.error) throw Error(name + ' ' + response.error);
    return response.value;
  };
  let runtimeId;
  const records = () => call('desktopRepairs', { dir });
  const status = (id, phase) =>
    until(
      async () => (await records()).find((r) => r.id === id),
      (x) => x?.phase === phase,
    );
  const usage = async () => (await call('getUsage', dir)).today;
  const prompts = [];
  let rejectRepair = true;
  let pending;
  dialog.showMessageBox = async (_win, options) => {
    const [first, second] = options.buttons;
    if (['采纳改动', '撤销改动'].includes(first)) {
      prompts.push(first);
      return { response: 0 };
    }
    assert(['信任并启动', '创建临时副本', '确认本次验收', '确认修复'].includes(second), options.message);
    prompts.push(second);
    if (pending && second === '确认修复') {
      pending.opened = true;
      options.signal?.addEventListener('abort', () => pending?.resolve({ response: 1 }), { once: true });
      return pending.promise;
    }
    if (second === '确认本次验收') {
      assert(options.detail.includes('账单') && options.detail.includes('测试明细'));
      if (restarted) assert(options.detail.includes('不截图'));
    }
    return { response: second === '确认修复' && rejectRepair ? 0 : 1 };
  };

  async function firstLaunch() {
    await call('createProject', { name, initGit: true }, { enabledAgents: ['codex'], lead: 'codex' });
    seed();
    const opened = await call('openProject', dir);
    const { conversationId } = opened.workspace;
    await call('saveUsage', dir, { mode: 'balanced', dailyLimit: 1 });
    const sourceHead = git('rev-parse', 'HEAD');
    const [choice] = (await call('detectRuntime', { dir })).filter((x) => x.kind === 'electron');
    assert(choice && !choice.unavailable, JSON.stringify(choice));
    const runtime = await call('startRuntime', {
      dir,
      kind: 'electron',
      fingerprint: choice.fingerprint,
      desktop: true,
    });
    runtimeId = runtime.id;
    await until(
      () => call('getRuntimeStatus', runtimeId),
      (s) => s.window === 'ready',
    );
    const check = await call('startDesktopCheck', { dir, runtimeId, steps, capture: true });
    const before = await until(
      () => call('desktopCheckStatus', check.id),
      (s) => s.phase === 'failed',
    );
    assert.deepEqual(
      before.steps.map((s) => s.state),
      ['passed', 'passed', 'failed', 'skipped'],
    );
    assert(before.steps[2].shot, 'fixture must produce a local screenshot to test non-retention');
    assert.deepEqual(prompts, ['信任并启动', '确认本次验收']);
    console.log('PASS real Electron, hidden search until billing tab, failed search, skipped assertion');
    await call('stopRuntime', runtimeId);
    runtimeId = undefined;
    const request = { dir, checkId: before.id, selected: [2] };
    const prepare = () => call('prepareDesktopRepair', request);
    const start = (offer) => call('startDesktopRepair', { dir, token: offer.token, agent: 'codex' });
    const beforeUsage = await usage();
    await assert.rejects(call('prepareDesktopRepair', { ...request, selected: [1] }));
    await assert.rejects(call('prepareDesktopRepair', { ...request, selected: [3] }));
    const offer = await prepare();
    assert.equal(offer.remaining, 1);
    assert.equal(offer.sourceHead, sourceHead);
    assert(
      offer.agents.some((a) => a.id === 'codex'),
      JSON.stringify(offer),
    );
    const denied = await start(offer);
    const refused = await status(denied.id, 'stopped');
    assert(!refused.candidateId);
    await assert.rejects(start(offer));
    assert.deepEqual(calls(), []);
    assert.equal(await usage(), beforeUsage);
    assert.equal(prompts.filter((p) => p === '确认修复').length, 1);
    console.log('PASS refusal consumes one-use offer without dispatch or usage');
    rejectRepair = false;
    pending = Promise.withResolvers();
    const delayed = await start(await prepare());
    await until(() => pending.opened, Boolean);
    await call('controlDesktopRepair', { dir }, delayed.id, 'stop');
    pending.resolve({ response: 1 });
    pending = undefined;
    await status(delayed.id, 'stopped');
    assert.equal(calls().length, 0);
    assert.equal(await usage(), beforeUsage);
    console.log('PASS stop during confirmation ignores late approval');
    const started = await start(await prepare());
    const ready = await status(started.id, 'ready');
    assert(ready.candidateId && ready.canReplay && ready.canReview, JSON.stringify(ready));
    assert.equal(ready.calls, 1);
    assert.equal(ready.tokens, 42);
    assert.equal(ready.conversationId, conversationId);
    assert.equal(ready.sourceHead, sourceHead);
    assert.equal(ready.before.id, before.id);
    assert(!ready.before.steps.some((s) => s.shot));
    const folder = join(data, 'desktop-repairs');
    const [file] = fs.readdirSync(folder).filter((f) => f.endsWith('.json'));
    const persisted = read(join(folder, file));
    for (const ref of [before.runtimeId, before.steps[2].shot, offer.token]) assert(!persisted.includes(ref));
    assert.deepEqual(ready.files, ['screen.html']);
    assert.equal(git('rev-parse', 'HEAD'), sourceHead);
    assert.equal(read(screen), broken);
    assert.equal(git('status', '--porcelain'), '');
    assert.equal(calls().length, 1);
    assert.notEqual(calls()[0], dir);
    assert.equal(await usage(), beforeUsage + 1);
    assert.deepEqual(prompts, ['信任并启动', '确认本次验收', '确认修复', '确认修复', '确认修复']);
    fs.writeFileSync(
      saved,
      JSON.stringify({
        id: ready.id,
        candidateId: ready.candidateId,
        conversationId,
        sourceHead,
        head: ready.head,
        expectedUsage: beforeUsage + 1,
      }),
    );
    console.log('PASS exactly one isolated native edit, candidate only, no automatic replay, 42 tokens');
  }

  async function coldLaunch() {
    const { id, candidateId, conversationId, head, sourceHead, expectedUsage } = JSON.parse(read(saved));
    const current = await call('openProject', dir);
    assert.equal(current.workspace.conversationId, conversationId);
    const ready = await status(id, 'ready');
    assert.equal(ready.candidateId, candidateId);
    assert.equal(ready.sourceHead, sourceHead);
    assert.equal(ready.head, head);
    assert.equal(ready.before.phase, 'failed');
    assert(!ready.before.steps.some((s) => s.shot));
    assert.equal(await usage(), expectedUsage);
    assert.equal(calls().length, 1);
    assert.deepEqual(prompts, []);
    assert.equal(read(screen), broken);
    console.log('PASS cold restart recovered repair without screenshot, launch or redispatch');
    const retryPrompts = ['创建临时副本', '信任并启动', '确认本次验收'];
    await call('replayDesktopRepair', { dir }, id, true);
    const subset = await until(
      async () => (await records()).find((r) => r.id === id),
      (row) => row?.after?.phase === 'passed' && row.canReplay,
    );
    assert.equal(subset.partial, true);
    assert.deepEqual(
      subset.after.steps.map((s) => s.action),
      ['window', 'tab', 'search'],
    );
    assert(subset.after.steps.every((s) => s.state === 'passed'));
    assert.deepEqual(prompts.splice(0), retryPrompts);
    console.log('PASS failed-only replay includes the prerequisite and marks partial coverage');
    await call('replayDesktopRepair', { dir }, id, false);
    const result = await status(id, 'passed');
    assert(!result.partial);
    assert.notEqual(result.after.id, subset.after.id);
    assert.equal(result.candidateId, candidateId);
    assert.equal(result.after.runId, candidateId);
    assert.notEqual(result.before.id, result.after.id);
    assert.equal(result.before.runtimeId, '');
    assert.equal(result.after.runtimeId, '');
    assert.equal(result.after.phase, 'passed');
    assert.equal(result.after.capture, false);
    assert(!result.after.steps.some((s) => s.shot));
    assert.deepEqual(
      result.after.steps.map((s) => s.action),
      steps.map((s) => s.action),
    );
    assert.deepEqual(
      result.after.steps.map((s) => s.state),
      steps.map(() => 'passed'),
    );
    assert.deepEqual(prompts, retryPrompts);
    assert.equal(await usage(), expectedUsage);
    assert.equal(calls().length, 1);
    console.log('PASS fresh launch and check consent, original prerequisites, search and final assertion');
    const changes = await call('changeList', candidateId);
    assert.equal(changes.base, sourceHead);
    assert.equal(changes.head, head);
    assert.deepEqual(
      changes.files.map((f) => f.name),
      ['screen.html'],
    );
    const { text } = await call('filePatch', candidateId, 'screen.html');
    assert.match(text, /^-.*全部记录/m);
    assert.match(text, /^\+.*this\.value.*明细 共一条/m);
    assert.equal(read(screen), broken);
    await assert.rejects(call('decideReview', candidateId, sourceHead, 'accept'));
    assert.equal(read(screen), broken);
    await call('decideReview', candidateId, head, 'accept');
    assert.equal(git('rev-parse', 'HEAD'), head);
    assert.equal(read(screen), fixed);
    fs.writeFileSync(join(dir, '.env'), 'user data after acceptance');
    await call('decideReview', candidateId, head, 'undo');
    assert.deepEqual(prompts.slice(3), ['采纳改动', '撤销改动']);
    assert.equal(read(screen), broken);
    assert.equal(read(join(dir, '.env')), 'user data after acceptance');
    assert.equal(git('status', '--porcelain'), '');
    assert.equal(git('diff', '--name-only', sourceHead, 'HEAD'), '');
    console.log('PASS reviewed diff, stale head rejected, explicit adoption and undo, user data intact');
  }

  win.webContents.once('did-finish-load', async () => {
    try {
      win.show();
      await until(() => run('!!document.querySelector("#setup-title")'), Boolean);
      if (restarted) await coldLaunch();
      else await firstLaunch();
      clearTimeout(timeout);
      app.quit();
    } catch (e) {
      console.error(e, prompts);
      if (runtimeId) await call('stopRuntime', runtimeId).catch(() => {});
      app.exit(1);
    }
  });
});

await import('../dist-electron/main.mjs');
