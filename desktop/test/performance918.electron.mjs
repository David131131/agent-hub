// Same hidden Electron harness for the reference and candidate builds. No global
// shortcuts, no clipboard, no real user data or model credentials.
import { app, dialog, ipcMain, powerMonitor } from 'electron';
import { isolatedDesktop } from './isolatedDesktop.mjs';
import { editorActions } from './editorActions.mjs';
import { sizes, uniqueText, sourcePath, anchors, location } from '../../benchmarks/workspace918/fixtures.mjs';
import { realpathSync, readFileSync, mkdirSync, writeFileSync, existsSync, appendFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { syncBuiltinESMExports } from 'node:module';
import childProcess from 'node:child_process';
import { basename } from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import assert from 'node:assert/strict';
const [build, baseInput, file, mode = 'files', param = ''] = process.argv.slice(2);
const start = Number(process.env.AH_START_MS) || Date.now() - process.uptime() * 1e3;
const base = realpathSync(baseInput);
const version = JSON.parse(readFileSync(join(build, 'desktop/package.json'))).version;
const ref = join(build, 'desktop/dist-electron/main.mjs');
assert(['0.9.17', '0.9.18', '0.9.19', '1.0.0-beta.1', '1.0.0-beta.2'].includes(version));
assert(existsSync(ref) && file);
let guard;
const write = (obj) => {
  if (mode === 'soak' && ['startup', 'burst', 'steady'].includes(obj.metric)) {
    if (guard) guard.refresh();
    else guard = setTimeout(failStalled, 10 * 60e3);
  }
  const line = JSON.stringify({ version, mode, ...obj });
  appendFileSync(file, line + '\n');
  console.log(line.slice(0, 340));
};
app.dock?.hide();
app.commandLine.appendSwitch('enable-precise-memory-info');
let requests = 0;
const timed = mode === 'timeline';
if (timed) {
  for (const method of ['spawn', 'execFile', 'spawnSync', 'execFileSync']) {
    const fn = childProcess[method];
    childProcess[method] = function (...args) {
      const at = Date.now() - start;
      const name = basename(args[0]);
      const end = () => write({ metric: 'process', method, name, at, ms: Date.now() - start - at });
      const result = fn.apply(this, args);
      if (result?.once) result.once('close', end);
      else end();
      return result;
    };
  }
  syncBuiltinESMExports();
}
const original = ipcMain.handle.bind(ipcMain);
ipcMain.handle = (channel, handler) =>
  original(channel, (...args) => {
    requests++;
    if (!timed) return handler(...args);
    const at = Date.now() - start;
    return Promise.resolve(handler(...args)).finally(() =>
      write({ metric: 'ipc', channel, at, ms: Date.now() - start - at }),
    );
  });
process.argv.push('--background');
const { agents, data, projectsDir } = isolatedDesktop({ profile: process.env.AGENT_HUB_BRIDGE_PROFILE, language: 'zh-CN' });
const config = join(data, 'config.json');
const profile = ['history', 'soak', 'activity', 'idle', 'transcript', 'teardown'].includes(mode);
const corpus = profile ? projectsDir : base;
if (!profile) for (const n of sizes) assert.equal(JSON.parse(readFileSync(join(base, 'project-' + n + '.json'))).n, n);
writeFileSync(
  config,
  JSON.stringify({
    ...JSON.parse(readFileSync(config)),
    projectsDir: corpus,
    lead: 'codex',
    reviewer: 'codex',
    enabledAgents: ['codex', 'gemini', 'claude'],
  }),
);
for (const id of Object.keys(agents))
  writeFileSync(
    agents[id].bin,
    `#!/bin/sh
case "$1" in
 --version) echo '${id === 'codex' ? 'codex-cli 0.179.0' : id === 'gemini' ? 'agy 1.6.4' : '2.1.0'}' ;;
 login|auth) echo 'Logged in with fixture' ;;
 usage|models|app-server) exit 1 ;;
 --profile) test "$2 $3 $# " = "headless --help 3 " || echo unexpected >> "$AGENT_HUB_HOME/calls"; exit 1 ;;
 *) echo '${id}' "$1" >> "$AGENT_HUB_HOME/calls"; exit 1 ;;
esac
`,
    { mode: 0o755 },
  );
let scenario;
if (profile) {
  try {
    const { setup } = await import('./load918.mjs');
    scenario = await setup({ corpus, agents, data, mode, param, base, write });
  } catch (error) {
    console.error('Could not prepare the disposable workload', error);
    app.exit(1);
  }
}
app.on('web-contents-created', (_, c) => c.setBackgroundThrottling(false));
dialog.showMessageBox = async (...args) => ({
  response: scenario?.approve?.(args.at(-1)) ? 1 : (args.at(-1).cancelId ?? 0),
});
dialog.showMessageBoxSync = (...args) =>
  args.at(-1).buttons?.[1] === '关闭终端并继续退出' ? 1 : (args.at(-1).cancelId ?? 0);
dialog.showErrorBox = (_title, content) => {
  console.error('Unexpected desktop error', String(content).slice(0, 260));
  app.exit(1);
};
// Count completed rounds, not time spent while the machine was asleep.
function failStalled() {
  console.error('Timeout: no benchmark progress');
  app.exit(1);
}
guard = setTimeout(failStalled, (mode === 'soak' ? 10 : 15) * 60e3);
if (mode === 'soak') {
  assert(Number.isFinite(Number(param)) && Number(param) > 0);
  setTimeout(
    () => {
      console.error('Timeout: overall soak guard');
      app.exit(1);
    },
    Number(param) * 1000 + 12 * 3600e3,
  ).unref();
  app.whenReady().then(() => {
    powerMonitor.on('suspend', () => {
      clearTimeout(guard);
      guard = undefined;
      write({ metric: 'suspend', wallTime: Date.now() });
    });
    powerMonitor.on('resume', () => {
      clearTimeout(guard);
      guard = setTimeout(failStalled, 10 * 60e3);
      write({ metric: 'resume', wallTime: Date.now() });
    });
  });
}
const metrics = () =>
  app.getAppMetrics().reduce(
    (m, item) => {
      m.rss += Math.round(item.memory.workingSetSize / 1024);
      m.cpu += item.cpu.percentCPUUsage;
      m.cumulative += item.cpu.cumulativeCPUUsage || 0;
      return m;
    },
    {
      rss: 0,
      cpu: 0,
      cumulative: 0,
      requests,
      mainCPU: (() => {
        const u = process.cpuUsage();
        return (u.system + u.user) / 1e6;
      })(),
    },
  );
const elapsed = (t) => Math.round((performance.now() - t) * 100) / 100;
app.once('browser-window-created', (_, win) => {
  assert(!win.isVisible());
  win.setFocusable(false);
  win.setIgnoreMouseEvents(true);
  win.setOpacity(0);
  win.hide();
  win.show = win.showInactive = win.focus = () => {};
  win.isFocused = win.isVisible = () => true;
  win.setContentSize(1440, 870);
  const wc = win.webContents,
    api = editorActions(wc);
  const { js, until, button, click } = api;
  const call = (name, ...args) => js(`window.agentHub[${JSON.stringify(name)}](...${JSON.stringify(args)})`);
  const all = (name, expr) =>
    js(
      `(async()=>{const t=performance.now();${expr};return {name:${JSON.stringify(name)},value:performance.now()-t}})()`,
    );
  let last = performance.now(),
    gap = 0;
  const pulse = setInterval(() => {
    const now = performance.now();
    gap = Math.max(gap, now - last);
    last = now;
  }, 16);
  function lag() {
    const g = Math.max(gap, performance.now() - last);
    gap = 0;
    return Math.round(g);
  }
  wc.once('did-finish-load', async () => {
    try {
      const loaded = Date.now() - start;
      const ready =
        'document.querySelector("textarea[aria-label=消息]:not(:disabled)")&&document.querySelector("[aria-label=项目文件]")';
      const early = await js(
        `new Promise((res,rej)=>{let n=0,early;function step(){
        if(!early && document.querySelector('textarea[aria-label="负责人草稿"]'))early=Date.now();
        if(${ready})return res(early||Date.now());if(++n>3500)return rej(new Error("composer unavailable"));setTimeout(step,5)}step()})`,
      );
      const input = Date.now() - start;
      write({ metric: 'startup', loaded, input, early: early - start, lag: lag(), ...metrics() });
      if (mode === 'warm') {
        await wait(1500);
        const readyAgain = () => new Promise((r) => wc.once('did-finish-load', r));
        for (let row = 0; row < (Number(param) || 7); row++) {
          const before = performance.now();
          const end = readyAgain();
          wc.reload();
          await end;
          await js(`new Promise(res=>{const step=()=>${ready}?res(true):setTimeout(step,5);step()})`);
          write({ metric: 'warm', row, value: elapsed(before) });
          await wait(400);
        }
      }
      if (mode === 'cold' || timed || mode === 'warm') {
        await wait(900);
        if (existsSync(join(data, 'calls'))) throw Error(readFileSync(join(data, 'calls'), 'utf8').slice(0, 200));
        write({ metric: 'complete', ...metrics() });
        clearTimeout(guard);
        app.exit(0);
        return;
      }
      const processes = () =>
        app.getAppMetrics().map((m) => ({
          type: m.type,
          elapsed: m.cpu.cumulativeCPUUsage,
          rss: Math.round(m.memory.workingSetSize / 1024),
        }));
      const env = { api, win, wc, processes, metrics, lag, write, call, wait, all };
      if (profile) await scenario.run(env);
      else if (mode === 'retention') {
        const { retention } = await import('./retention918.mjs');
        await retention({ ...env, base, param });
      } else if (mode === 'interaction') {
        const { interact } = await import('./interaction918.mjs');
        await interact({ ...env, base, version });
      } else {
        assert.equal(mode, 'files');
        const list = await call('projectIndex');
        const reps = Number(param) || 7;
        await wait(650);
        for (const n of sizes) {
          const dir = location(base, n);
          const { projectKey } = list.find((p) => p.path === dir);
          assert(projectKey);
          const source = { dir, projectKey };
          const begin = performance.now();
          await call('openProject', dir, true, projectKey);
          const open = elapsed(begin);
          const command = (body) =>
            call('editor', { source, ...body }).then((r) => {
              if (!r.ok) throw Error('editor ' + r.error);
              return r;
            });
          const measure = async (name, row, fn) => {
            lag();
            const t = performance.now();
            const info = await fn();
            const value = elapsed(t);
            write({ metric: name, n, row, value, lag: lag(), ...info });
          };
          write({ metric: 'open', n, value: open });
          await measure('tree', 0, async () => ({
            entries: (await command({ type: 'list', query: {} })).listing.entries.length,
          }));
          for (let i = 0; i < reps; i++) {
            const target = sourcePath(n - 1 - (i % 15));
            await measure('filename', i, async () => {
              const { listing } = await command({ type: 'list', query: { search: target.split('/').at(-1) } });
              return { found: listing.entries.some((x) => x.path === target), partial: !!listing.truncated };
            });
            await measure('read', i, async () => {
              const r = await command({ type: 'read', path: target });
              assert(r.file.text.includes('balance'));
            });
          }
          const content = async (text) => {
            const query = { text, matchCase: false, wholeWord: false };
            return js(`(async()=>{const source=${JSON.stringify(source)},query=${JSON.stringify(query)};
              const start=performance.now();let first;
              if(agentHub.onEditorProgress)query.ticket=crypto.randomUUID();
              const off=agentHub.onEditorProgress?.(ev=>{if(ev.ticket===query.ticket && ev.content?.matches?.length)first??=performance.now()-start;});
              try{
                const r=await agentHub.editor({type:'search',source,query});
                if(!r.ok)throw Error(r.error);
                if(r.content.matches.length)first??=performance.now()-start;
                return {first:Math.round(first||0),files:r.content.files,paths:r.content.matches.map(m=>m.path),partial:r.content.truncated};
              }finally{off?.()}
            })()`);
          };
          for (let i = 0; i < Math.min(reps, 5); i++) {
            await measure('content', i, async () => {
              const { paths, ...info } = await content(i % 2 ? uniqueText.toLowerCase() : uniqueText);
              return {
                ...info,
                found: anchors(n).filter((i) => paths.includes(sourcePath(i))).length,
                expected: anchors(n).length,
              };
            });
          }
          const ignored = await content('ignore-check-only');
          write({ metric: 'excluded', n, found: ignored.paths.length, partial: ignored.partial });
          for (let i = 0; i < Math.min(reps, 6); i++) {
            let repo;
            await measure('git', i, async () => {
              const r = await call('repository', source, { type: 'status' });
              if (!r.ok) throw Error('git status ' + r.reason);
              repo = r.status;
              return { changes: repo.changes.length, partial: repo.hasMore };
            });
            await measure('diff', i, async () => {
              const r = await call('repository', source, {
                type: 'diff',
                path: sourcePath(i),
                revision: repo.revision,
              });
              if (!r.ok) throw Error('git diff ' + r.reason);
              assert(JSON.stringify(r).includes('Updated amount'));
            });
          }
          write({ metric: 'done', n, ...metrics() });
        }
      }
      if (existsSync(join(data, 'calls')))
        throw Error('Unsupported probe ' + readFileSync(join(data, 'calls'), 'utf8').slice(0, 200));
      write({ metric: 'complete', ...metrics() });
      clearTimeout(guard);
      clearInterval(pulse);
      app.exit(0);
    } catch (e) {
      console.error('BENCH FAILED', String(e?.stack || e).slice(0, 550));
      if (!win.isDestroyed()) win.hide();
      await wait(100);
      app.exit(1);
    }
  });
});
await import(pathToFileURL(ref).href);
