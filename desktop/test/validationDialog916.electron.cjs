// desktop/node_modules/.bin/electron desktop/test/validationDialog916.electron.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const harness = require('./validation915Harness.cjs');

const close = '<button aria-label="关闭" autofocus><svg aria-hidden="true"><use href="#close"/></svg></button>';
const form = '<form method="dialog">' + close + '</form>';
const help = '<dialog aria-labelledby="title"><h2 id="title">快捷键</h2>' + form + '</dialog>';
harness(async ({ run, home }) => {
  let sequence = 0;
  async function check(dialog, expected, { rewrites = '', extended = true, blocked = false } = {}) {
    const test = path.join(home, 'dialog-' + ++sequence);
    fs.mkdirSync(test);
    fs.writeFileSync(path.join(test, 'index.html'), `<!DOCTYPE html><html><meta charset="utf-8">
      <button type="button" id="player">播放</button>
      <input type="range" min="0" max="100" aria-label="音量" id="slider" value="60">
      ${dialog}
      <script>
      const player = document.getElementById('player');
      document.querySelectorAll('form').forEach(el => {
        el.addEventListener('submit', e => { e.preventDefault();throw Error('unexpected submit'); });
        el.addEventListener('click', () => { throw Error('unexpected dialog click'); });
      });
      let ctx;
      player.onclick = async () => {
        ${blocked ? "throw Error('unexpected interaction')" : ''};
        if (ctx) {
          await ctx.suspend();
          player.textContent='播放';
          return;
        }
        ctx = new AudioContext();
        await ctx.resume();
        const tone = ctx.createOscillator();
        const gain = ctx.createGain();
        const slider = document.getElementById('slider');
        slider.oninput = () => gain.gain.value = Number(slider.value) / 100;
        slider.oninput();
        tone.connect(gain);gain.connect(ctx.destination);tone.start();
        player.textContent='暂停';
        ${rewrites}
      };
      </script></html>`);
    const {checks} = await run(test, {extended});
    const verdict = s => checks.find(x => x.name === '页面验收 · ' + s)?.state;
    assert.equal(verdict('控制台'), 'passed', 'unexpected interaction #' + sequence);
    assert.equal(verdict('播放'), expected, JSON.stringify(checks));
    if (expected === 'passed' && extended) assert.equal(verdict('音量'), 'passed');
    if (expected !== 'passed') assert.notEqual(verdict('音量'), 'passed');
  }
  await check(help, 'passed');
  await check(help.replace(form, '<div class="header">' + form + '</div>'), 'passed');
  await check(help.replace(close, '<button class="tool" aria-label="Close">×</button>'), 'passed');
  await check(help, 'passed', {extended:false});
  for (const unsafe of [
    form,
    help.replace(form, '<div><input name="unrelated">' + form + '</div>'),
    help.replace(form, '<div><button>Other</button>' + form + '</div>'),
    help.replace('method="dialog"', 'method="get"'),
    help.replace('method="dialog"', 'method="dialog" action="/side-effect"'),
    help.replace(close, close + '<input name="n">'),
    help.replace(close, close + close),
    help.replace('aria-label="关闭"', 'aria-label="确认"'),
    help.replace('autofocus', 'autofocus formaction="/submit"'),
    help.replace('autofocus', 'autofocus name="decision" value="ok"'),
    help.replace('aria-labelledby=', 'open aria-labelledby='),
    help.replace('aria-labelledby=', 'style="display:block" aria-labelledby='),
    help + '<form></form>',
    help.replace('aria-hidden="true"', 'onclick="return true"'),
    help.replace('#close', 'outside.svg#icon'),
    help.replace('</button>', '<a href="/">X</a></button>'),
    help.replace('method="dialog"', 'method="dialog" id="associated"') + '<button form="associated">close</button>',
  ]) await check(unsafe, 'skipped', { blocked: true });
  await check(help, 'skipped', {rewrites:"document.querySelector('dialog').showModal()"});
  await check(help, 'skipped', {rewrites:"document.querySelector('form').method='get'"});
  console.log('Verified ' + sequence + ' dialog checks');
});
