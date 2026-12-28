// Run with Electron after desktop:build. This exercises the actual renderer,
// preload, Git, code navigation, PTYs and Chromium debugger with an isolated offline profile.
import { execFileSync } from 'node:child_process';
import { createConnection } from 'node:net';
import { app, dialog, nativeImage } from 'electron';
import { isolatedDesktop } from './isolatedDesktop.mjs';
import { editorActions } from './editorActions.mjs';
import { existsSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import assert from 'node:assert/strict';
app.dock?.hide();
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');
if (process.platform === 'darwin') process.argv.push('--background');
const out = process.argv[2];
const english = process.argv.includes('--english');
const { agents, projectsDir, data } = isolatedDesktop({ language: english ? 'en' : 'zh-CN' });
const config = join(data, 'config.json');
writeFileSync(
  config,
  JSON.stringify({
    ...JSON.parse(readFileSync(config)),
    lead: 'codex',
    reviewer: 'codex',
    enabledAgents: ['codex', 'gemini'],
  }),
);
for (const id of ['codex', 'gemini']) {
  writeFileSync(
    agents[id].bin,
    `#!/bin/sh
case "$1" in
 --version) echo '${id === 'codex' ? 'codex-cli 0.179.0' : 'agy 1.6.4'}' ;;
 login) echo 'Logged in with fixture' ;;
 usage|models|app-server) exit 1 ;;
 *) echo unexpected >> "$AGENT_HUB_HOME/calls"; exit 1 ;;
esac
`,
    { mode: 0o755 },
  );
}

const dir = join(projectsDir, 'Orbit');
const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
mkdirSync(join(dir, 'web'), { recursive: true });
writeFileSync(
  join(dir, 'web/index.html'),
  `<!DOCTYPE html>
<html lang="en">
<meta charset="UTF-8">
<title>Orbit · Overview</title>
<style>
  body{margin:0; color:#183c3c;background:#edf6f0;font:14px system-ui}
  main{margin:6% auto;width:86%;line-height:1.65}
  header{display:flex;align-items:center;gap:8px;font-weight:600}
  b{background:#176b5c;display:inline-block;width:15px;height:15px;border-radius:50%;box-shadow:6px -3px #a6d6a7;margin-right:5px}
  small{margin-left:auto;opacity:.75}section{background:white;margin:16px 0;padding:18px 22px;border-radius:18px}
  h1{margin:0;font-size:32px;letter-spacing:-1px;line-height:1.5}
  p{margin:8px 0;display:flex;justify-content:space-between}
  button{background:#146858;border:0;color:white;border-radius:50px;font:600 13px system-ui;padding:10px 18px;cursor:pointer}
  i{height:6px;display:block;border-radius:4px;margin:12px 0;background:linear-gradient(to right,#409482 55%,#c1e3c3 55% 77%,#fce6bd 77%)}
</style>
<main>
  <header><b></b>Orbit <small>Monthly overview</small></header>
  <section>
    Available balance
    <h1 id="balance">$2,480.00</h1>
    <i></i>
    <p>Essentials <span>$1,210</span></p>
    <p>Travel <span>$410</span></p>
  </section>
  <button>Update balance</button>
</main>
<script src="calc.js"></script>
</html>
`,
);
const code = `const balance = document.querySelector('#balance')
const button = document.querySelector('button')
const deposit = 240

function updateBalance() {
  const subtotal = 2480 + deposit
  const fee = 2
  const total = subtotal - fee
  balance.textContent = '$' + total.toFixed(2)
  console.error('Uncategorized expense')
}

button.addEventListener('click', updateBalance)
`;
writeFileSync(join(dir, 'web/calc.js'), code);
writeFileSync(
  join(dir, 'server.js'),
  `const http = require('node:http')

function home(request, response) {
  response.setHeader('Content-Type', 'text/html')
  response.end('<main>Node preview running</main>')
}

const server = http.createServer(home)
server.listen(Number(process.env.PORT), '127.0.0.1')
`,
);
writeFileSync(join(dir, 'main.py'), 'def total():\n    raise ValueError("Monthly total is missing")\n\ntotal()\n');
writeFileSync(join(dir, 'README.md'), '# Orbit\n\nA small budget tracker.\n');
writeFileSync(
  join(dir, 'package.json'),
  JSON.stringify({ name: 'orbit', version: '0.1.0', scripts: { start: 'node server.js' } }),
);
git('init', '-q', '-b', 'main');
git('config', 'user.name', 'Workspace Test');
git('config', 'user.email', 'test@example.invalid');
git('add', '.');
git('commit', '-qm', 'Create balance page');
const approved = [];
dialog.showMessageBox = async (...args) => {
  const info = args.at(-1),
    action = info.buttons?.[1];
  const accept =
    info.detail?.includes(dir) && ['仅提交所选文件', '打开终端', '信任并启动', '创建并切换分支'].includes(action);
  if (!accept) console.warn('unexpected prompt', info);
  else approved.push(action);
  return { response: accept ? 1 : (info.cancelId ?? 0) };
};
dialog.showMessageBoxSync = (...args) => {
  const info = args.at(-1);
  if (info.buttons?.[1] === '关闭终端并继续退出') return 1;
  console.error('Unexpected sync prompt in isolated profile', info.message);
  return info.cancelId ?? 0;
};
const timer = setTimeout(() => {
  console.error('test timed out');
  app.exit(1);
}, 115000);
const awaitCondition = async (check, message, ms = 7000) => {
  const limit = Date.now() + ms;
  do {
    if (await check()) return;
    await wait(40);
  } while (Date.now() < limit);
  throw Error('Timed out: ' + message);
};
const listening = (port) =>
  new Promise((resolve) => {
    const connection = createConnection({ port, host: '127.0.0.1' });
    connection.on('connect', () => {
      connection.destroy();
      resolve(true);
    });
    connection.on('error', () => resolve(false));
  });

// A hidden NSWindow can throttle its children indefinitely. Render only
// these fixture webContents offscreen, without showing or activating the app.
app.on('web-contents-created', (_, contents) => contents.setBackgroundThrottling(false));
app.once('browser-window-created', (_, win) => {
  // Run entirely in the background. Never put the test terminal under the
  // user's keyboard. Simulate foreground eligibility in this host only.
  if (process.platform === 'darwin') assert.equal(win.isVisible(), false);
  win.setFocusable(false);
  win.setIgnoreMouseEvents(true);
  win.setOpacity(0);
  win.hide();
  win.show = () => {};
  win.focus = () => {};
  win.isFocused = () => true;
  win.isVisible = () => true;
  win.setContentSize(1460, 870);
  const wc = win.webContents,
    events = editorActions(wc);
  const { js, until, get, click, button, open, selectLine, set } = events;
  const key = (key, options = {}) =>
    js(
      `(document.activeElement||document.body).dispatchEvent(new KeyboardEvent("keydown",${JSON.stringify({ key, metaKey: process.platform === 'darwin', ctrlKey: process.platform !== 'darwin', cancelable: true, bubbles: true, ...options })}))`,
    );
  const tool = (id) => click('[data-tool="' + id + '"]');
  const preview = () => win.contentView.children.find((v) => v.webContents && !v.webContents.isDestroyed());
  const see = (expression) =>
    awaitCondition(
      async () =>
        !!preview() &&
        !!(await preview()
          .webContents.executeJavaScript(expression)
          .catch(() => false)),
      expression,
    );
  const errors = [];
  wc.on('console-message', (event) => {
    if (event.level === 'error' && !event.message.includes('favicon')) errors.push(event.message.slice(0, 500));
  });
  const capture = async (contents, width, height) => {
    let image;
    await awaitCondition(
      async () => {
        image = await contents.capturePage();
        return !image.isEmpty();
      },
      'hidden Chromium preview did not paint',
      3500,
    );
    return image.resize({ width, height });
  };
  const shot = async (name, includeChild = false) => {
    await wait(200);
    const overflow =
      await js(`[...document.querySelectorAll('[data-editor-dock], [data-editor-workspace], .ade-bar,.ade-tray,.ade-actions,.ade-run,.ade-debug,.ade-rail')]
      .filter(n=>n.offsetWidth&&(n.scrollWidth>n.clientWidth+3 || n.getBoundingClientRect().bottom>innerHeight+1))
      .map(n=>[n.outerHTML.slice(0,80),n.scrollWidth,n.clientWidth])`);
    if (out) {
      mkdirSync(out, { recursive: true });
      const [width, height] = win.getContentSize();
      const frame = await capture(wc, width, height);
      const buffer = frame.toBitmap();
      if (includeChild) {
        const child = preview();
        const { x, y, width: w, height: h } = child.getBounds();
        assert.ok(x >= 0 && y >= 0 && x + w <= width && y + h <= height);
        const image = await capture(child.webContents, w, h);
        writeFileSync(join(out, name + '-page.png'), image.toPNG());
        const pixels = image.toBitmap();
        for (let i = 0; i < h; i++) pixels.copy(buffer, ((y + i) * width + x) * 4, i * w * 4, (i + 1) * w * 4);
      }
      writeFileSync(join(out, name + '.png'), nativeImage.createFromBitmap(buffer, { width, height }).toPNG());
    }
    assert.deepEqual(overflow, []);
  };
  wc.once('did-finish-load', async () => {
    try {
      wc.focus();
      if (english) {
        await button('Project files');
        await until('!!document.querySelector("[aria-label=\\"Pixel studio\\"]")');
        await click('[data-editor-path="web"]');
        await open('web/calc.js');
        await tool('run');
        const entry = '[data-ade-run] select';
        await until(get(entry) + '?.querySelector("option[value=\\"node:server.js\\"]")');
        const checkLanguage = async () => {
          const appText = await js("document.querySelector('.ade-tray').innerText");
          assert.doesNotMatch(appText, /\p{Script=Han}/u);
        };
        await checkLanguage();
        await shot('01-english');
        await js(
          '(()=>{const el=' +
            get(entry) +
            ';el.value="html:web/index.html";el.dispatchEvent(new Event("change",{bubbles:true}));})()',
        );
        win.setContentSize(980, 640);
        await button('Debug');
        await see('!!document.getElementById("balance")');
        await until('!!document.querySelector(".hub-stop-dot")');
        await checkLanguage();
        await shot('02-english', true);
        await button('Stop run');
        for (const id of ['find', 'git', 'terminal']) {
          await tool(id);
          await wait(250);
          await checkLanguage();
        }
        assert.deepEqual(approved, []);
        assert.deepEqual(errors, []);
        assert.equal(existsSync(join(data, 'calls')), false);
        console.log('PASS English workspace, project search, Git, terminal, services and real debugger');
        clearTimeout(timer);
        app.exit(0);
        return;
      }
      await until(
        "!!document.querySelector('textarea[aria-label=消息]') && !!document.querySelector('[aria-label=项目文件]')",
      );
      await button('项目文件');
      await until('!!document.querySelector("[aria-label=像素工位]")');
      await click('[data-editor-path="web"]');
      await open('web/calc.js');
      await shot('01-editor');
      await button('放大编辑区');
      await events.focus();
      await key('f', { shiftKey: true });
      const search = '[data-ade-search] input[aria-label="搜索文件内容"]';
      await until('document.activeElement===' + get(search));
      await set(search, 'updateBalance');
      await until("document.querySelectorAll('[data-find-line]').length===2");
      await click('[data-find-line="13"]');
      await until("window.getSelection().toString()==='updateBalance'");
      await shot('02-search');
      await key('F12', { metaKey: false, ctrlKey: false });
      await until(`document.querySelector('[data-ade-search]')?.innerText.includes('可能的定义')`);
      await click('[data-find-line="5"]');
      await until(`document.body.innerText.includes('行 5,')||document.body.innerText.includes('行 5，')`);
      await key('o', { shiftKey: true });
      await until('!!document.querySelector("[aria-label=筛选符号]")');
      await until(`document.querySelector('[data-find-line="5"]')?.innerText.includes('updateBalance')`);
      await button('收起工具面板');
      await open('server.js');
      await events.focus();
      await key('\\');
      await until("document.querySelectorAll('[data-split-files] .cm-content').length===2");
      await shot('03-split');
      const replace = async (path, line, text) => {
        const el = get('[data-code-path="' + path + '"] .cm-content');
        wc.focus();
        const point = await js(
          '(()=>{const {left,top}=' +
            el +
            '.querySelectorAll(".cm-line")[' +
            (line - 1) +
            '].getBoundingClientRect();return {x:Math.round(left+20),y:Math.round(top+8)};})()',
        );
        for (const type of ['mouseDown', 'mouseUp'])
          wc.sendInputEvent({ type, ...point, button: 'left', clickCount: 1 });
        await wait(140);
        await js(el + '.focus()');
        if (await js(get('[data-editor-tab][title="' + path + '"]') + '?.getAttribute("aria-selected")!=="true"')) {
          await click('[data-editor-tab][title="' + path + '"]');
          await wait(90);
        }
        await until(get('[data-editor-tab][title="' + path + '"]') + '?.getAttribute("aria-selected")==="true"', 3000);
        await js(`(()=>{
          const item=${el}.querySelectorAll('.cm-line')[${line - 1}];
          const selection=getSelection();
          const range=document.createRange();range.selectNodeContents(item);
          selection.removeAllRanges();selection.addRange(range);document.dispatchEvent(new Event('selectionchange'));
        })()`);
        await until("document.querySelector('[data-editor-workspace] footer')?.innerText.includes('已选')", 2500);
        await wc.insertText(text);
        await until(el + '.textContent.includes(' + JSON.stringify(text) + ')');
        await key('s');
        await awaitCondition(() => readFileSync(join(dir, path), 'utf8').includes(text), 'save ' + path);
      };
      await replace('web/calc.js', 3, 'const deposit = 250');
      await replace('server.js', 1, "const http = require('http')");
      await button('取消分屏');
      await until("document.querySelectorAll('.hub-code').length===1");
      console.log('PASS project-wide text search, definition lookup, outline and editing both panes');
      assert.equal(readFileSync(join(dir, 'web/calc.js'), 'utf8'), code.replace('240', '250'));
      await tool('git');
      await click('.ade-change button[title="web/calc.js"]');
      await until("document.querySelector('.ade-patch')?.textContent.includes('+const deposit = 250')");
      await click('input[aria-label="提交 web/calc.js"]');
      await set('input[aria-label="提交信息"]', 'Update the monthly deposit');
      await shot('04-git');
      await click('[data-ade-git] form button');
      await awaitCondition(() => git('log', '-1', '--pretty=%s') === 'Update the monthly deposit', 'commit');
      assert.equal(git('status', '--porcelain'), 'M server.js');
      console.log('PASS Git diff, native approval and commit of only one selected file');
      await tool('run');
      const entry = '[data-ade-run] select';
      await until(get(entry) + '?.querySelector("option[value=\\"html:web/index.html\\"]")');
      const choose = async (name) =>
        js(
          `(()=>{const el=${get(entry)};el.value=${JSON.stringify(name)};el.dispatchEvent(new Event("change",{bubbles:true}));})()`,
        );
      await choose('html:web/index.html');
      await shot('05-environment');
      await click('[data-ade-run] button.primary');
      await awaitCondition(() => preview()?.webContents.getTitle() === 'Orbit · Overview', 'static page loaded');
      assert.notEqual(
        await preview()
          .webContents.executeJavaScript('typeof updateBalance')
          .catch(() => undefined),
        'function',
      );
      await button('停止运行');
      await awaitCondition(() => !preview(), 'static view removed');
      await click('[data-editor-tab][title="web/calc.js"]');
      await button('调试');
      await see('!!document.getElementById("balance")');
      await until('!!document.querySelector(".hub-stop-dot")');
      await js(
        "document.querySelectorAll('.hub-stop-dot')[6].dispatchEvent(new MouseEvent('mousedown',{button:0,bubbles:true,cancelable:true}))",
      );
      await until('!!document.querySelector(".hub-stop-dot.solid")', 5000);
      await capture(preview().webContents, 8, 8);
      const clickWeb = preview().webContents.executeJavaScript('document.querySelector("button").click()');
      await until("document.querySelector('.ade-debug')?.innerText.includes('subtotal = 2730')", 6000);
      await until("document.querySelector('.hub-break-line')?.innerText.includes('const fee')");
      await shot('06-paused', true);
      await button('单步跳过');
      await until("document.querySelector('.hub-break-line')?.innerText.includes('const total')");
      await button('继续运行');
      await clickWeb;
      await see("document.getElementById('balance').textContent==='$2728.00'");
      await button('移除断点');
      await replace('web/calc.js', 3, 'const deposit = 300');
      await see("document.getElementById('balance').textContent==='$2,480.00'");
      await until('!!document.querySelector(".hub-break-column")');
      await preview().webContents.executeJavaScript('document.querySelector("button").click()');
      await see("document.getElementById('balance').textContent==='$2778.00'");
      await until("document.querySelector('.ade-debug .text-err')?.innerText.includes('1')");
      await js("document.querySelector('.ade-debug button.text-err').click()");
      await until('!!document.querySelector("[data-ade-run] button[aria-label^=将这一条]")');
      await awaitCondition(() => !preview()?.getVisible(), 'preview hidden behind output');
      await shot('07-output');
      await click('[data-ade-run] button[aria-label^="将这一条"]');
      await until('document.querySelector("textarea[aria-label=消息]")?.value.includes("Uncategorized expense")');
      await button('停止运行');
      console.log(
        'PASS static policy, JS breakpoint, local variables, step, resume, automatic reload, output to draft',
      );
      await until(get(entry) + '?.querySelector("option[value=\\"node:server.js\\"]")');
      await choose('node:server.js');
      await click('[data-ade-run] button.primary');
      await see('document.body.innerText.includes("Node preview running")');
      const port = Number(await js("document.querySelector('[data-ade-run] .ade-actions code').textContent.slice(1)"));
      assert.equal(await listening(port), true);
      await tool('terminal');
      await awaitCondition(() => !preview()?.getVisible(), 'preview hidden behind terminal');
      assert.equal(await listening(port), true);
      await tool('run');
      await awaitCondition(() => !!preview()?.getVisible(), 'preview restored');
      await button('停止运行');
      await awaitCondition(async () => !(await listening(port)), 'assigned port released');
      console.log('PASS live Node service, preview visibility on panel switch and process cleanup');
      await until(get(entry) + '?.querySelector("option[value=\\"python:main.py\\"]")');
      await choose('python:main.py');
      await click('[data-ade-run] button.primary');
      const finalError =
        '[...document.querySelectorAll(".ade-message")].find(el=>el.innerText.includes("ValueError: Monthly total"))';
      await until(finalError + '?.querySelector(".ade-source")?.innerText.includes("main.py")', 10000);
      await js(finalError + '?.querySelector(".ade-source")?.click()');
      await until(
        'document.querySelector("[data-code-path=\\\"main.py\\\"] .cm-activeLine")?.innerText.includes("raise ValueError")',
      );
      await shot('08-python');
      await button('返回运行入口');
      console.log('PASS real Python exception navigates to innermost project line');
      await tool('terminal');
      const input = async (n, command) => {
        wc.focus();
        await until(`!!document.activeElement?.closest('.ade-console:not([hidden]) [data-pty="${n}"] .xterm')`);
        await wc.insertText(command);
        await wait(80);
        wc.sendInputEvent({ type: 'keyDown', keyCode: 'Return' });
        wc.sendInputEvent({ type: 'keyUp', keyCode: 'Return' });
      };
      await button('新建终端');
      await until('!!document.querySelector("[data-ade-terminal] .running")', 4000);
      await input(1, "printf 'Orbit ready\\n' | tee terminal.txt");
      await awaitCondition(() => existsSync(join(dir, 'terminal.txt')), 'first shell');
      assert.equal(readFileSync(join(dir, 'terminal.txt'), 'utf8'), 'Orbit ready\n');
      await button('新建终端');
      await until('document.querySelectorAll("[data-ade-terminal] .running").length===2');
      await input(2, 'git status --short');
      await until(`document.querySelector('[data-pty="2"] .xterm-rows')?.innerText.includes("terminal.txt")`);
      await shot('08-shells');
      await input(2, 'exit');
      await until('document.querySelectorAll("[data-ade-terminal] .running").length===1');
      await button('终端 1');
      await input(1, 'exit');
      await until('!document.querySelector("[data-ade-terminal] .running")');
      assert.deepEqual(approved, ['仅提交所选文件', '信任并启动', '信任并启动', '打开终端', '打开终端']);
      console.log('PASS two approved, interactive PTYs, stdin, actual file creation and process exits');
      await click('[data-editor-tab][title="web/calc.js"]');
      await tool('run');
      await js("document.querySelector('button[title^=切换到][title$=模式]').click()");
      win.setContentSize(980, 640);
      await until('document.documentElement.dataset.theme==="dark"');
      await shot('09-narrow');
      await choose('html:web/index.html');
      await button('调试');
      await see("!!document.querySelector('button')");
      await until('!!document.querySelector(".hub-stop-dot")');
      await shot('10-narrow-debug', true);
      await button('停止运行');
      assert.equal(existsSync(join(data, 'calls')), false);
      assert.deepEqual(errors, []);
      console.log('PASS small dark layout, pixel studio, no Agent dispatch');
      clearTimeout(timer);
      app.exit(0);
    } catch (error) {
      console.error(error, errors);
      console.error('context', await js('document.activeElement?.className').catch(() => null));
      if (out) await shot('error').catch(() => {});
      win.hide();
      await wait(350);
      app.exit(1);
    }
  });
});
await import('../dist-electron/main.mjs');
