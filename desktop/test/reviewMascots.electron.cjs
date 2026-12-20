// After npm run build:renderer --prefix desktop, run from the repository root:
// desktop/node_modules/.bin/electron desktop/test/reviewMascots.electron.cjs [screenshot-directory]
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'review-mascots-'));
const dist = path.resolve(__dirname, '../dist');
const output = process.argv[2] && path.resolve(process.argv[2]);
app.setPath('userData', tmp);
app.dock?.hide();
app.on('quit', () => fs.rmSync(tmp, { recursive: true, force: true }));

const fixture = `
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { PROVIDERS } from '../src/shared/types';
import { AgentSprite } from '../src/components/pixel/AgentSprite';
import { PixelDesk } from '../src/components/pixel/PixelDesk';
import { studioSlotsForTasks } from '../src/components/pixel/studioState';
import { getMascotProfile } from '../src/components/pixel/registry';
import { pickDialogue } from '../src/components/pixel/dialogue';

const names = { qwen: 'Qwen', minimax: 'MiniMax', glm: 'GLM', grok: 'Grok', doubao: '豆包' };
// Only in this isolated renderer, stand in for providers not yet registered by the host.
for (const [id, name] of Object.entries(names)) {
  PROVIDERS[id] ??= { ...PROVIDERS.compatible, name, shortName: name };
}
const ids = ['qwen', 'minimax', 'glm', 'grok'];
const root = createRoot(document.getElementById('root'));
const states = ['idle', 'working', 'thinking', 'done', 'error'];
const layout = {display:'grid', gridTemplateColumns:'160px repeat(5,1fr) 148px', alignItems:'center', justifyItems:'center'};
const tasks = ids.map(agent => ({ agent, task: { id: agent, title: '评审方案' }, status:'running', startedAt: 0 }));
window.render = (waiting = false) => {
  const requests = waiting ? new Map([['qwen', { id:'help', phase:'waiting', query:{kind:'input'} }]]) : undefined;
  const slots = studioSlotsForTasks(tasks, 12000, undefined, requests);
  flushSync(() => root.render(<main style={{padding:'22px 32px'}}>
    <header style={{display:'flex', alignItems:'center', gap:12, marginBottom:14}}>
      <strong style={{fontSize:18}}>Agent Hub</strong>
      <span className="text-ink-muted">角色与工位</span>
      <aside style={{marginLeft:'auto',display:'flex',alignItems:'center',gap:8}}>
        <AgentSprite agent="doubao@评审" state="working" seatedTyping size={40}/> 豆包
      </aside>
    </header>
    <div style={{...layout,height:32}} className="text-ink-muted text-xs">
      {['角色','待命','工作','思考','完成','异常','工位'].map(label => <span key={label}>{label}</span>)}
    </div>
    {slots.map(slot => <section key={slot.agent} id={slot.agent} className="border-t border-line" style={{...layout,height:153}}>
      <div style={{justifySelf:'start',paddingLeft:18}}>
        <strong>{names[slot.agent]}</strong>
        <div className="text-ink-muted text-xs">{getMascotProfile(slot.agent)?.persona}</div>
      </div>
      {states.map(state => <AgentSprite key={state} agent={slot.agent+'@评审'} state={state} size={86}/>)}
      <PixelDesk slot={slot} now={12000} celebrating={false} pokeNonce={0}
        onPoke={()=>{}} onOpenTask={()=>{window.opened=slot.agent}}/>
    </section>)}
  </main>));
};
window.verify = async () => {
  const poses = ['idle','working','thinking','happy','thinking'];
  const labels = ['千问蝶姬','赤焰兔娘','黑狐娘','黑曜血姬'];
  for (const [index, id] of ids.entries()) {
    const icons = [...document.querySelectorAll('#'+id+' > span img')];
    if (icons.length !== states.length || icons.some((img,i) => img.alt !== labels[index] ||
        !img.src.endsWith('/'+id+'-'+poses[i]+'.png'))) throw Error('Pose or persona: '+id);
    if (!icons[4].parentElement.textContent.includes('!')) throw Error('Error indicator: '+id);
    for (const mood of ['workingMutter','idlePoke','quietMutter','errorMutter']) {
      const line = pickDialogue(id+'@评审', mood);
      if (!line || pickDialogue(id, mood, line) === line) throw Error('Dialogue: '+id);
    }
    const paths = Object.values(getMascotProfile(id).sprites);
    if (new Set(paths).size !== 6) throw Error('Missing poses: '+id);
    await Promise.all(paths.map(async src => {
      const img = new Image();
      img.src = src;
      await img.decode();
      if (img.naturalWidth !== 192 || img.naturalHeight !== 192) throw Error(src);
    }));
  }
  return !getMascotProfile('doubao') && !document.querySelector('aside img') &&
    document.querySelector('aside [role=img]').textContent.trim() === '豆' &&
    document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight;
};
window.render();
`;

app.whenReady().then(async () => {
  const assets = path.join(dist, 'assets');
  fs.copyFileSync(path.join(assets, fs.readdirSync(assets).find(f => f.endsWith('.css'))), path.join(tmp, 'theme.css'));
  fs.cpSync(path.join(dist, 'mascots'), path.join(tmp, 'mascots'), { recursive: true });
  await require('esbuild').build({
    stdin: { contents: fixture, resolveDir: __dirname, loader: 'jsx' },
    bundle: true, jsx: 'automatic', format: 'esm', outfile: path.join(tmp, 'fixture.js'),
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  fs.writeFileSync(path.join(tmp, 'index.html'), `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'self';style-src 'self' 'unsafe-inline';connect-src 'none'">
    <link rel="stylesheet" href="theme.css"><body class="bg-canvas text-ink"><div id="root"></div>
    <script type="module" src="fixture.js"></script></body></html>`);
  const win = new BrowserWindow({ show:false, frame:false, width:980, height:752, enableLargerThanScreen:true,
    webPreferences: { sandbox:true, nodeIntegration:false, contextIsolation:true, backgroundThrottling:false } });
  const run = js => win.webContents.executeJavaScript(js);
  await win.loadFile(path.join(tmp, 'index.html'));
  assert(await run('window.verify()'), 'Static badge and minimum window');
  const hands = "[...document.querySelectorAll('.studio-character img')].map(img=>img.src.split('-').pop())";
  const seen = await run(`new Promise(resolve => {
    const frames = [${hands}];
    const timer = setInterval(() => {
      frames.push(${hands});
      if (frames.length >= 12) { clearInterval(timer); resolve(frames); }
    }, 80);
  })`);
  const reduced = await run("matchMedia('(prefers-reduced-motion: reduce)').matches");
  for (let i = 0; i < 4; i++) {
    assert.deepEqual([...new Set(seen.map(row => row[i]))].sort(), reduced ? ['typing1.png'] : ['typing1.png','typing2.png']);
  }
  for (const theme of ['light', 'dark']) {
    await run(`document.documentElement.dataset.theme='${theme}'`);
    await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
    assert(await run('window.verify()'));
    if (output) {
      fs.mkdirSync(output, { recursive:true });
      fs.writeFileSync(path.join(output, 'mascots-'+theme+'.png'), (await win.capturePage()).toPNG());
    }
  }
  await run('window.render(true)');
  const [waiting, ...active] = await run(hands);
  assert.equal(waiting, 'thinking.png');
  assert(active.every(pose => /^typing[12]\.png$/.test(pose)));
  assert.equal(await run("document.querySelector('#qwen button').click(); window.opened"), 'qwen');
  await run('window.render(false)');
  assert.equal((await run(hands))[0], 'typing1.png');
  console.log('Review mascots passed, reduced motion:', reduced);
  app.quit();
}).catch(error => {
  console.error(error);
  app.exit(1);
});
