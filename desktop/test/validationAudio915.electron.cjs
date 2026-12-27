// desktop/node_modules/.bin/electron desktop/test/validationAudio915.electron.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const harness = require('./validation915Harness.cjs');

const player = `<!doctype html><meta charset="utf-8">
  <button type="button" id="toggle">播放</button>
  <input type="range" min="0" max="100" value="60" id="volume" aria-label="音量">
  <script>
  const toggle = document.getElementById('toggle');
  const volume = document.getElementById('volume');
  let ctx, master;
  toggle.addEventListener('click', async () => {
    if (toggle.innerText === '暂停') {
      if (ctx) await ctx.suspend();
      toggle.innerText = '播放';
      return;
    }
    toggle.innerText = '暂停';
    /* audio */
  });
  </script>`;

const render = `
  const offline = new OfflineAudioContext(1, 22050, 44100);
  const osc = offline.createOscillator();
  osc.connect(offline.destination);
  osc.start();
  const track = await offline.startRendering();
`;
const create = `
  ctx = new AudioContext();
  await ctx.resume();
  master = ctx.createGain();
  volume.oninput = () => { master.gain.value = volume.value / 100; };
  volume.oninput();
  master.connect(ctx.destination);
`;

harness(async ({ run, home }) => {
  const results = {};
  async function sample(name, audio, markup = player) {
    const root = path.join(home, name);
    fs.mkdirSync(root);
    fs.writeFileSync(path.join(root, 'index.html'), markup.replace('/* audio */', audio));
    const { checks } = await run(root, { extended: true });
    const status = label => checks.find(c => c.name === '页面验收 · ' + label)?.state;
    results[name] = [status('播放'), status('音量')];
    assert.equal(status('控制台'), 'passed');
    return checks;
  }

  // A song may be silent for several hundred milliseconds while its PCM
  // buffer is being generated. This must not trigger another Play click.
  await sample('delayed', create + `
    const osc = ctx.createOscillator();
    osc.connect(master);
    osc.start(ctx.currentTime + 0.75);
  `);
  await sample('prerender', render + create + `
    const source = ctx.createBufferSource();
    source.buffer = track;
    source.loop = true;
    source.connect(master);
    source.start();
  `);
  await sample('offlineOnly', render);
  await sample('silentOutput', render + create);
  await sample('untrusted', create + `
    const osc = ctx.createOscillator();
    osc.connect(master);
    osc.start();
    AudioNode.prototype.connect = () => {};
  `);
  const sound = create + 'const o = ctx.createOscillator(); o.connect(master); o.start();';
  const dial = player.replace(/<input[^>]+>/, `
    <div style="position:relative;width:100px;height:84px">
      <div aria-hidden="true" style="position:absolute;top:4px;left:12px;width:76px;height:76px;border-radius:50%;background:conic-gradient(red,blue)"></div>
      <input type="range" min="0" max="100" value="60" id="volume" aria-label="音量"
        style="position:absolute;inset:0;width:100%;height:100%;margin:0;opacity:0">
      <!-- cover -->
    </div>`);
  await sample('dial', sound, dial);
  const square = dial.replace('height:84px', 'height:100px').replace('top:4px', 'top:12px');
  await sample('dialCap', sound, square.replace('blue)"></div>',
    'blue)"><div style="position:absolute;inset:12%;border-radius:50%;background:black"></div></div>'));
  await sample('dialRing', sound, square.replace('height:100px', 'height:100px;background:transparent')
    .replace('top:12px', 'pointer-events:none;top:12px'));
  // Changing a hidden, displaced or covered dial must not produce a pass.
  const trap = sound + 'volume.oninput = () => {throw Error()};';
  await sample('covered', trap, dial.replace('<!-- cover -->', '<div style="position:absolute;inset:0"></div>'));
  await sample('hidden', trap, dial.replace('top:4px', 'opacity:0;top:4px'));
  await sample('displaced', trap, dial.replace('left:12px', 'left:124px'));
  const form = await sample('form', 'throw Error()', player + '<dialog><form method="dialog"><button>关闭</button></form></dialog>');
  const presets = await sample('presets', sound, player +
    '<button onclick="throw Error()">上一频道</button><button onclick="throw Error()">下一频道</button>' +
    '<div role="group" aria-label="频道预设">' +
    '<button aria-pressed="true">落日<small>92.8 MHz</small></button>' +
    '<button aria-pressed="false">月光<small>99.0 MHz</small></button></div>');
  assert.deepEqual(results, {
    dial: ['passed', 'passed'],
    dialCap: ['passed', 'passed'],
    dialRing: ['passed', 'passed'],
    covered: ['passed', undefined],
    hidden: ['passed', undefined],
    displaced: ['passed', undefined],
    form: ['skipped', undefined],
    presets: ['passed', 'passed'],
    delayed: ['passed', 'passed'],
    prerender: ['passed', 'passed'],
    offlineOnly: ['skipped', 'skipped'],
    silentOutput: ['skipped', 'skipped'],
    untrusted: ['skipped', 'skipped'],
  });
  assert.match(form.find(c => c.name.endsWith('播放'))?.detail ?? '', /已跳过自动交互/);
  assert.equal(presets.find(c => c.name.endsWith('频道'))?.state, 'skipped');
});
