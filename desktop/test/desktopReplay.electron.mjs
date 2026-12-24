import { app, dialog, BrowserWindow } from 'electron';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { join, resolve, dirname } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';
import { isolatedDesktop } from './isolatedDesktop.mjs';

if (!process.env.AGENT_HUB_BRIDGE_PROFILE) throw Error('Use node desktop/test/desktopReplay.mjs');
const { data } = isolatedDesktop({ profile: process.env.AGENT_HUB_BRIDGE_PROFILE });
const fs = createRequire(import.meta.url)('original-fs');
const desktop = resolve(import.meta.dirname, '..');
const bundle = join(data, 'replay.mjs');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const html = `<!doctype html><meta charset=utf-8><h1>记账工具</h1>
<button role=tab aria-selected=false onclick="this.setAttribute('aria-selected','true');search.hidden=false">账单</button>
<input type=search id=search hidden oninput="msg.innerText=this.value+'记录'"><p id=msg>首页</p>`;
const production = !process.argv.includes('--electron-only');
const program = `
const {app,BrowserWindow}=require('electron'),fs=require('fs');
app.whenReady().then(async()=>{
  if(process.send || process.env.AGENT_HUB_HOME)process.exit(21);
  if(${production}) fs.writeFileSync('screen.html', fs.readFileSync('screen.html','utf8').replace('记账工具', require('@demo/ledger')+'明细'));
  fs.writeFileSync('only-in-copy','ok');
  const win=global.demo=new BrowserWindow({show:false,width:540,height:380});
  win.showInactive();
  await win.loadFile('screen.html');
});
`;
// Exercise a hoisted transitive dependency, a scoped parent and a second
// version under that parent. The full check reads their actual combined text.
const fixtures = [
  ['@demo/ledger', '@demo/ledger', '1.0.0', { format: '^1', helper: '^1' }, 'require("format")+require("helper")'],
  ['helper', 'helper', '1.0.0', { format: '^2' }, 'require("format")'],
  ['format', 'format', '2.0.0', {}, '"工具"'],
  ['@demo/ledger/node_modules/format', 'format', '1.2.0', {}, '"记账"'],
];
function prepareDependencies(dir) {
  const pkg = { name: 'ledger', main: 'main.cjs', devDependencies: { electron: '*' } };
  if (production) {
    pkg.dependencies = { '@demo/ledger': '1.0.0', format: '^2' };
    const electronVersion = JSON.parse(fs.readFileSync(join(desktop, 'node_modules/electron/package.json'))).version;
    const packages = { '': pkg, 'node_modules/electron': { version: electronVersion, dev: true } };
    for (const [path, name, version, dependencies, source] of fixtures) {
      const location = 'node_modules/' + path;
      packages[location] = { version, dependencies };
      fs.mkdirSync(join(dir, location), { recursive: true });
      fs.writeFileSync(
        join(dir, location, 'package.json'),
        JSON.stringify({ name, version, dependencies, main: './index.js' }),
      );
      fs.writeFileSync(join(dir, location, 'index.js'), 'module.exports=' + source);
    }
    fs.writeFileSync(join(dir, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages }));
  }
  fs.writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg));
  fs.writeFileSync(join(dir, 'main.cjs'), program);
}
async function until(ok, timeout = 20000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (ok()) return;
    await delay(40);
  }
  throw Error('Replay fixture deadline exceeded');
}

async function exercise() {
  const owner = new BrowserWindow({ show: false, width: 420, height: 240 });
  await owner.loadURL('data:text/html,<title>Replay test</title>Local fixture');
  owner.showInactive();
  buildSync({
    stdin: {
      resolveDir: desktop,
      contents: [
        'export {TrialSessions} from "./electron/trialSessions";',
        'export {DesktopCheckCenter} from "./electron/desktopChecks/center";',
        'export {startReplay,replaySteps,waitReplayClosed} from "./electron/desktopChecks/replay";',
        'export {workRoot} from "../src/core/review";',
        'export {projectKey} from "../src/core/projectIdentity";',
      ].join('\n'),
    },
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    outfile: bundle,
    external: ['electron'],
    banner: {
      js: 'import {createRequire as __createRequire} from "node:module";const require=__createRequire(import.meta.url);',
    },
  });
  const { TrialSessions, DesktopCheckCenter, startReplay, replaySteps, waitReplayClosed, workRoot, projectKey } =
    await import(pathToFileURL(bundle).href);
  const dir = join(data, 'original project');
  const runId = '20261221-123456-1a2b';
  const logDir = join(data, 'runs', runId);
  const candidate = join(workRoot(dir, runId), '_delivery');
  const branch = 'agent-hub/' + runId + '/_delivery';
  fs.mkdirSync(logDir, { recursive: true });
  fs.mkdirSync(dir);
  git(dir, 'init', '-q', '-b', 'main');
  prepareDependencies(dir);
  fs.writeFileSync(join(dir, 'screen.html'), html.replace('this.value+', ''));
  fs.writeFileSync(join(dir, '.gitignore'), 'node_modules/\n.env\nignored.js\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'baseline');
  const base = git(dir, 'rev-parse', 'HEAD');
  git(dir, 'worktree', 'add', '-q', '-b', branch, candidate);
  fs.writeFileSync(join(candidate, 'screen.html'), html);
  git(candidate, 'commit', '-qam', 'fix search');
  const head = git(candidate, 'rev-parse', 'HEAD');
  fs.writeFileSync(join(logDir, 'plan.json'), JSON.stringify({ cwd: dir, projectKey: projectKey(dir) }));
  fs.writeFileSync(
    join(logDir, 'result.json'),
    JSON.stringify({
      runId,
      logDir,
      mode: 'worktree',
      reviewRoot: dir,
      ref: 'refs/heads/main',
      startSha: base,
      results: [{ ok: true, filesChanged: ['screen.html'] }],
      delivery: {
        published: false,
        verification: { status: 'unverified', files: ['screen.html'], checks: [] },
        candidateDir: candidate,
        candidate: branch,
        outcome: 'pending',
        comparison: { mode: 'worktree', base, head },
      },
    }),
  );
  const dep = join(dir, 'node_modules', 'electron');
  fs.cpSync(join(desktop, 'node_modules/electron'), dep, {
    recursive: true,
    verbatimSymlinks: true,
    mode: fs.constants.COPYFILE_FICLONE,
  });
  fs.writeFileSync(join(dep, 'dist', 'unrelated.txt'), 'must not be copied');
  fs.mkdirSync(join(dir, 'node_modules', 'unrelated'));
  fs.writeFileSync(join(dir, '.env'), 'private fixture');
  fs.writeFileSync(join(candidate, 'ignored.js'), 'must not be copied');
  assert.equal(fs.existsSync(join(candidate, 'node_modules')), false);
  const originalModule = join(dir, 'node_modules/format/index.js');
  const moduleSource = production ? fs.readFileSync(originalModule) : undefined;
  const approvals = [],
    copies = [],
    profiles = [];
  let deny = '',
    valid = true;
  const answer = async (_w, opts) => {
    const choice = opts.buttons[1];
    approvals.push(choice);
    if (choice === '创建临时副本') assert.ok(opts.detail.includes('Electron') && opts.detail.includes(dir));
    if (choice === '信任并启动') {
      const copy = opts.detail.split('\n\n')[1];
      assert.notEqual(copy, candidate);
      assert.notEqual(copy, dir);
      for (const name of [
        'ignored.js',
        '.env',
        'node_modules/unrelated',
        'node_modules/electron/install.js',
        'node_modules/electron/dist/unrelated.txt',
      ])
        assert.equal(fs.existsSync(join(copy, name)), false, name);
      copies.push(copy);
      const profile = opts.detail.match(/"--user-data-dir=([^"]+)"/);
      if (profile) profiles.push(dirname(JSON.parse('"' + profile[1] + '"')));
    }
    if (production && deny === 'change-' + choice)
      fs.writeFileSync(originalModule, 'throw Error("do not launch an altered dependency")');
    if (deny === 'invalidate' && choice === '信任并启动') valid = false;
    if (deny === 'modify-copy' && choice === '信任并启动')
      fs.writeFileSync(join(copies.at(-1), 'screen.html'), '<p>changed while approving</p>');
    return { response: choice === deny ? 0 : 1 };
  };
  dialog.showMessageBox = answer;
  const sessions = { previewRoot: () => dir, states: [{ path: dir, permissionMode: 'ask' }] };
  const trials = new TrialSessions(
    sessions,
    { close() {} },
    () => owner,
    answer,
    async () => 'origin-fixture',
  );
  const center = new DesktopCheckCenter(sessions, trials, () => owner);
  const steps = replaySteps(
    [
      { action: 'window', state: 'passed' },
      { action: 'tab', target: '账单', state: 'passed' },
      { action: 'search', expected: '测试记录', state: 'failed', actual: 'old', shot: 'old-image' },
      { action: 'assert', expected: '未选择', state: 'skipped' },
    ],
    [2],
  );
  const launch = (ac = new AbortController(), plan = steps) =>
    startReplay(trials, center, {
      dir,
      runId,
      steps: plan,
      capture: false,
      signal: ac.signal,
      validate: async () => {
        if (!valid) throw Error('stale');
      },
    });
  const cleanup = async () => {
    await until(() => !trials.busy);
    for (const file of copies.concat(profiles)) assert.ok(!fs.existsSync(file), 'retained copy or profile');
    for (const root of [dir, candidate]) {
      assert.equal(git(root, 'status', '--porcelain'), '');
      assert.equal(fs.existsSync(join(root, 'only-in-copy')), false);
    }
    assert.equal(fs.existsSync(join(candidate, 'node_modules')), false);
    assert.equal(fs.readFileSync(join(candidate, 'screen.html'), 'utf8'), html);
    assert.equal(fs.readFileSync(join(dir, 'screen.html'), 'utf8'), html.replace('this.value+', ''));
    assert.equal(fs.readFileSync(join(dir, '.env'), 'utf8'), 'private fixture');
  };
  try {
    deny = '创建临时副本';
    await assert.rejects(launch());
    await cleanup();
    assert.deepEqual(approvals, ['创建临时副本']);
    deny = 'invalidate';
    await assert.rejects(launch(), /stale/);
    await cleanup();
    valid = true;
    deny = 'modify-copy';
    await assert.rejects(launch(), /副本.*变化/);
    await cleanup();
    if (production) {
      for (const stage of ['创建临时副本', '信任并启动']) {
        deny = 'change-' + stage;
        approvals.length = 0;
        await assert.rejects(launch(), { code: 'stale' });
        assert.equal(approvals.at(-1), stage);
        fs.writeFileSync(originalModule, moduleSource);
        await cleanup();
      }
      console.log('PASS dependency replacement blocked at both approvals');
    }
    deny = '';
    approvals.length = 0;
    const report = await launch();
    assert.equal(trials.desktopTarget(report.runtimeId, { dir, runId }).origin, 'origin-fixture');
    await until(() => report.endedAt);
    await waitReplayClosed(report);
    assert.equal(trials.busy, false);
    assert.equal(report.phase, 'passed', JSON.stringify(report));
    assert.deepEqual(
      report.steps.map((s) => s.action),
      ['window', 'tab', 'search'],
    );
    assert.deepEqual(approvals, ['创建临时副本', '信任并启动', '确认本次验收']);
    await cleanup();
    console.log(
      'PASS ignored Electron dependency, fresh approval, prefix replay, bound window, protected originals, cleanup',
    );
    if (production) {
      const full = [...steps, { action: 'assert', expected: '记账工具明细' }];
      for (let round = 1; round <= 3; round++) {
        for (const plan of [steps, full]) {
          approvals.length = 0;
          const run = await launch(undefined, plan);
          await until(() => run.endedAt);
          await waitReplayClosed(run);
          assert.equal(trials.busy, false);
          assert.equal(run.phase, 'passed', JSON.stringify(run));
          assert.equal(run.steps.length, plan.length);
          assert.deepEqual(approvals, ['创建临时副本', '信任并启动', '确认本次验收']);
          await cleanup();
        }
        console.log('PASS round', round, 'partial and full replay, nested modules rendered, window and copy closed');
      }
    }
    deny = '确认本次验收';
    const refused = await launch();
    await until(() => refused.endedAt);
    assert.equal(refused.phase, 'stopped');
    await cleanup();
    deny = '';
    const ac = new AbortController();
    const interrupted = await launch(ac);
    await until(() => interrupted.phase === 'running');
    ac.abort();
    await waitReplayClosed(interrupted);
    assert.equal(trials.busy, false);
    await cleanup();
    assert.equal(interrupted.phase, 'stopped');
    console.log(
      'PASS copy and check denial, invalidation and copy mutation during launch approval, running abort, profile cleanup',
    );
  } finally {
    await trials.closeAll();
    owner.destroy();
  }
}
app
  .whenReady()
  .then(exercise)
  .then(
    () => app.exit(0),
    (e) => {
      console.error(e);
      app.exit(1);
    },
  );
