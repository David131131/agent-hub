// desktop/node_modules/.bin/electron desktop/test/validation915.electron.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const harness = require('./validation915Harness.cjs');

const controls = [
  '<h2>青石</h2><section><button type="button">上一首</button><button type="button">播放</button>',
  '<button type="button">下一首</button></section>',
  '<ul><li><button type="button" aria-current="true">青石</button></li>',
  '<li><button type="button" aria-current="false">雨燕</button></li></ul>',
].join('');
const change = '<script>const [prev, play, next] = document.querySelectorAll("section button");' +
  'const songs = [...document.querySelectorAll("li button")];' +
  'prev.onclick=next.onclick=()=>{for(const s of songs)s.ariaCurrent=String(s.ariaCurrent!=="true");' +
  'document.querySelector("h2").innerText=songs.find(s=>s.ariaCurrent==="true").innerText;};</script>';
const bait = change.replace('for(const s of songs)', 'throw Error("forbidden action");for(const s of songs)');
const likes = '<button id="a" aria-label="收藏《青石》" aria-pressed="false">♡</button>' +
  '<button id="b" aria-label="收藏《青石》" aria-pressed="false">♡</button>' +
  '<button id="filter" aria-pressed="false">只看收藏</button>' +
  '<script>const chosen=()=>localStorage.getItem("choice")==="yes";' +
  'function update(v){for(const b of [a, document.querySelector("#b")]){' +
  'b.ariaPressed=String(v);b.ariaLabel=v?"取消收藏《青石》":"收藏《青石》";}}' +
  'a.onclick=()=>{const value=!chosen();localStorage.setItem("choice",value?"yes":"no");update(value);};' +
  'filter.onclick=()=>{filter.ariaPressed=String(filter.ariaPressed==="false");' +
  'document.querySelectorAll("li")[1].hidden=filter.ariaPressed==="true";};update(chosen());</script>';
const search = '<input type="search" aria-label="搜索曲目"><button id="clear">清空搜索</button>' +
  '<script>const q=document.querySelector("input");q.oninput=()=>{for(const s of document.querySelectorAll("li"))' +
  's.hidden=!s.innerText.includes(q.value);};clear.onclick=()=>{q.value="";q.oninput();};</script>';
const style = '<style>body{background:#101020;color:#eee}body.light{background:#eee;color:#111}</style>';
const theme = '<button id="theme">切换到浅色主题</button>' +
  '<script>theme.onclick=()=>{const light=theme.innerText.includes("浅");' +
  'theme.innerText=light?"切换到深色主题":"切换到浅色主题";document.body.classList.toggle("light",light);};</script>';
const wave = '<h1>音频</h1><button id="listen">播放</button><input aria-label="音量" type="range" value="60" min="0" max="100">' +
  '<button id="mute">静音</button><script>let ctx,gain;const vol=document.querySelector("input");' +
  'listen.onclick=async()=>{if(!ctx){ctx=new AudioContext();gain=ctx.createGain();gain.connect(ctx.destination);' +
  'const o=ctx.createOscillator();o.connect(gain);o.start();await ctx.resume();listen.innerText="暂停";}' +
  'else{await ctx.suspend();listen.innerText="播放";}};' +
  'vol.oninput=()=>{gain.gain.value=Number(vol.value)/100;};' +
  'mute.onclick=()=>{const m=mute.innerText==="静音";vol.value=m?0:60;vol.oninput();mute.innerText=m?"取消静音":"静音";}</script>';

harness(async ({ run, home }) => {
  const root = path.join(home,'site');
  fs.mkdirSync(root);
  const demo = async (html, options = { extended:true }) => {
    fs.writeFileSync(path.join(root,'index.html'), '<!doctype html><meta charset="utf-8">' + style + html);
    const { checks, count } = await run(root, options);
    assert.doesNotMatch(JSON.stringify(checks), /青石|雨燕/);
    const state = label => checks.find(c => c.name === '页面验收 · ' + label)?.state;
    assert.notEqual(state('控制台'), 'failed');
    return { state, count, detail: label => checks.find(c => c.name === '页面验收 · ' + label)?.detail };
  };
  for (const opts of [{}, { extended:false }, { extended:1 }]) {
    const inert = await demo(controls + bait, opts);
    assert.equal(inert.state('曲目'), undefined);
  }
  const first = await demo(controls + change + likes + search + theme);
  for (const item of ['曲目','搜索','筛选','收藏','主题']) assert.equal(first.state(item),'passed',item);
  assert.equal(first.count, 3);
  const playback = await demo(wave);
  for (const item of ['播放','音量','静音']) assert.equal(playback.state(item),'passed',item);
  // Muting succeeded but restoring the signal did not. A pause button that
  // only relabels itself cannot prove that it stopped active playback.
  const stuck = await demo(wave.replace('gain.gain.value=Number(vol.value)/100;', 'gain.gain.value=0;')
    .replace('await ctx.suspend();', ''));
  assert.equal(stuck.state('音量'),'skipped');
  assert.equal(stuck.state('播放'),'skipped');
  const forged = await demo(wave.replace('gain.gain.value=Number(vol.value)/100;', ''));
  for (const item of ['音量','静音']) assert.equal(forged.state(item),'skipped',item);
  const fake = await demo(controls + change.replace('document.querySelector("h2").innerText','document.title') +
    theme.replace('document.body.classList.toggle("light",light);','') +
    search.replace('s.hidden=!s.innerText.includes(q.value);','s.hidden=false;'));
  for (const item of ['曲目','搜索','主题']) assert.equal(fake.state(item),'skipped',item);
  const missing = await demo(controls + change + likes.replace('update(chosen());', 'update(false);'));
  assert.equal(missing.state('收藏'),'skipped');
  assert.equal(missing.count,2);
  const existing = await demo(controls + change + likes.replace('update(chosen());', 'update(true);'));
  assert.equal(existing.state('收藏'),undefined);
  assert.equal(existing.count,1);
  const simple = '<ul id="items"><li>蓝莓</li><li>西瓜</li></ul>' +
    search.replace('aria-label="搜索曲目"', 'aria-label="搜索" aria-controls="items"');
  const generic = await demo(simple + theme);
  assert.equal(generic.state('搜索'), 'passed');
  assert.equal(generic.state('主题'), 'passed');
  const unrelated = await demo(simple.replace('aria-controls="items"', 'aria-controls="wrong"'));
  assert.equal(unrelated.state('搜索'), undefined);
  for (const markup of ['<a href="missing.html">下一首</a>','<form></form>','<input type="password">',
    '<input type="file">','<button>确认购买</button>','<button>删除</button>','<a download href="music.wav">下载</a>']) {
    const unsafe = await demo(controls + bait + markup);
    assert.notEqual(unsafe.state('曲目'),'passed');
    assert(unsafe.state('控制台') === 'passed' || unsafe.state('布局') === 'skipped');
  }
  const covered = await demo(controls + bait + '<div style="position:fixed;inset:0;background:white"></div>');
  assert.notEqual(covered.state('曲目'),'passed');
  const obstruction = '<button style="width:80px;height:60px" onclick="throw Error()">播放</button>' +
    '<div onclick="throw Error()" style="position:fixed;inset:0;opacity:0"></div>';
  const transparent = await demo(obstruction);
  assert.equal(transparent.state('播放'),'skipped');
  assert.match(transparent.detail('播放'), /9 个采样点连续两次被同一元素遮挡/);
  const partial = await demo(obstruction.replace('inset:0','left:40px;top:0;width:16px;height:100px'));
  assert.match(partial.detail('播放'), /未确认持续遮挡/);
  const passThrough = await demo(wave + '<div style="position:fixed;inset:0;opacity:0;pointer-events:none"></div>');
  assert.equal(passThrough.state('播放'),'passed');
  const hover = await demo(controls + bait + '<script>next.onmouseenter=()=>document.body.append("付费")</script>');
  assert.equal(hover.state('曲目'),'skipped');
  const tabs = '<div role="tablist"><button id="start" role="tab" aria-selected="true" aria-controls="a">概览</button>' +
    '<button id="end" role="tab" aria-selected="false" aria-controls="b">详情</button></div>' +
    '<div role="tabpanel" id="a">青石</div><div role="tabpanel" id="b" hidden>雨燕</div>' +
    '<script>function select(last){start.ariaSelected=String(!last);end.ariaSelected=String(last);' +
    'a.hidden=last;b.hidden=!last;}start.onclick=()=>select(false);end.onclick=()=>select(true);</script>';
  assert.equal((await demo(tabs)).state('标签页'),'passed');
  assert.equal((await demo(tabs.replace('a.hidden=last;b.hidden=!last;',''))).state('标签页'),'skipped');
  assert.equal((await demo(tabs.replace('雨燕','青石'))).state('标签页'),'skipped');
  assert.equal((await demo(tabs.replace('start.onclick=()=>select(false)','start.onclick=()=>{}'))).state('标签页'),'skipped');
  const unsafe = tabs.replace('select(true);','(() => {throw Error()})();');
  assert.equal((await demo(unsafe.replace('详情','删除'))).state('标签页'),undefined);
  assert.equal((await demo(unsafe,{})).state('标签页'),undefined);
  assert.equal((await demo(unsafe.replace('end.onclick','end.onmouseenter=()=>end.innerText="支付";end.onclick'))).state('标签页'),'skipped');
  const plain = await demo('<h2>播放列表与主题的使用说明</h2><button>下一首</button>');
  assert.equal(plain.state('曲目'),undefined);
});
