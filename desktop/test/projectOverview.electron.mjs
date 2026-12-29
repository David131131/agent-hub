// After npm run desktop:build, run desktop/node_modules/.bin/electron desktop/test/projectOverview.electron.mjs
import { app } from 'electron';
import { isolatedDesktop } from './isolatedDesktop.mjs';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import assert from 'node:assert/strict';
const { data, projectsDir } = isolatedDesktop({ profile: process.env.AGENT_HUB_BRIDGE_PROFILE });

const project = join(projectsDir, 'sample');
const history = join(data, 'runs');
mkdirSync(project, { recursive: true });
function addRun(n, damaged = false) {
  const runId = '20261220-12000' + n + '-abcd';
  const logDir = join(history, runId);
  mkdirSync(logDir, { recursive: true });
  const plan = { goal: 'test', summary: 'entry-' + n, tasks: [] };
  writeFileSync(join(logDir, 'plan.json'), JSON.stringify({ cwd: project, plan }));
  const result = { runId, logDir, ok: true, mode: 'worktree', results: [] };
  writeFileSync(join(logDir, 'result.json'), damaged ? '{}' : JSON.stringify(result));
}
addRun(1);
addRun(2, true);

// Count actual synchronous reads by the built main process. The real renderer,
// preload and IPC handlers drive startup, auto-open and the manual refresh.
const { readdirSync, readFileSync } = fs;
const opened = [];
const reads = { directories: 0, plans: 0, results: 0 };
fs.readdirSync = function (path, ...args) {
  if (path === history) reads.directories++;
  return readdirSync(path, ...args);
};
fs.readFileSync = function (path, ...args) {
  if (typeof path === 'string' && path.startsWith(history + '/')) {
    if (path.endsWith('/plan.json')) {
      reads.plans++;
      opened.push(path.slice(history.length + 1).split('/')[0]);
    }
    if (path.endsWith('/result.json')) reads.results++;
  }
  return readFileSync(path, ...args);
};
syncBuiltinESMExports();

const timer = setTimeout(() => {
  console.error('Timed out waiting for project auto-open', reads);
  app.exit(1);
}, 45000);
app.once('browser-window-created', (_, win) => {
  win.hide();
  const run = (expression) => win.webContents.executeJavaScript(expression);
  async function until(expression) {
    for (let i = 0; i < 150; i++) {
      if (await run('Boolean(' + expression + ')')) return;
      await wait(100);
    }
    throw Error('Timed out: ' + expression);
  }
  win.webContents.once('did-finish-load', async () => {
    try {
      await until("localStorage.getItem('agent-hub-last-project') === " + JSON.stringify(project));
      await until("document.querySelector('button[title=项目管理]')");
      await run("document.querySelector('button[title=项目管理]').click()");
      await until("document.querySelector('button[aria-current=true]')?.title.includes('2 次运行')");
      await until(
        "document.body.innerText.includes('最近运行') && document.body.innerText.includes('result.json 无法读取')",
      );
      // The rendered project card must retain both count and last-run time.
      const startup = { ...reads };
      opened.length = 0;
      addRun(3);
      Object.assign(reads, { directories: 0, plans: 0, results: 0 });
      await run("document.querySelector('button[title=刷新列表]').click()");
      await until("document.querySelector('button[aria-current=true]')?.title.includes('3 次运行')");
      await until("document.body.innerText.includes('entry-3')");
      console.log('Project history reads', { startup, manualRefresh: reads });
      // The damaged row must be retried and the new row read, while the unchanged row is cached.
      assert.deepEqual(opened.sort(), ['20261220-120002-abcd', '20261220-120003-abcd']);
      assert.deepEqual(reads, { directories: 1, plans: 2, results: 2 });
      assert.deepEqual(startup, { directories: 1, plans: 2, results: 2 });
      console.log('PASS one history scan on auto-open, one on refresh, and correct project metadata');
      clearTimeout(timer);
      app.exit(0);
    } catch (error) {
      console.error(error, reads, await run('document.body.innerText.slice(0, 800)').catch(() => null));
      app.exit(1);
    }
  });
});
await import('../dist-electron/main.mjs');
