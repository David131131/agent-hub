// Measure the actual controls, including debounce, visual updates and IPC. The
// older version cannot reach the tail of the repository. Keep its counts and
// incomplete flag rather than calling a partial or empty search "fast".
import assert from 'node:assert/strict';
import { uniqueText, sourcePath, anchors, location } from '../../benchmarks/workspace918/fixtures.mjs';

export async function interact({ api, lag, wait, write, base, version, metrics }) {
  const { js, get, until, click, button, set } = api;
  const search = '[data-ade-search] input[aria-label="搜索文件内容"]';
  const names = 'input[aria-label="搜索文件名"]';
  const status = '[data-ade-search] [role="status"]';
  const marker = 'textarea[aria-label=消息]:not(:disabled)';
  const title = (n) => 'button[title="' + location(base, n) + '"]';
  const current = version !== '0.9.17';
  const pick = async (n) => {
    const start = performance.now();
    await click(title(n));
    await until(
      `localStorage.getItem("agent-hub-last-project")===${JSON.stringify(location(base, n))} && !!${get(marker)}`,
    );
    return Math.round(performance.now() - start);
  };
  const input = async () => {
    const time = await js(`new Promise(done=>{
      const el=${get(marker)};
      const t=performance.now();
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,el.value+'x');
      el.dispatchEvent(new Event('input',{bubbles:true}));
      requestAnimationFrame(()=>requestAnimationFrame(()=>done(performance.now()-t)));
    })`);
    return Number(time.toFixed(2));
  };
  const finished = async () => until(`${get(status)}?.textContent.includes("找到")`, 60000);
  const n = 100000;
  await wait(650);
  // Always switch from the same small project, whatever the startup order.
  await pick(1000);
  lag();
  const switched = await pick(n);
  await button('项目文件');
  await until('!!' + get('[data-editor-path="src"]'));
  await click('[data-tool="find"]');
  await until('!!' + get(search));
  write({ metric: 'interactive', n, switched, lag: lag() });
  for (let i = 0; i < 4; i++) {
    lag();
    const r = await js(`new Promise((done,reject)=>{
      const start=performance.now();
      const el=${get(search)};
      const term=${JSON.stringify(i % 2 ? uniqueText.toLowerCase() : uniqueText)};
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,term);
      el.dispatchEvent(new Event('input',{bubbles:true}));
      let first=null,maxFrame=0,last=start,edited=false;
      const observe=()=>{
        const time=performance.now(),ms=Math.round(time-start);
        if(ms>65000)return reject(Error("search timed out"));
        maxFrame=Math.max(time-last,maxFrame);last=time;
        const path=${get(status)}?.innerText||"";
        const hits=[...document.querySelectorAll("[data-find-line]")];
        if(path.includes("搜索中")||!hits.length) edited=true;
        if(edited && hits.length && first===null) first=ms;
        if(edited&&path.includes("找到")){
          done({first,value:ms,frame:Math.round(maxFrame),paths:hits.map(b=>b.querySelector("span span").innerText),
            partial:path.includes("上限")});
          return;
        }
        requestAnimationFrame(observe);
      };
      requestAnimationFrame(observe);
    })`);
    const { paths, ...data } = r;
    const found = anchors(n).filter((k) => paths.includes(sourcePath(k))).length;
    write({ metric: 'uiContent', n, row: i, found, expected: anchors(n).length, ...data, lag: lag() });
    if (current) {
      assert.equal(found, 5);
      assert(!r.partial);
    }
  }
  // Alternate an absent word and a dense query. Neither the previous input
  // nor a late old listing can replace the last query's result or target.
  // Use a root file as the final target so even a capped baseline can reach it.
  const exact = 'counter.js';
  await set(
    names,
    sourcePath(n - 1)
      .split('/')
      .at(-1),
  );
  await wait(95);
  await set(names, exact.split('/').at(-1));
  await until('[...document.querySelectorAll(\'[data-editor-path="' + exact + '"]\')].some(item => item.offsetWidth)');
  lag();
  for (let j = 0; j < 12; j++) {
    await set(search, 'no-such-anchor-' + j);
    await wait(105);
    const value = await input();
    write({ metric: 'whileSearching', n, row: j, value, lag: lag() });
  }
  await set(search, 'document.title=');
  await until(
    `!!${get('[data-find-line]')} && ${get('[data-find-line]')}.innerText.includes(${JSON.stringify(exact)})`,
    60000,
  );
  await finished();
  await wait(220);
  assert.deepEqual(await js(`[...document.querySelectorAll('[data-find-line] span span:first-child')].map(x=>x.textContent)`), [
    exact,
  ]);
  assert.equal(await js(get(names) + '.value'), exact.split('/').at(-1));
  assert.equal(await js(get(marker) + '.value.endsWith("xxxxxxxxxxxx")'), true);
  await click('[data-find-line]');
  await until('!!' + get('[data-code-path="' + exact + '"]'));
  await set(search, 'not-in-this-project-either');
  await wait(110);
  const back = await pick(1000);
  await until('!' + get('[data-editor-workspace]'));
  await wait(180);
  assert.equal(await js('!!' + get('[data-code-path="' + exact + '"]')), false);
  assert.equal(await js(get(marker) + '.value'), '');
  write({ metric: 'races', n, value: back, lag: lag(), ...metrics() });
}
