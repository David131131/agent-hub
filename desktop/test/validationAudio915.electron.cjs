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
  async function sample(name, audio) {
    const root = path.join(home, name);
    fs.mkdirSync(root);
    fs.writeFileSync(path.join(root, 'index.html'), player.replace('/* audio */', audio));
    const { checks } = await run(root, { extended: true });
    const status = label => checks.find(c => c.name === '页面验收 · ' + label)?.state;
    results[name] = [status('播放'), status('音量')];
    assert.equal(status('控制台'), 'passed');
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
  assert.deepEqual(results, {
    delayed: ['passed', 'passed'],
    prerender: ['passed', 'passed'],
    offlineOnly: ['skipped', 'skipped'],
    silentOutput: ['skipped', 'skipped'],
    untrusted: ['skipped', 'skipped'],
  });
});
