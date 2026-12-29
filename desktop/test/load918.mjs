// Desktop load fixture. It runs only after isolatedDesktop has replaced HOME,
// with physical fixture files, synthetic work events and no model connection.
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { readdirSync, statSync, realpathSync, writeFileSync, copyFileSync, constants, mkdirSync } from 'node:fs';
import { join, basename } from 'node:path';
import { spawn } from 'node:child_process';
const now = () => performance.now();
const rounded = (t) => Number(t.toFixed(2));
function folder(dir) {
  mkdirSync(dir, { recursive: true });
  return dir;
}
function identity(dir) {
  const s = statSync(dir, { bigint: true });
  return createHash('sha256')
    .update(realpathSync(dir))
    .update('\0' + s.dev + '\0' + s.ino + '\0' + s.birthtimeNs)
    .digest('hex');
}
export async function setup({ corpus, data, mode, param, write, agents }) {
  const begin = now(),
    places = [];
  const work = folder(join(data, 'workspaces'));
  let count = 0,
    miB = 0,
    origin;
  assert.equal(corpus, join(process.env.HOME, 'projects'));
  assert.match(basename(process.env.HOME), /^hub-(?:smoke|restart)-[\w-]{6}$/);
  for (let i = 0; i < 100; i++) {
    const dir = folder(join(corpus, 'local-' + String(i).padStart(3, '0')));
    if (i === 0) {
      writeFileSync(
        join(dir, 'index.html'),
        '<!doctype html><title>Fixture</title><button id="test">0</button><script src="app.js"></script>',
      );
      writeFileSync(
        join(dir, 'app.js'),
        'let tick=0;\nconst item=document.getElementById("test");\nitem.onclick=()=>{item.textContent=String(++tick);console.log("tick",tick);};\n',
      );
      for (let n = 0; n < 20; n++)
        writeFileSync(
          join(dir, `file${n}.ts`),
          Array.from({ length: 240 }, (_, k) => `export const amount${k} = ${k * n};`).join('\n'),
        );
    }
    const projectKey = identity(dir),
      prefix = join(work, projectKey);
    folder(prefix + '.chats');
    let marker;
    for (let j = 0; j < 10; j++) {
      const conversationId = randomUUID();
      const length = i === 0 && j === 0 ? 10040 : 40;
      const messages = Array.from({ length }, (_, k) => ({
        id: randomUUID(),
        role: k % 2 ? 'lead' : 'user',
        content:
          `local:${i}-${j}-${k}. Check the order index and retain the edits.` + (k === 2 ? ' findHistory918' : ''),
        timestamp: new Date(1735000000000 + i * 20000000 + j * 100000 + k * 1000).toISOString(),
      }));
      count += length;
      const chat = {
        conversationId,
        conversationTitle: `Order project ${i}/${j}`,
        messages,
        liveTasks: [],
        runWarnings: [],
        runId: null,
        runMode: null,
        meetingEnabled: false,
      };
      if (!j) {
        marker = messages.at(-1).content.split('.')[0];
        const media = join(folder(join(prefix + '.media', conversationId)), randomUUID() + '.bin');
        if (origin) copyFileSync(origin, media, constants.COPYFILE_FICLONE);
        else {
          writeFileSync(media, Buffer.alloc(10 * 1024 * 1024, 0x27));
          origin = media;
        }
        miB += statSync(media).size / (1024 * 1024);
      }
      writeFileSync(j ? join(prefix + '.chats', conversationId + '.json') : prefix + '.json', JSON.stringify(chat));
    }
    places.push({ dir, marker, projectKey });
  }
  if (mode === 'transcript') {
    const { localAnswer } = await import('./transcript918.mjs');
    writeFileSync(agents.codex.bin, localAnswer, { mode: 0o755 });
  }
  assert.equal(count, 50000);
  write({ metric: 'seed', messages: count, mediaMiB: miB, ms: rounded(now() - begin) });
  return {
    approve(info) {
      return info.buttons?.[1] === '打开终端' && info.detail?.includes(places[0].dir);
    },
    async run({ api, win, wc, metrics, processes, lag, write, call, wait }) {
      const { js, button, click, until, get, open } = api;
      async function select(idx, measure = true) {
        const { dir, marker } = places[idx];
        const selector = `button[title="${dir}"]`;
        await until('!!' + get(selector));
        lag();
        const value = await js(`new Promise((res,rej)=>{
          const st=performance.now(),d=${JSON.stringify(dir)},m=${JSON.stringify(marker)};
          ${get(selector)}.click();
          const check=()=>{
            if(localStorage.getItem("agent-hub-last-project")===d && document.body.textContent.includes(m)&&
               document.querySelector("textarea[aria-label=消息]:not(:disabled)"))
              return requestAnimationFrame(()=>res(performance.now()-st));
            if(performance.now()-st>15000)return rej(Error("project marker missing "+m+" "+document.body.innerText.slice(-260)));
            setTimeout(check,5);
          };check()})`);
        if (measure) write({ metric: idx ? 'switchSmall' : 'switchLarge', idx, value: rounded(value), lag: lag() });
      }
      const input = async (row, duration = 'input') => {
        lag();
        const value = await js(`new Promise((done)=>{
          const el=document.querySelector('textarea[aria-label=消息]:not(:disabled)');
          const started=performance.now();
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,el.value+"x");
          el.dispatchEvent(new Event('input',{bubbles:true}));
          requestAnimationFrame(()=>requestAnimationFrame(()=>done(performance.now()-started)));
        })`);
        write({ metric: duration, row, value: rounded(value), lag: lag() });
      };
      await wait(800);
      const start = await js('localStorage.getItem("agent-hub-last-project")');
      if (start === places[0].dir) await select(1, false);
      await select(0);
      const heap = () => js('performance.memory?.usedJSHeapSize/1048576');
      const stats = async () => ({
        ...metrics(),
        heap: Math.round(await heap()),
        nodes: await js("document.getElementsByTagName('*').length"),
      });
      if (mode === 'transcript') {
        const { measureLog } = await import('./transcript918.mjs');
        return measureLog({ call, wc, js, select, places, lag, write, data });
      }
      if (mode === 'idle') {
        await wait(1600);
        const inspect = async (row) => {
          const info = await js(`(()=>{const list=document.getAnimations().map(a=>a.animationName || 'script');
          return {shown:document.visibilityState,focus:document.hasFocus(), animations:[...new Set(list)], playing:list.length,
            active:document.activeElement?.tagName}})()`);
          write({
            metric: row === 0 ? 'idleStart' : row === 1 ? 'idle' : 'instrument',
            row,
            ...info,
            processes: processes(),
            ...(await stats()),
          });
        };
        await inspect(0);
        await wait(5000);
        await inspect(1);
        if (param === 'diagnose') {
          await js('document.getAnimations().forEach(a=>a.pause())');
          await wait(5000);
          await inspect(2);
          await js('document.activeElement.blur()');
          await wait(5000);
          await inspect(3);
        }
        return;
      }
      if (mode === 'history') {
        for (let i = 0; i < 20; i++) await input(i);
        for (let i = 0; i < 9; i++) {
          if (i === 5) await wait(1400);
          lag();
          const t = now();
          const res = await call('workspaceSearch', { query: i % 2 ? 'FindHistory918' : 'findHistory918' });
          write({
            metric: 'history',
            row: i,
            value: rounded(now() - t),
            lag: lag(),
            hits: res.total,
            partial: res.incomplete,
          });
          assert.equal(res.total, 1000);
        }
        for (let i = 0; i < 10; i++) {
          await select((i % 5) + 1);
          await select(0);
        }
        write({ metric: 'historyReady', ...(await stats()) });
        return;
      }
      await stress({ api, win, wc, metrics, lag, write, call, wait, input, stats, places, mode, param });
    },
  };
}

async function stress({ api, win, wc, lag, write, call, wait, input, stats, places, mode, param }) {
  const { js, until, get, click, open, button } = api;
  const { dir, projectKey } = places[0];
  const locate = () => win.contentView.children.find((v) => v.webContents && !v.webContents.isDestroyed())?.webContents;
  const tool = (id) => click(`[data-tool="${id}"]`);
  const tab = (n) => click(`[data-editor-tab][title="file${n}.ts"]`);
  const waitFor = async (fn, what) => {
    const t = now();
    while (!(await fn())) {
      if (now() - t > 10000) throw Error('Timeout: ' + what);
      await wait(40);
    }
  };
  await wait(1500);
  write({ metric: 'idleStart', ...(await stats()) });
  await wait(5000);
  write({ metric: 'idle', ...(await stats()) });
  await button('项目文件');
  await until('!!document.querySelector("[aria-label=像素工位]")');
  const init = now();
  for (let i = 0; i < 20; i++) await open(`file${i}.ts`);
  assert.equal(await js('document.querySelectorAll("[data-editor-tab]").length'), 20);
  write({ metric: 'tabs', value: rounded(now() - init), ...(await stats()) });
  await js(`(()=>{window._terms=[];window._exited=[];
    window._release=agentHub.onTerminal(e=>{
      if(e.type==='data'&&!window._terms.includes(e.id))window._terms.push(e.id);
      if(e.type==='exit')window._exited.push(e.id);
    })
  })()`);
  await tool('terminal');
  for (const n of [1, 2]) {
    await button('新建终端');
    await until(
      `document.querySelectorAll("[data-ade-terminal] .running").length===${n} && window._terms.length===${n}`,
    );
  }
  const terms = await js('window._terms');
  const send = async (data) => {
    for (const id of terms) assert(await call('terminal', { dir, projectKey, id, type: 'input', data }));
  };
  await send("printf 'connected 918\\n'\r");
  await until(`document.querySelector('[data-pty="2"] .xterm-rows')?.innerText.includes("connected 918")`);
  if (mode === 'teardown') {
    // These PIDs belong to this fixture's two real PTYs. Observe only.
    const shells = () =>
      readdirSync(dir).flatMap((name) => {
        const match = name.match(/^test-terminal-(\d+)\.pid$/);
        return match && Number(match[1]) > 1 ? [Number(match[1])] : [];
      });
    await send('printf ready > test-terminal-$$.pid\r');
    await waitFor(() => shells().length === 2, 'shells started');
    const pids = shells();
    win.destroy();
    await waitFor(() => wc.isDestroyed(), 'web contents released');
    await waitFor(
      () =>
        pids.every((pid) => {
          try {
            process.kill(pid, 0);
            return false;
          } catch (e) {
            return e.code === 'ESRCH';
          }
        }),
      'both PTYs released after destruction',
    );
    write({ metric: 'destroyed', terminals: pids.length });
    return;
  }
  await tool('run');
  const entry = '[data-ade-run] select';
  await until(get(entry) + '?.querySelector("option[value=\\"html:index.html\\"]")');
  await js(
    `(()=>{const el=${get(entry)};el.value="html:index.html";el.dispatchEvent(new Event("change",{bubbles:true}))})()`,
  );
  await button('调试');
  await waitFor(
    async () =>
      !!locate() &&
      !!(await locate()
        .executeJavaScript('!!document.querySelector("#test")')
        .catch(() => false)),
    'debug preview',
  );
  await until('!!document.querySelector(".hub-stop-dot")');
  const started = now();
  const wall = Date.now();
  let crashed = false;
  wc.on('render-process-gone', () => {
    crashed = true;
  });
  const streams = ['codex', 'gemini', 'claude'].map((member, i) => {
    const info = { id: randomUUID(), requestId: randomUUID(), member, title: 'Offline ' + i, message: 'Waiting' };
    const proc = spawn(
      process.execPath,
      [
        '-e',
        `const rl=require('node:readline').createInterface({input:process.stdin});
      rl.on('line',n=>process.stdout.write("test "+n+" completed\\n"));`,
      ],
      {
        cwd: dir,
        env: { ELECTRON_RUN_AS_NODE: '1', HOME: process.env.HOME },
        stdio: ['pipe', 'pipe', 'ignore'],
      },
    );
    return { info, proc, count: 0, closed: new Promise((res) => proc.once('exit', res)) };
  });
  const progress = () =>
    !wc.isDestroyed() &&
    wc.send('hub:workChanged', dir, { ...streams[0].info, others: streams.slice(1).map((s) => s.info) });
  for (const item of streams)
    item.proc.stdout.on('data', (data) => {
      item.count += String(data).split('\n').length - 1;
      item.info.message = '已完成测试 ' + item.count;
      progress();
    });
  const cycles = mode === 'soak' ? Math.ceil(Number(param) / 60) : Number(param) || 3;
  let sent = 0;
  try {
    for (let row = 0; row < cycles; row++) {
      lag();
      await stats();
      const begin = now();
      const watching = js(`new Promise(done=>{const intervals=[];let last=performance.now();
        const id=setInterval(()=>{const t=performance.now();intervals.push(t-last);last=t},16);
        setTimeout(()=>{clearInterval(id);done(Math.max(...intervals))},4000)})`);
      await send(`for n in {1..600}; do printf 'fixture ${row} row %s\\n' "$n"; done\r`);
      let batch = 0;
      const timer = setInterval(() => {
        batch++;
        sent++;
        for (const item of streams) item.proc.stdin.write(String(sent) + '\n');
        if (batch === 40) clearInterval(timer);
      }, 80);
      try {
        for (let i = 0; i < 10; i++) {
          const n = (i * 7 + row * 11) % 20;
          const time = await js(`new Promise((res,rej)=>{
            const el=document.querySelector('[data-editor-tab][title="file${n}.ts"]');
            const t=performance.now();
            el.click();
            function see(){
              if(document.querySelector('[data-code-path="file${n}.ts"] .cm-content'))return requestAnimationFrame(()=>res(performance.now()-t));
              if(performance.now()-t>8000)return rej(Error("tab not ready"));
              setTimeout(see,5)
            }see()
          })`);
          if (mode !== 'soak' || !row) write({ metric: 'tabSwitch', row, i, value: rounded(time) });
          await input(row * 10 + i, 'busyInput');
          await wait(245);
        }
        await waitFor(() => batch === 40 && streams.every((s) => s.count === sent), 'progress delivered');
      } finally {
        clearInterval(timer);
      }
      const tick = await locate().executeJavaScript(
        'document.querySelector("#test").click();Number(document.querySelector("#test").textContent)',
      );
      assert.equal(tick, row + 1);
      const maxFrame = await watching;
      assert(!crashed);
      assert.equal(await js('window._exited.length'), 0);
      assert.equal(await js('document.querySelectorAll("[data-editor-tab]").length'), 20);
      write({
        metric: 'burst',
        row,
        lag: lag(),
        frame: rounded(maxFrame),
        events: sent * 3,
        seconds: rounded((now() - started) / 1000),
        ...(await stats()),
      });
      if (mode === 'soak') {
        const hit = await call('workspaceSearch', { query: 'findHistory918' });
        assert.equal(hit.total, 1000);
        const res = await call('editor', {
          type: 'search',
          source: { dir, projectKey },
          query: { text: 'amount238', matchCase: true, wholeWord: true },
        });
        assert.equal(res.content.matches.length, 20);
        await wait(Math.max(100, 60000 - (now() - begin)));
      } else await wait(1500);
      write({
        metric: 'steady',
        row,
        seconds: rounded((now() - started) / 1000),
        wall: (Date.now() - wall) / 1000,
        ...(await stats()),
      });
    }
  } finally {
    for (const item of streams) item.proc.stdin.end();
    const exits = await Promise.all(streams.map((s) => s.closed));
    assert.deepEqual(exits, [0, 0, 0]);
    if (!wc.isDestroyed()) wc.send('hub:workChanged', dir);
  }
  await button('停止运行');
  await waitFor(() => !locate(), 'release preview');
  await send('exit\r');
  await until('window._exited.length===2');
  await js('void window._release()');
  write({
    metric: 'closed',
    children: streams.length,
    terminals: terms.length,
    previews: 1,
    seconds: rounded((now() - started) / 1000),
    ...(await stats()),
  });
}
