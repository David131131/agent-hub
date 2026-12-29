// After desktop:build, run with desktop/node_modules/.bin/electron desktop/test/teamQuota.electron.mjs.
// Exercise the real renderer, IPC and project config with offline CLI fixtures.
import { app, ipcMain } from 'electron';
import { isolatedDesktop } from './isolatedDesktop.mjs';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import assert from 'node:assert/strict';

const { data, projectsDir, agents } = isolatedDesktop({ profile: process.env.AGENT_HUB_BRIDGE_PROFILE });
const config = JSON.parse(fs.readFileSync(join(data, 'config.json'), 'utf8'));
fs.writeFileSync(join(data, 'config.json'), JSON.stringify({
  ...config, lead: 'codex', reviewer: 'codex', enabledAgents: ['codex', 'gemini', 'claude'],
}));
const a = join(projectsDir, 'alpha');
const b = join(projectsDir, 'beta');
for (const path of [a, b]) fs.mkdirSync(path, { recursive: true });
const delay = join(data, 'slow');
const started = join(data, 'probe-started');
const finished = join(data, 'probe-finished');
const script = `#!/bin/sh
case "$1" in
  --version)
    if [ -f "$AGENT_HUB_HOME/slow" ]; then
      touch "$AGENT_HUB_HOME/probe-started"
      sleep 1.2
      touch "$AGENT_HUB_HOME/probe-finished"
    fi
    echo '1.6.5' ;;
  usage) echo '{"status":"SUCCESS","command":{"data":{"groups":[{"buckets":[{"id":"weekly","window":"weekly","remaining_fraction":0.83}]}]}}}' ;;
  auth) echo '{"loggedIn":true}' ;;
  login) echo 'Logged in with fixture' ;;
  *) exit 1 ;;
esac
`;
for (const id of ['claude', 'codex', 'gemini']) fs.writeFileSync(agents[id].bin, script, { mode: 0o755 });
let scans = 0;
const readDir = fs.readdirSync;
fs.readdirSync = (path, ...args) => {
  if (path === join(data, 'runs')) scans++;
  return readDir(path, ...args);
};
syncBuiltinESMExports();

// Hold one completed refresh across a team change and two project switches.
let probes = 0;
let pending = 0;
let delayNextQuota = false;
let rejectSave = false;
let detectFinished = 0;
let releaseQuota;
const requests = [];
const catalogs = [];
const handle = ipcMain.handle.bind(ipcMain);
ipcMain.handle = (channel, listener) => handle(channel, async (...args) => {
  if (channel === 'hub:saveTeam' && rejectSave) throw Error('fixture rejected team save');
  if (channel === 'hub:detectAgents') probes++;
  if (channel === 'hub:listModels') catalogs.push(args[1]);
  if (channel === 'hub:getQuotas') requests.push({ dir: args[2], providers: args[3] });
  pending++;
  try {
    const result = await listener(...args);
    if (channel === 'hub:getQuotas' && delayNextQuota) {
      delayNextQuota = false;
      await new Promise(resolve => { releaseQuota = resolve; });
      // Mark an old reading for a provider the new team still has.
      return result.map(q => q.id === 'codex'
        ? { ...q, available: true, buckets: [{ id: 'old', window: 'weekly', remainingFraction: 0.17 }] }
        : q);
    }
    return result;
  } finally {
    if (channel === 'hub:detectAgents') detectFinished = performance.now();
    pending--;
  }
});

async function settle() {
  for (let i = 0; i < 250; i++) {
    await wait(20);
    if (pending === 0) return;
  }
  throw Error('Timed out draining IPC calls');
}

const benchmark = process.argv.includes('--benchmark');
const timer = setTimeout(() => app.exit(1), benchmark ? 150000 : 45000);
app.once('browser-window-created', (_, win) => {
  win.hide();
  const run = expression => win.webContents.executeJavaScript(expression);
  const until = async expression => {
    for (let i = 0; i < 450; i++) {
      if (await run('Boolean(' + expression + ')')) return;
      await wait(20);
    }
    throw Error('Timed out: ' + expression);
  };
  const summary = "document.querySelector('button[aria-label^=团队状态和剩余额度]')?.ariaLabel";
  const team = "document.querySelector('[data-project-tools] button[title^=项目团队]')";
  const headerTeam = "document.querySelector('header button[title^=项目团队]')";
  const dialog = "document.querySelector('dialog[aria-label=项目团队][open]')";
  const hasGemini = summary + "?.includes('Gemini')";
  const select = async path => {
    await run('[...document.querySelectorAll("button")].find(b=>b.title===' + JSON.stringify(path) + ').click()');
    await until("localStorage.getItem('agent-hub-last-project')===" + JSON.stringify(path));
    await until(summary + "?.includes('Codex')");
  };
  win.webContents.once('did-finish-load', async () => {
    try {
      await until(hasGemini);
      assert.doesNotMatch(await run(summary), /Claude/, 'unsupported quota stays hidden for a connected native member');
      assert.equal(await run("localStorage.getItem('agent-hub-last-project')"), a);
      assert.deepEqual(catalogs, [a], 'auto-open must only load the project catalog');
      await settle();
      delayNextQuota = true;
      await run("window.dispatchEvent(new Event('focus'))");
      for (let i = 0; i < 250 && !releaseQuota; i++) await wait(10);
      assert.ok(releaseQuota, 'a refresh was issued for the original team');
      await run("document.querySelector('button[aria-label=设置][aria-expanded=false]')?.click()");
      await run(team + '.click()');
      await until(dialog);
      assert.ok(await run(dialog + ".querySelector('button[title^=Claude][aria-pressed=true]') !== null"), 'Claude Code remains on the team');
      await run(dialog + ".querySelector('button[title^=Gemini][aria-pressed=true]').click()");
      assert.ok(await run(hasGemini), 'unsaved edits must not change the sidebar');
      await run("[..." + dialog + ".querySelectorAll('button')].find(b=>b.innerText.trim()==='取消').click()");
      await until('!' + dialog);
      assert.ok(await run(hasGemini));
      await until("document.querySelector('button[aria-label=设置][aria-expanded=false]') && " + headerTeam);
      await run(headerTeam + '.click()');
      await until(dialog);
      assert.equal(await run("document.querySelectorAll('dialog[aria-label=项目团队][open]').length"), 1);
      await run(dialog + ".querySelector('button[title^=Gemini][aria-pressed=true]').click()");
      rejectSave = true;
      await run("[..." + dialog + ".querySelectorAll('button')].find(b=>b.innerText.trim()==='保存团队').click()");
      await until(dialog + ".innerText.includes('fixture rejected team save')");
      assert.ok(await run(dialog + ".querySelector('button[title^=Gemini][aria-pressed=false]') !== null"));
      assert.ok(await run(hasGemini), 'failed save must not remove Gemini');
      rejectSave = false;
      console.log('PASS unsaved and rejected teams keep previous quota, failed draft remains editable');
      const previousProbes = probes;
      requests.length = 0;
      fs.writeFileSync(delay, 'wait');
      const start = performance.now();
      await run("[..." + dialog + ".querySelectorAll('button')].find(b=>b.innerText.trim()==='保存团队').click()");
      await until('!' + dialog);
      const elapsed = Math.round(performance.now() - start);
      const blocked = fs.existsSync(finished);
      const saved = await run(summary);
      console.log('Save click to dialog close (ms)', elapsed, 'summary', saved, 'probe finished', blocked);
      assert.match(saved, /Codex/);
      assert.doesNotMatch(saved, /Gemini/);
      assert.equal(blocked, false, 'saving must not wait for a slow CLI');
      for (let i = 0; i < 250 && (!fs.existsSync(started) || !requests.length); i++) await wait(10);
      assert.ok(fs.existsSync(started), 'the slow CLI actually started');
      assert.ok(probes > previousProbes);
      assert.deepEqual(requests.at(-1), { dir: a, providers: ['claude', 'codex'] });
      fs.unlinkSync(delay);
      scans = 0;
      await select(b);
      await until(hasGemini);
      await select(a);
      assert.equal(await run(hasGemini), false);
      releaseQuota();
      await settle();
      assert.ok(fs.existsSync(finished));
      assert.equal(await run(hasGemini), false, 'late replies must not resurrect a removed account');
      assert.doesNotMatch(await run(summary), /17%/, 'an old quota response must not replace the current reading');
      assert.equal(scans, 0, 'switching between listed projects should reuse the history overview');
      await run("document.querySelector('button[aria-label=设置][aria-expanded=false]')?.click()");
      await run(team + '.click()');
      await until(dialog);
      await run("[..." + dialog + ".querySelectorAll('button')].find(b=>b.innerText.trim()==='恢复跟随配置').click()");
      await until('!' + dialog);
      await until(hasGemini);
      await settle();
      assert.deepEqual(requests.at(-1), { dir: a, providers: ['claude', 'codex', 'gemini'] });
      console.log('PASS team removal, project switching, late detection, reset to inherited team');
      if (benchmark) {
        // Observe DOM updates in the renderer, independently of the host's polling interval.
        const samples = { feedback: [], closed: [], detection: [] };
        fs.writeFileSync(delay, 'wait');
        for (let i = 0; i < 30; i++) {
          const expectGemini = i % 2 === 1;
          await run("document.querySelector('button[aria-label=设置][aria-expanded=false]')?.click()");
          await run(team + '.click()');
          await until(dialog);
          await run(dialog + ".querySelector('button[title^=Gemini]').click()");
          await until(dialog + ".querySelector('button[title^=Gemini][aria-pressed=" + JSON.stringify(String(expectGemini)) + "]')");
          const before = probes;
          const hostStart = performance.now();
          const elapsed = await run(`new Promise(resolve => {
            const node = ${dialog};
            const button = [...node.querySelectorAll('button')].find(b => b.innerText.trim() === '保存团队');
            let feedback;
            const watcher = new MutationObserver(() => {
              if (button.disabled || button.innerText.includes('保存中')) feedback ??= performance.now() - start;
              if (node.open && node.isConnected) return;
              watcher.disconnect();
              const closed = performance.now() - start;
              resolve({ feedback: feedback ?? closed, closed });
            });
            watcher.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['open','disabled'] });
            const start = performance.now();
            button.click();
          })`);
          samples.feedback.push(elapsed.feedback);
          samples.closed.push(elapsed.closed);
          for (let j = 0; j < 250 && probes === before; j++) await wait(10);
          assert.ok(probes > before);
          await settle();
          assert.ok(detectFinished > hostStart);
          samples.detection.push(detectFinished - hostStart);
          assert.equal(await run(hasGemini), expectGemini);
        }
        for (const [name, times] of Object.entries(samples)) {
          times.sort((x, y) => x - y);
          console.log(name, '(ms), 30 samples, 1.2s CLI delay', {
            median: (times[14] + times[15]) / 2, p95: times[28], max: times[29],
          });
        }
      }
      clearTimeout(timer);
      app.exit(0);
    } catch (error) {
      console.error(error, await run('document.body.innerText.slice(0,650)').catch(() => null));
      app.exit(1);
    }
  });
});
await import('../dist-electron/main.mjs');
