// desktop/node_modules/.bin/electron desktop/test/validationPlaylist915.electron.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const harness = require('./validation915Harness.cjs');

// Bilingual names, per-row metadata, a native search field and mirrored
// favorites. Every click takes place in an ephemeral, offline session.
const playlist = `<!doctype html><meta charset="utf-8">
<style>body{background:#fff;color:#121212}body.dark{background:#101020;color:#eee}</style>
<h3 id="title">青石</h3>
<button id="prev">上一首</button><button id="next">下一首</button>
<button id="fav" aria-label="收藏当前曲目">♡</button>
<button id="theme">切换至深色主题</button>
<input type="search" aria-label="搜索曲目" id="q">
<button id="filter" aria-pressed="false">只看收藏</button>
<ol aria-label="曲目">
<li><button aria-current="true"><span>01</span><span>青石<small lang="en">Stone</small></span></button><button aria-label="收藏青石">♡</button></li>
<li><button aria-current="false"><span>02</span><span>雨燕<small lang="en">Swift</small></span></button><button aria-label="收藏雨燕">♡</button></li>
</ol><script>
 const names=['青石','雨燕'];
 const rows=[...document.querySelectorAll('li')];
 let selected=0;
 const heart=(b,i)=>{
   const on=localStorage.getItem('song'+i)==='on';
   b.title=(on?'取消收藏':'收藏')+'《'+names[i]+'》';
   b.ariaPressed=String(on);
   return on;
 };
 function render(){
   document.querySelector('h3').innerText=names[selected];
   heart(fav,selected);
   rows.forEach((row,i)=>{
     const liked=heart(row.lastElementChild,i);
     row.firstElementChild.ariaCurrent=String(i===selected);
     row.hidden=!names[i].includes(q.value)||(filter.ariaPressed==='true'&&!liked);
   });
 }
 q.oninput=render;
 next.onclick=prev.onclick=()=>{selected=1-selected;render()};
 theme.onclick=()=>{theme.innerText='切换至'+(document.body.classList.toggle('dark')?'浅':'深')+'色主题'};
 filter.onclick=()=>{filter.ariaPressed=String(filter.ariaPressed==='false');render()};
 fav.onclick=()=>{localStorage.setItem('song'+selected,fav.ariaPressed==='false'?'on':'off'); render()};
 render();
</script>`;

harness(async ({ run, home }) => {
  async function demo(name, text) {
    const root=path.join(home,name);
    fs.mkdirSync(root);
    fs.writeFileSync(path.join(root,'index.html'),text);
    const { checks }=await run(root,{extended:true});
    const status=k=>checks.find(c=>c.name==='页面验收 · '+k)?.state;
    assert.equal(status('控制台'),'passed');
    assert.equal(status('频道'),undefined);
    return status;
  }
  const normal=await demo('playlist',playlist);
  for (const key of ['曲目','搜索','收藏','筛选','主题']) assert.equal(normal(key),'passed',key);
  const second=playlist.replace('<span>青石<small lang="en">Stone</small>', '<span><b>青石</b><span lang="en">Stone</span>')
    .replace('<span>雨燕<small lang="en">Swift</small>', '<span><b>雨燕</b><span lang="en">Swift</span>')
    .replace('aria-current="true"','aria-current="true" aria-label="播放《青石》 Stone"')
    .replace('aria-current="false"','aria-current="false" aria-label="播放《雨燕》 Swift"');
  const bilingual=await demo('titles',second);
  assert.equal(bilingual('曲目'),'passed');
  const direct=playlist.replace("b.title=(on?'取消收藏':'收藏')+'《'+names[i]+'》';",
    "b.ariaLabel=(on?'取消收藏':'收藏')+names[i]; b.title=b.ariaLabel+(b.id?' (F)':'');");
  const named=await demo('direct',direct);
  assert.equal(named('收藏'),'passed');
  assert.equal(named('筛选'),'passed');
  // A plausible label alone is insufficient. A mismatched tooltip, row or
  // pressed state must prevent any click, including one during restoration.
  const guard="fav.onclick=()=>{throw Error();";
  for (const [name, snippet] of [
    ['tooltip', "if (b.id) b.title='收藏雨燕';"],
    ['pressed', "if (!b.id) b.ariaPressed='true';"],
    ['row', "if (!b.id) b.ariaLabel='收藏'+names[1-i];"],
    ['duplicate', "if (b.id) {const clone=b.cloneNode(true); clone.removeAttribute('id'); b.after(clone);}"],
  ]) {
    const unsafe=await demo('blocked-'+name,direct.replace('return on;',snippet+'return on;')
      .replace('fav.onclick=()=>{',guard));
    assert.notEqual(unsafe('收藏'),'passed',name);
  }
  const changed=await demo('different',playlist.replace('heart(fav,selected)','heart(fav,1-selected)')
    .replace('fav.onclick=()=>{','fav.onclick=()=>{throw Error();'));
  assert.equal(changed('收藏'),undefined);
  const ambiguous=await demo('ambiguous',playlist.replace('<ol ', '<button aria-label="收藏当前曲目" onclick="throw Error()">♡</button><ol '));
  assert.notEqual(ambiguous('收藏'),'passed');
  const bait=await demo('swapped',playlist.replace('q.oninput=render;',`
    q.oninput=()=>{render(); const swap=q.cloneNode(); swap.oninput=()=>{throw Error()};q.replaceWith(swap)};
  `));
  assert.notEqual(bait('搜索'),'passed');
  const stale=await demo('stale',playlist.replace('q.oninput=render;', 'q.oninput=()=>{if (!q.value) throw Error()};')
    .replace('type="search"', 'type="search" value="青石"'));
  assert.notEqual(stale('搜索'),'passed');
});
