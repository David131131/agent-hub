import { landscape, styles } from './visuals.js';

// All strings are part of the bundled example. No user text enters source code.
export function garden(language: 'en' | 'zh') {
  const t = (en: string, zh: string) => language === 'zh' ? zh : en;
  const title = t('Focus Garden', '专注花园');
  const focus = t('Focus', '专注');
  const rest = t('Break', '休息');
  const tasks = [
    t('Sketch the home page', '画一张首页草图'),
    t('Pick a color palette', '选一组配色'),
    t('Share the first draft', '分享第一版设计'),
  ];
  const html = `<!doctype html>
<html lang="${t('en', 'zh-CN')}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title}</title>
  <link rel="stylesheet" href="styles.css">
  <script src="app.js" defer></script>
</head>
<body>
  <main>
    <section class="clock" aria-label="${t('Timer', '计时器')}">
      ${landscape}
      <h1>${title}</h1>
      <div class="modes">
        <button type="button" data-minutes="25" aria-pressed="true" disabled>${focus}</button>
        <button type="button" data-minutes="5" aria-pressed="false" disabled>${rest}</button>
      </div>
      <div role="timer">25:00</div>
      <div class="controls">
        <button id="toggle" type="button" disabled>${t('Start', '开始')}</button>
        <button id="reset" type="button" disabled>${t('Reset', '重置')}</button>
      </div>
    </section>

    <section class="plan">
      <header>
        <h2>${t('My tasks', '我的任务')}</h2>
        <output id="count" aria-label="${t('Tasks completed', '已完成任务')}">0 / 3</output>
      </header>
      <ul>${tasks.map(task => `
        <li><label><input type="checkbox" disabled><span>${task}</span></label></li>`).join('')}
      </ul>
      <form>
        <input id="task" aria-label="${t('New task', '新任务')}" placeholder="${t('Add a task…', '添加任务…')}" maxlength="60" autocomplete="off" required disabled>
        <button type="submit" disabled>${t('Add', '添加')}</button>
      </form>
      <p id="note" role="status">${t('In Agent Hub, select “Enable interaction” to start the timer and edit your list.', '在 Agent Hub 中选择「开启交互」，即可计时和编辑任务。')}</p>
    </section>
  </main>
</body>
</html>
`;

  const script = `const timer = document.querySelector('[role="timer"]');
const toggle = document.querySelector('#toggle');
const note = document.querySelector('#note');
const modes = document.querySelectorAll('[data-minutes]');
let duration = 25 * 60;
let seconds = duration;
let clock;
let deadline;

document.querySelectorAll('button, input').forEach(control => control.disabled = false);
const hint = '${t('Your changes last until you reload this page.', '任务和计时仅保留到页面刷新前。')}';
note.textContent = hint;

function draw() {
  const pad = value => String(value).padStart(2, '0');
  timer.textContent = pad(Math.floor(seconds / 60)) + ':' + pad(seconds % 60);
  toggle.textContent = clock ? '${t('Pause', '暂停')}' : seconds < duration && seconds > 0 ? '${t('Resume', '继续')}' : '${t('Start', '开始')}';
}

function stop() {
  clearInterval(clock);
  clock = undefined;
}

function reset() {
  stop();
  seconds = duration;
  note.textContent = hint;
  draw();
}

function tick() {
  seconds = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
  if (seconds === 0) {
    stop();
    note.textContent = duration === 300 ? '${t('Break complete. Ready to focus?', '休息结束，准备好专注了吗？')}' : '${t('Well done! Take a short break.', '本次专注完成，休息一会儿吧。')}';
  }
  draw();
}

toggle.onclick = () => {
  if (clock) {
    stop();
    tick();
  } else {
    if (seconds === 0) reset();
    deadline = Date.now() + seconds * 1000;
    clock = setInterval(tick, 250);
    draw();
  }
};

document.querySelector('#reset').onclick = reset;
modes.forEach(button => button.onclick = () => {
  if (button.getAttribute('aria-pressed') === 'true') return;
  modes.forEach(mode => mode.setAttribute('aria-pressed', mode === button));
  duration = Number(button.dataset.minutes) * 60;
  reset();
});

const list = document.querySelector('ul');
const task = document.querySelector('#task');
const item = list.firstElementChild.cloneNode(true);
function update() {
  document.querySelector('#count').textContent = list.querySelectorAll(':checked').length + ' / ' + list.children.length;
}
function addRemoveButton(row) {
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.textContent = '×';
  remove.setAttribute('aria-label', '${t('Remove', '移除')} ' + row.textContent.trim());
  remove.onclick = () => {
    row.remove();
    update();
    task.focus();
  };
  row.append(remove);
}
list.querySelectorAll('li').forEach(addRemoveButton);
list.onchange = update;

document.querySelector('form').onsubmit = event => {
  event.preventDefault();
  if (!task.value.trim()) return;
  const row = item.cloneNode(true);
  row.querySelector('span').textContent = task.value.trim();
  addRemoveButton(row);
  list.append(row);
  update();
  task.value = '';
  task.focus();
};
`;

  const readme = t(`# Focus Garden

Plan a small task and use a 25-minute focus timer or a 5-minute break.

Open index.html in Agent Hub's preview or a browser. In Agent Hub, choose **Enable interaction** to use the controls. No server, accounts or downloads are needed. Tasks and timer state reset when you reload the page.

## Make it yours

- Edit the starter tasks and pixel illustration in index.html.
- Change the palette and layout in styles.css.
- Adjust the timer and checklist in app.js.

Try asking an Agent to add a light and dark theme switch while keeping the timer and task list working. Preview the result at phone size and check that changing themes keeps the remaining time.
`, `# 专注花园

列出一件小事，专注 25 分钟，再休息 5 分钟。

用 Agent Hub 预览或浏览器打开 index.html。在 Agent Hub 中选择「开启交互」即可操作。无需服务器、账号或额外下载。刷新页面会重置任务和计时。

## 试着修改

- 在 index.html 中修改初始任务和像素插画。
- 在 styles.css 中修改配色和布局。
- 在 app.js 中调整计时器和任务列表的功能。

可以请 Agent 增加深浅主题切换按钮，保留计时和任务功能。用手机尺寸预览改动，检查切换主题时剩余时间是否正常。\n`);
  return { 'README.md': readme, 'styles.css': styles, 'app.js': script, 'index.html': html };
}
