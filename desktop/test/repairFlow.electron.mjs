// macOS: production IPC, a real disposable Electron installation, and Git.
// Only native confirmation choices and model responses are simulated.
import { app, dialog } from 'electron';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { isolatedDesktop } from './isolatedDesktop.mjs';

const profile = process.env.AGENT_HUB_BRIDGE_PROFILE;
if (!profile) throw Error('Run node desktop/test/repairFlow.mjs');
const restarted = process.argv.includes('--check-restart');
const withCandidate = process.argv.includes('--old-candidate');
const withDeps = process.argv.includes('--deps');
const stress = process.argv.includes('--stress');
const withHelp = process.argv.includes('--assist');
const expectedCalls = withHelp ? 2 : 1;
const { data, agents, projectsDir } = isolatedDesktop({ profile, restarted, review: false });
const fs = createRequire(import.meta.url)('original-fs');
const name = 'repair-flow';
const dir = join(projectsDir, name);
const runId = withCandidate ? '20261220-210000-5a09' : undefined;
const source = { dir, runId };
const repo = name + '-' + createHash('sha1').update(dir).digest('hex').slice(0, 8);
const candidate = withCandidate ? join(data, 'worktrees', repo, runId, '_delivery') : undefined;
const badge = withCandidate ? join(candidate, 'badge.txt') : undefined;
const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
const screen = join(dir, 'screen.html');
const saved = join(data, 'repair-fixture.json');
const launchesFile = join(data, 'app-launches.jsonl');
const failLaunch = join(data, 'fail-next-launch');
const read = (file) => fs.readFileSync(file, 'utf8');
const launches = () => read(launchesFile).trim().split('\n').map((line) => JSON.parse(line));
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
// The original lacks the tab in candidate mode. Running or editing it in
// place cannot satisfy even the prerequisite for retesting this failure.
const original = withCandidate ? broken.replace('账单', '待开发') : broken;
const fixed = broken.replace("='全部记录'", "=this.value+'明细 共一条'");
const program = `
const { app, BrowserWindow } = require('electron');
app.whenReady().then(async () => {
  if (process.send || process.env.AGENT_HUB_HOME) process.exit(10);
  const fs = require('node:fs');
  fs.appendFileSync(${JSON.stringify(launchesFile)}, JSON.stringify({
    pid: process.pid, cwd: process.cwd(), home: process.env.HOME,
  }) + '\\n');
  if (fs.existsSync(${JSON.stringify(failLaunch)})) process.exit(19);
  if (${withDeps} && require('billing-format') !== 'paid') process.exit(20);
  // Other GUI suites can cover this test window. Keep this fixture's renderer
  // responsive without extending the production probe's action deadline.
  const w = global.win = new BrowserWindow({
    width:580,height:410,show:false,webPreferences:{backgroundThrottling:false},
  });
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
    if [ -f "$HOME/request-help" ]; then
      mv "$HOME/request-help" "$HOME/awaiting-help"
      while [ "$#" -gt 1 ]; do
        if [ "$1" = "-o" ]; then
          echo 'AGENT_HUB_REQUEST {"kind":"login","question":"请在本机完成登录"}' > "$2"
          echo '{"type":"turn.completed","usage":{"input_tokens":37,"output_tokens":5}}'
          exit 0
        fi
        shift
      done
      exit 46
    fi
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
  const pkg = { name, main: 'main.cjs', devDependencies: { electron: '*' } };
  if (withDeps) {
    pkg.dependencies = { 'billing-format': '1.0.0' };
    const packages = {
      '': pkg,
      'node_modules/electron': { version: process.versions.electron, dev: true },
    };
    // A real require chain, with no npm install, registry access or lifecycle scripts.
    for (const [name, code, dependencies] of [
      ['billing-format', "require('billing-label')", { 'billing-label': '1.0.0' }],
      ['billing-label', "'paid'", {}],
    ]) {
      const key = 'node_modules/' + name;
      const folder = join(dir, key);
      const manifest = { name, version: '1.0.0', dependencies };
      packages[key] = manifest;
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(join(folder, 'package.json'), JSON.stringify(manifest));
      fs.writeFileSync(join(folder, 'index.js'), 'module.exports = ' + code + ';\n');
    }
    fs.writeFileSync(join(dir, 'package-lock.json'), JSON.stringify({ name, lockfileVersion: 3, packages }));
    git('add', '--', 'package-lock.json');
  }
  fs.writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg));
  fs.writeFileSync(join(dir, 'main.cjs'), program);
  fs.writeFileSync(screen, original);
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

function seedCandidate(base, conversationId) {
  const branch = 'agent-hub/' + runId + '/_delivery';
  const logDir = join(data, 'runs', runId);
  git('worktree', 'add', '-qb', branch, candidate);
  fs.writeFileSync(join(candidate, 'screen.html'), broken);
  fs.writeFileSync(badge, 'preserve');
  git('-C', candidate, 'add', 'badge.txt', 'screen.html');
  git('-C', candidate, 'commit', '-qm', 'Old candidate with billing tab');
  const head = git('-C', candidate, 'rev-parse', 'HEAD');
  fs.cpSync(join(dir, 'node_modules'), join(candidate, 'node_modules'), {
    recursive: true,
    verbatimSymlinks: true,
    mode: fs.constants.COPYFILE_FICLONE,
  });
  const files = ['badge.txt', 'screen.html'];
  fs.mkdirSync(logDir, { recursive: true });
  fs.writeFileSync(join(logDir, 'plan.json'), JSON.stringify({ cwd: dir, conversationId }));
  fs.writeFileSync(
    join(logDir, 'result.json'),
    JSON.stringify({
      runId,
      logDir,
      mode: 'worktree',
      reviewRoot: dir,
      ref: git('symbolic-ref', 'HEAD'),
      startSha: base,
      results: [{ ok: true, filesChanged: files }],
      delivery: {
        published: false,
        verification: { status: 'unverified', files, checks: [] },
        candidateDir: candidate,
        candidate: branch,
        outcome: 'pending',
        comparison: { mode: 'worktree', base, head },
      },
    }),
  );
  return head;
}

function assertCandidateUnchanged(head) {
  if (!withCandidate) return;
  assert.equal(read(badge), 'preserve');
  assert.equal(read(join(candidate, 'screen.html')), broken);
  assert.equal(git('-C', candidate, 'rev-parse', 'HEAD'), head);
  assert.equal(git('-C', candidate, 'status', '--porcelain'), '');
}

async function until(get, done) {
  let value;
  for (let i = 0; i < 300; i++) {
    value = await get();
    if (done(value)) return value;
    if (
      ['passed', 'failed', 'incomplete', 'stopped', 'exited', 'manual'].includes(value?.phase) ||
      value?.after?.phase === 'manual'
    )
      break;
    await wait(100);
  }
  throw Error('Unexpected state ' + JSON.stringify(value));
}

const timeout = setTimeout(() => app.exit(1), stress ? 290000 : 140000);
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
  let rejectLaunch = false;
  let pending;
  dialog.showMessageBox = async (_win, options) => {
    const [first, second] = options.buttons;
    if (['采纳改动', '撤销改动'].includes(first)) {
      prompts.push(first);
      return { response: 0 };
    }
    assert(['信任并启动', '创建临时副本', '确认本次验收', '确认修复', '确认继续修复'].includes(second), options.message);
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
    const reject = (second === '确认修复' && rejectRepair) || (second === '信任并启动' && rejectLaunch);
    return { response: reject ? 0 : 1 };
  };

  async function firstLaunch() {
    await call('createProject', { name, initGit: true }, { enabledAgents: ['codex'], lead: 'codex' });
    seed();
    const opened = await call('openProject', dir);
    const { conversationId } = opened.workspace;
    await call('saveUsage', dir, { mode: 'balanced', dailyLimit: expectedCalls });
    const base = git('rev-parse', 'HEAD');
    const sourceHead = withCandidate ? seedCandidate(base, conversationId) : base;
    const [choice] = (await call('detectRuntime', source)).filter((x) => x.kind === 'electron');
    assert(choice && !choice.unavailable, JSON.stringify(choice));
    const runtime = await call('startRuntime', {
      ...source,
      kind: 'electron',
      fingerprint: choice.fingerprint,
      desktop: true,
    });
    runtimeId = runtime.id;
    await until(
      () => call('getRuntimeStatus', runtimeId),
      (s) => s.window === 'ready',
    );
    const check = await call('startDesktopCheck', { ...source, runtimeId, steps, capture: true });
    const before = await until(
      () => call('desktopCheckStatus', check.id),
      (s) => s.phase === 'failed',
    );
    assert.deepEqual(
      before.steps.map((s) => s.state),
      ['passed', 'passed', 'failed', 'skipped'],
    );
    assert(before.steps[2].shot, 'fixture must produce a local screenshot to test non-retention');
    assert.equal(before.runId, runId);
    if (withCandidate) assert.equal(prompts.shift(), '创建临时副本');
    assert.deepEqual(prompts, ['信任并启动', '确认本次验收']);
    console.log('PASS real Electron, hidden search until billing tab, failed search, skipped assertion');
    await call('stopRuntime', runtimeId);
    runtimeId = undefined;
    const request = { dir, checkId: before.id, selected: [2] };
    const prepare = () => call('prepareDesktopRepair', request);
    const start = (offer, manualOnly) =>
      call('startDesktopRepair', { dir, token: offer.token, agent: 'codex', manualOnly });
    const beforeUsage = await usage();
    await assert.rejects(call('prepareDesktopRepair', { ...request, selected: [1] }));
    await assert.rejects(call('prepareDesktopRepair', { ...request, selected: [3] }));
    const offer = await prepare();
    assert.equal(offer.preflight?.mode, 'automatic', JSON.stringify(offer.preflight));
    if (withDeps) assert.equal(offer.preflight.dependencyCount, 2);
    assert.equal(offer.remaining, expectedCalls);
    assert.equal(await usage(), beforeUsage);
    assert.deepEqual(calls(), []);
    assert.equal(offer.sourceHead, sourceHead);
    assert.equal(offer.sourceRunId, runId);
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
    fs.writeFileSync(screen, original + '<!-- user edit -->');
    const staleOffer = await prepare();
    assert.equal(staleOffer.preflight?.mode, 'stale');
    assert(staleOffer.reason);
    await assert.rejects(start(staleOffer, true));
    fs.writeFileSync(screen, original);

    // Git status stays clean when the installed runtime disappears. Test both
    // explicit manual consent and a dependency change within the native prompt.
    const dep = join(dir, 'node_modules', withDeps ? 'billing-label' : 'electron');
    const parked = dep + '.unavailable';
    fs.renameSync(dep, parked);
    const manual = await prepare();
    assert.equal(manual.preflight?.mode, 'manual');
    assert(manual.preflight.message);
    await assert.rejects(start(manual));
    const manualRequest = await start(await prepare(), true);
    const declined = await status(manualRequest.id, 'stopped');
    assert.equal(declined.manualOnly, true);
    assert(!declined.candidateId);
    assert.equal(prompts.pop(), '确认修复');
    fs.renameSync(parked, dep);
    rejectRepair = false;
    pending = Promise.withResolvers();
    const changed = await start(await prepare());
    await until(() => pending.opened, Boolean);
    fs.renameSync(dep, parked);
    pending.resolve({ response: 1 });
    pending = undefined;
    const blocked = await status(changed.id, 'incomplete');
    assert(!blocked.candidateId);
    fs.renameSync(parked, dep);
    assert.equal(prompts.pop(), '确认修复');
    assert.equal(launches().length, 1);
    assert.deepEqual(calls(), []);
    assert.equal(await usage(), beforeUsage);
    console.log('PASS stale source, missing dependency, manual refusal and change during approval cost no calls');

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
    if (withCandidate) {
      pending = Promise.withResolvers();
      const stale = await start(await prepare());
      await until(() => pending.opened, Boolean);
      fs.writeFileSync(badge, 'changed during confirmation');
      pending.resolve({ response: 1 });
      pending = undefined;
      await status(stale.id, 'incomplete');
      assert.deepEqual(calls(), []);
      assert.equal(await usage(), beforeUsage);
      fs.writeFileSync(badge, 'preserve');
      assert.equal(prompts.pop(), '确认修复');
      console.log('PASS stale old candidate blocks dispatch after confirmation');
    }
    if (withHelp) fs.writeFileSync(join(app.getPath('home'), 'request-help'), '1');
    const started = await start(await prepare());
    if (withHelp) {
      const workspace = async () => (await call('getOpenWorkspaces')).find(w => w.path === dir);
      const waiting = await until(workspace, ws => ws.requests?.some(c => c.repairId === started.id));
      const card = waiting.requests.find(c => c.repairId === started.id);
      assert.equal(card.query.kind, 'login');
      assert.equal(card.runId, undefined);
      const answer = { id: card.id, action: 'answer' };
      await assert.rejects(call('respond', dir, 'other', answer));
      await assert.rejects(call('respond', dir, conversationId, { ...answer, text: '123456' }));
      assert.equal(await usage(), beforeUsage + 1);
      assert.equal(calls().length, 1);
      await call('respond', dir, conversationId, answer);
      await assert.rejects(call('respond', dir, conversationId, answer));
      assert(!((await workspace()).requests ?? []).some(c => c.id === card.id));
    }
    const ready = await status(started.id, 'ready');
    assert(ready.candidateId && ready.canReplay && ready.canReview, JSON.stringify(ready));
    assert.equal(ready.preflight?.mode, 'automatic');
    assert.equal(ready.attempts?.length ?? 0, 0);
    assert.equal(ready.calls, expectedCalls);
    assert.equal(ready.tokens, 42 * expectedCalls);
    assert.equal(ready.conversationId, conversationId);
    assert.equal(ready.sourceHead, sourceHead);
    assert.equal(ready.before.id, before.id);
    assert.notEqual(ready.candidateId, runId);
    assert(!ready.before.steps.some((s) => s.shot));
    const folder = join(data, 'desktop-repairs');
    const [file] = fs.readdirSync(folder).filter((f) => f.endsWith('.json'));
    const persisted = read(join(folder, file));
    for (const ref of [before.runtimeId, before.steps[2].shot, offer.token]) assert(!persisted.includes(ref));
    assert.deepEqual(ready.files, ['screen.html']);
    assert.equal(git('rev-parse', 'HEAD'), base);
    assert.equal(read(screen), original);
    assertCandidateUnchanged(sourceHead);
    const exhausted = await prepare();
    assert.equal(exhausted.remaining, 0);
    assert.match(exhausted.reason, /预算/);
    await assert.rejects(start(exhausted));
    assert.equal(git('status', '--porcelain'), '');
    assert.equal(calls().length, expectedCalls);
    assert.equal(new Set(calls()).size, 1);
    assert.notEqual(calls()[0], dir);
    assert.equal(await usage(), beforeUsage + expectedCalls);
    if (withHelp) assert.equal(prompts.pop(), '确认继续修复');
    assert.deepEqual(prompts, ['信任并启动', '确认本次验收', '确认修复', '确认修复', '确认修复']);
    fs.writeFileSync(
      saved,
      JSON.stringify({
        id: ready.id,
        candidateId: ready.candidateId,
        conversationId,
        base,
        sourceHead,
        head: ready.head,
        expectedUsage: beforeUsage + expectedCalls,
      }),
    );
    console.log('PASS one isolated edit, limited to', expectedCalls, 'confirmed calls, no automatic replay');
  }

  async function coldLaunch() {
    const { id, candidateId, conversationId, head, sourceHead, base, expectedUsage } = JSON.parse(read(saved));
    const current = await call('openProject', dir);
    assert.equal(current.workspace.conversationId, conversationId);
    const ready = await status(id, 'ready');
    assert.equal(ready.candidateId, candidateId);
    assert.equal(ready.sourceHead, sourceHead);
    assert.equal(ready.head, head);
    assert.equal(ready.before.phase, 'failed');
    assert.equal(ready.preflight?.mode, 'automatic');
    assert.equal(launches().length, 1);
    assert(!ready.before.steps.some((s) => s.shot));
    assert.equal(await usage(), expectedUsage);
    assert.equal(calls().length, expectedCalls);
    assert.deepEqual(prompts, []);
    assert.equal(read(screen), original);
    console.log('PASS cold restart recovered repair without screenshot, launch or redispatch');
    if (withCandidate) {
      await call('workspaceAction', dir, { type: 'reset', from: conversationId });
      const other = (await call('openProject', dir)).workspace.conversationId;
      assert.notEqual(other, conversationId);
      assert.deepEqual(await records(), []);
      await assert.rejects(call('replayDesktopRepair', { dir }, id, true));
      await call('workspaceAction', dir, { type: 'switch-conversation', from: other, id: conversationId });
      await status(id, 'ready');
      console.log('PASS another conversation cannot see or replay this repair');
    }
    const history = [];
    const checkIds = new Set([ready.before.id]);
    const launchPrompts = ['创建临时副本', '信任并启动'];
    async function replay(partial, phase, stage) {
      const count = launches().length;
      await call('replayDesktopRepair', { dir }, id, partial);
      const result = await status(id, phase);
      assert.deepEqual(prompts.splice(0), stage === 'check' ? [...launchPrompts, '确认本次验收'] : launchPrompts);
      assert(result.canReplay && result.canReview);
      assert.equal(result.head, head);
      assert.equal(result.candidateId, candidateId);
      assert.equal(result.calls, expectedCalls);
      assert.equal(result.tokens, 42 * expectedCalls);
      assert.equal(await usage(), expectedUsage);
      assert.equal(calls().length, expectedCalls);
      const attempt = result.attempts?.at(-1);
      assert.equal(attempt?.phase, phase, JSON.stringify(result));
      assert.equal(attempt.stage, stage);
      assert.equal(attempt.partial, partial);
      assert(attempt.startedAt > 0 && attempt.endedAt >= attempt.startedAt && attempt.message);
      assert(attempt.startedAt >= (history.at(-1)?.endedAt ?? 0));
      history.push(attempt);
      assert.deepEqual(result.attempts, history.slice(-6));
      if (stage === 'cancelled') {
        assert.equal(launches().length, count);
        return;
      }
      const runs = launches();
      assert.equal(runs.length, count + 1);
      const { pid, home, cwd } = runs.at(-1);
      assert.equal(new Set(runs.map((app) => app.cwd)).size, runs.length);
      assert.notEqual(cwd, dir);
      assert.notEqual(cwd, calls()[0]);
      assert(home && cwd);
      assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
      assert(!fs.existsSync(home) && !fs.existsSync(cwd), 'trial profile and copy should be released');
      if (stage === 'launch') return;
      const expected = partial ? steps.slice(0, 3) : steps;
      assert.equal(attempt.passed, expected.length);
      assert.equal(attempt.total, expected.length);
      assert.equal(result.partial, partial);
      assert.equal(result.before.runtimeId, '');
      const { after } = result;
      assert(!checkIds.has(after.id));
      checkIds.add(after.id);
      assert.equal(after.runId, candidateId);
      assert.equal(after.runtimeId, '');
      assert.equal(after.phase, 'passed');
      assert.equal(after.capture, false);
      assert(after.steps.every((s) => s.state === 'passed' && !s.shot));
      assert.deepEqual(
        after.steps.map((s) => s.action),
        expected.map((s) => s.action),
      );
    }
    rejectLaunch = true;
    await replay(false, 'stopped', 'cancelled');
    rejectLaunch = false;
    fs.writeFileSync(failLaunch, 'exit before opening a window');
    await replay(false, 'incomplete', 'launch');
    fs.unlinkSync(failLaunch);
    console.log('PASS declined launch and real startup failure retained one candidate without redispatch');
    for (let round = 1; round <= (stress ? 3 : 1); round++) {
      await replay(true, 'passed', 'check');
      await replay(false, 'passed', 'check');
      console.log('PASS partial and full replay pair', round, 'with fresh consent and cleanup');
    }
    const folder = join(data, 'desktop-repairs');
    const [file] = fs.readdirSync(folder).filter((f) => f.endsWith('.json'));
    const persisted = JSON.parse(read(join(folder, file))).find((item) => item.record.id === id);
    assert.deepEqual(persisted.record.attempts, history.slice(-6));
    console.log('PASS retained', Math.min(history.length, 6), 'of', history.length, 'attempts, no redispatch');
    const changes = await call('changeList', candidateId);
    assert.equal(changes.base, base);
    assert.equal(changes.head, head);
    assert.deepEqual(
      changes.files.map((f) => f.name),
      withCandidate ? ['badge.txt', 'screen.html'] : ['screen.html'],
    );
    const repair = await call('changeList', candidateId, 'repair');
    assert.deepEqual(
      repair.files.map((f) => f.name),
      ['screen.html'],
    );
    assert.equal(repair.base, sourceHead);
    assert.equal(repair.head, head);
    const { text } = await call('filePatch', candidateId, 'screen.html');
    assert.match(text, /^-.*全部记录/m);
    assert.match(text, /^\+.*this\.value.*明细 共一条/m);
    assert.equal(read(screen), original);
    await assert.rejects(call('decideReview', candidateId, sourceHead, 'accept'));
    if (withCandidate) {
      fs.writeFileSync(badge, 'user edit');
      await assert.rejects(call('decideReview', candidateId, head, 'accept'));
      assert.equal(read(badge), 'user edit');
      fs.writeFileSync(badge, 'preserve');
      console.log('PASS stale old candidate refused at adoption, edit preserved');
    }
    assert.equal(read(screen), original);
    const approvedBefore = prompts.length;
    await call('decideReview', candidateId, head, 'accept');
    assert.equal(git('rev-parse', 'HEAD'), head);
    assert.equal(read(screen), fixed);
    fs.writeFileSync(join(dir, '.env'), 'user data after acceptance');
    await call('decideReview', candidateId, head, 'undo');
    assert.deepEqual(prompts.slice(approvedBefore), ['采纳改动', '撤销改动']);
    assert.equal(read(screen), original);
    assert.equal(read(join(dir, '.env')), 'user data after acceptance');
    assert.equal(git('status', '--porcelain'), '');
    assert.equal(git('diff', '--name-only', base, 'HEAD'), '');
    await call('controlDesktopRepair', { dir }, id, 'clear');
    assert(!(await records()).some((r) => r.id === id));
    assertCandidateUnchanged(sourceHead);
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
      for (const row of await records().catch(() => [])) {
        if (['confirming', 'repairing', 'launching', 'checking'].includes(row.phase))
          await call('controlDesktopRepair', { dir }, row.id, 'stop').catch(() => {});
      }
      if (runtimeId) await call('stopRuntime', runtimeId).catch(() => {});
      app.exit(1);
    }
  });
});

await import('../dist-electron/main.mjs');
