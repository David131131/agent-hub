import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { DeliverablesView, OpenDeliverables } from '../src/components/deliverables';
import { InlineContext } from '../src/components/deliverables/InlineResults';
import { DeliveryReport } from '../src/components/DeliveryReport';
import { ViewResults } from '../src/components/ResultsGallery';

const root = createRoot(document.getElementById('root'));
const primary = '20261220-095720-a720';
const earlier = '20261219-072919-b571';
const unknown = '20261218-083210-c341';
const dir = '/demo/Mountains';
const time = 1797760640000;
const events = window.events = [];
const runs = [primary, earlier, unknown].map((runId, i) => ({
  runId, cwd: dir, goal: ['山行手记 · 周末徒步路线网站', '梳理步道分类', '准备首页文案'][i],
  conversationId: ['hike', 'map', undefined][i], startedAt: new Date(time - i * 86400000).toISOString(),
  outcome: i === 0 ? 'pending' : 'completed', verification: 'passed',
}));
const site = (old) => ({
  type: 'text/html',
  body: '<style>body{margin:0;background:#fbf8ef;color:#213f34;font:14px system-ui}nav{display:flex;padding:17px 6%;align-items:center;gap:20px;font-size:11px}b{font-size:14px;letter-spacing:2px;margin-right:auto}main{position:relative;isolation:isolate;overflow:hidden;min-height:280px;height:calc(100vh - 49px);background:linear-gradient(#e9e9ce,#f4d893)}i{position:absolute;inset:0;z-index:-1}h1{font:600 clamp(25px,min(6.5vw,10vh),54px) serif;margin:8px 0;letter-spacing:.04em}p{letter-spacing:.12em;margin-top:7px}section{padding:7% 7% 0}article{padding:24px 7%}small{letter-spacing:.22em;font-size:10px}</style>' +
  '<nav><b>峰间  /  RIDGES</b>徒步路线　 装备指南</nav><main><section><small>FIELD NOTES　 /　 VOL. 04</small><h1>' + (old ? '周末徒步提案' : '去山里，慢一点。') +
  '</h1><p>从林间小径，到群山之上。</p></section>' +
  '<i style="background:'+(old ? '#dadde2' : '#ef995b')+';left:67%;top:13%;width:19%;height:auto;bottom:auto;aspect-ratio:1;border-radius:50%"></i>' +
  '<i style="background:#abc0a3;clip-path:polygon(0 73%,27% 56%,48% 63%,73% 38%,89% 47%,100% 32%,100% 100%,0 100%)"></i>' +
  '<i style="background:#588478;clip-path:polygon(0 58%,18% 68%,32% 64%,53% 77%,71% 62%,88% 68%,100% 53%,100% 100%,0 100%)"></i>' +
  '<i style="background:#285548;clip-path:polygon(0 78%,21% 71%,48% 85%,63% 82%,87% 93%,100% 76%,100% 100%,0 100%)"></i>' +
  '</main><article><small>01  /  TRAILS</small><h2>本周推荐路线</h2></article><script>parent.location="about:blank"</script>',
});
function art(hue) {
  const canvas = document.createElement('canvas');
  canvas.width=720;canvas.height=460;
  const c=canvas.getContext('2d');
  c.fillStyle='#f4efdb'; c.fillRect(0,0,720,460);
  c.fillStyle=hue===0?'#ec9159':'#e6b061'; c.beginPath(); c.arc(488-hue*40,171,89,0,Math.PI*2); c.fill();
  for(let i=0;i<5;i++) {
    c.fillStyle='hsl('+ (150+hue*32) +' 24% '+(72-i*11)+'%)';
    c.beginPath();c.moveTo(0,460);
    for(let x=0;x<=720;x+=3)c.lineTo(x,202+46*i+48*Math.sin(x/118+i+hue)+13*Math.sin(x/44));
    c.lineTo(720,460);c.fill();
  }
  return {type:'image/png',body:canvas.toDataURL().split(',')[1]};
}
let tick=0;
let status;
function item(name,type,source='candidate',extra={}) {
  return { dir, name, type, source, id:source+'-'+name, revision:'r1', availability:'available', size:15360, modified:time,
    change:source==='candidate'?'modified':undefined, agents:['codex','claude'], taskIds:['homepage'], ...extra };
}
const delivery = { outcome:'pending', verification:{ status:'passed', checks:[],repairs:[],baseline:[],files:['index.html','notes.md','map.png','ridges.csv','theme.ts','data.json','src/entry.tsx','overview.pdf','terrain.obj','river.wav'] } };
const client = {
  async listArtifacts(q) {
    events.push(['list',q]);
    if(q.dir==='/empty')return {items:[],warnings:[]};
    if(q.dir==='/error')throw Error('项目已移动');
    if(q.runId===earlier || q.runId===unknown)return {items:[item('index.html','web','snapshot',{availability:'missing'})],warnings:['历史快照缺失']};
    if(!q.runId)return {items:[item('index.html','web','current'),item('新插图.png','image','generated',{assetId:'new',conversationId:'hike'})],warnings:[]};
    return {delivery, durationMs:512000,tokens:86420,agents:['claude','codex','gemini'],warnings:[],items:[
      item('index.html','web'),item('index.html','web','before'),
      item('images/map.png','image'),item('images/map.png','image','before'),
      item('guide/notes.md','document'),item('ridges.csv','table'),item('theme.ts','code'),item('theme.ts','code','before'),
      item('data.json','code'),item('src/'+ 'long'.repeat(30) +'.tsx','code'),
      item('overview.pdf','document'),item('terrain.obj','model'),item('river.wav','audio'),
    ].map(a=>({...a,runId:q.runId}))};
  },
  async getArtifact(a) {
    events.push(['read',a]);
    if(a.name.endsWith('.html'))return site(a.source==='before');
    if(a.name.endsWith('.png'))return art(a.source==='before'?1:0);
    if(a.name.endsWith('.csv'))return {type:'text/csv',body:'路线,里程,备注\n北岭,13,"山间,云海"\n南峰,6,"林间\n小路"'};
    if(a.name.endsWith('.json'))return {type:'text/plain',body:'{"trails":[1,2],"region":"浙西"}'};
    if(a.name.endsWith('.md'))return {type:'text/markdown',body:'# 出发前的准备\n\n- 饮水\n- 徒步鞋'};
    if(a.name.endsWith('.pdf'))throw Error('暂不支持此格式，请另存后在本机打开。');
    if(a.name.endsWith('.obj'))return {type:'model/obj',body:'v 0 0 0\nv 0 1 0\nv 1 0 0\nf 1 2 3'};
    if(a.name.endsWith('.wav'))return {type:'audio/wav',body:'UklGRiYAAABXQVZFZm10IBAAAAABAAEARKwAAESsAAABAAgAZGF0YQIAAACAgA=='};
    return {type:'text/plain',body:'export const region = "ridge";\nconst size = '+(a.source==='before'?'12':'14')+';\n'};
  },
  async exportArtifacts(opts){events.push(['export',opts]);return true;},
  async detectRuntime(source){
    events.push(['detect',source]);
    return [{kind:'flask',title:'Flask',entry:'app.py',unavailable:'未找到 Flask 依赖',web:true,fingerprint:'flask'},
      {kind:'fastapi',title:'FastAPI',entry:'main.py',details:['已检测到项目虚拟环境','服务入口 main:app'],web:true,fingerprint:'test'},
      {kind:'electron',title:'Electron',entry:'main.js',details:['已检测到 Electron 入口'],web:false,fingerprint:'app'}];
  },
  async startRuntime(req){
    events.push(['start',req]);
    status={id:'job-'+(++tick),kind:req.kind,web:req.kind!=='electron',phase:window.phase||'running',
      port:8000,docsPath:'/docs',logs:['启动本地测试服务','GET / 200','GET /docs 200']};
    window.mostRecentJob=status.id;
    if(window.delay)await new Promise(r=>setTimeout(r,300));
    return status;
  },
  async stopRuntime(id){events.push(['stop',id]);},
  async getRuntimeStatus(id){events.push(['poll',id]);return {...status,phase:window.phase || 'running'};},
  onPageExit(cb){window.onExit=cb;return ()=>{window.onExit=undefined;};},
  async showRuntime(...args){events.push(['web',...args]);},
  async resizePage(...args){events.push(['resize',...args]);},
  async closePage(token){events.push(['hide',token]);},
  async capturePage(token){events.push(['capture',token]);return Uint8Array.from(atob(art(2).body),c=>c.charCodeAt(0));},
};
const onFeedback = async draft => {events.push(['draft',draft]);};
window.render=(key,params={})=>flushSync(()=>root.render(
  params.inline ? <InlineContext.Provider value={{
    client, dir, conversationId:'hike',agents:['claude','codex'], feedback:(runId,draft)=>onFeedback({...draft,runId}),
    open:(id,ref)=>{events.push(['jump',ref]);window.render('selected',{initialArtifact:ref});},
  }}>
    <OpenDeliverables.Provider value={id=>events.push(['view',id])}>
      <div className="h-full overflow-auto bg-canvas text-ink px-6 py-5">
        <div className="max-w-3xl mx-auto flex flex-col gap-4">
          <div className="self-end rounded-2xl bg-active px-4 py-2 text-sm">做一个周末徒步路线网站，再给首页配一张山景插图。</div>
          <p className="text-sm">首页和插图已完成。可以先看下方预览，再决定是否采纳。</p>
          <DeliveryReport inline key={key} runId={primary} delivery={delivery}/>
        </div>
      </div>
    </OpenDeliverables.Provider>
  </InlineContext.Provider> :
  params.legacy ? <OpenDeliverables.Provider value={id=>events.push(['view',id])}><ViewResults runId={primary} delivery={delivery}/></OpenDeliverables.Provider> :
  <DeliverablesView key={key} client={client} dir={dir} runs={runs} conversationId="hike" assets={[]}
    agents={['claude','codex']} onFeedback={onFeedback} initialRunId={primary} onSelectRun={id=>events.push(['run',id])}
    onPreview={i=>events.push(['page',i])} onReview={id=>events.push(['review',id])} {...params}/>));
window.el = selector=>document.querySelector(selector);
window.by = label=>el('[aria-label="'+label+'"]');
window.btn = name=>[...document.querySelectorAll('button')].find(b=>b.innerText.trim()===name);
window.file = name=>el('[data-file="'+name+'"]');
window.pick = (label,v)=>{const n=by(label);n.value=v;n.dispatchEvent(new Event('change',{bubbles:true}));};
window.fill = (label,v)=>{const n=by(label);Object.getOwnPropertyDescriptor(Object.getPrototypeOf(n),'value').set.call(n,v);n.dispatchEvent(new Event('input',{bubbles:true}));};
window.all = name=>events.filter(e=>e[0]===name).map(e=>e[1]);
window.agentHub={};
window.ready=true;
