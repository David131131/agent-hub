// desktop/node_modules/.bin/electron desktop/test/validationLayout915.electron.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const harness = require('./validation915Harness.cjs');

harness(async ({ run, home }) => {
  // The original page had a decoded JPEG and still displayed a blank banner.
  // Reproduce the final geometry without assuming a particular CSS unit bug.
  async function sample(name, style, attrs = '') {
    const root = path.join(home, name);
    fs.mkdirSync(root);
    fs.writeFileSync(path.join(root, 'cover.svg'),
      '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="660"><rect width="1200" height="660" fill="blue"/></svg>');
    fs.writeFileSync(path.join(root, 'index.html'), '<!doctype html><meta charset="utf-8">' +
      '<style>body {margin:0} img {width:100%;height:220px} ' + style + '</style>' +
      '<main><h1>Radio</h1><img alt="private banner" width="1200" height="660" src="cover.svg" ' + attrs + '></main>');
    const { checks, count } = await run(root);
    assert.equal(count, 1);
    assert.equal(checks.find(c => c.name === '页面验收 · 资源')?.state, 'passed');
    return checks.find(c => c.name === '页面验收 · 布局');
  }

  // Desktop stays playable. Only a single narrow viewport has a layer
  // covering the button. Measuring it must not click that layer.
  async function mobileLayer(name, css, extended) {
    const root = path.join(home, name);
    fs.mkdirSync(root);
    fs.writeFileSync(path.join(root, 'index.html'), '<!doctype html><meta charset="utf-8">' +
      '<style>button {width:88px;height:48px} @media(width:375px){aside {position:fixed;inset:0;opacity:0;' + css + '}}</style>' +
      '<button type="button">播放</button><aside onclick="throw Error()"></aside>');
    const { checks, count } = await run(root, { extended });
    assert.equal(count, 1);
    assert.equal(checks.find(c => c.name.endsWith('控制台'))?.state, 'passed');
    return checks.find(c => c.name.endsWith('遮挡'));
  }
  const covered = await mobileLayer('covered', '', true);
  assert.equal(covered?.state, 'skipped');
  assert.match(covered.detail, /375×667 浅、375×667 深$/);
  assert.equal(await mobileLayer('transparent', 'pointer-events:none', true), undefined);
  assert.equal(await mobileLayer('passive', '', false), undefined);

  const broken = await sample('decoded', 'img {max-width:0}');
  assert.equal(broken.state, 'skipped');
  assert.match(broken.detail, /大图.*7 种视口/);
  const mobile = await sample('mobile', '@media(max-width:400px){img {height:0}}');
  assert.equal(mobile.state, 'skipped');
  assert.match(mobile.detail, /390×/);
  assert.doesNotMatch(mobile.detail, /1440×/);
  for (const args of [
    ['visible', ''],
    ['hiddenByLayout', '@media(max-width:400px){img {display:none}}'],
    ['decorative', 'img {height:0}', 'aria-hidden="true"'],
    ['overflow', 'img {width:200vw}'],
  ]) assert.equal((await sample(...args)).state, args[0] === 'overflow' ? 'failed' : 'passed');
});
