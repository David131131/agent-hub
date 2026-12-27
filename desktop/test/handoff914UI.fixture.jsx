import {createRoot} from 'react-dom/client';
import {ImageHandoffCard} from '../src/components/handoff914';
import {RequestUsage} from '../src/components/strategy/RequestUsage';
import {english} from '../src/i18n/strings';
import {handoff914} from '../src/i18n/handoff914';
import {setLanguage} from '../src/i18n';

Object.assign(english,handoff914);
const host=createRoot(document.getElementById('root'));
const sample=Uint8Array.from(atob(SAMPLE_PNG),c=>c.charCodeAt(0));
const plan={
  role:'lead',id:'msg',content:'Design the landing page',timestamp:'2026-12-21',
  pendingImage:{projectKey:'A',conversationId:'home',userId:'u',binding:'first'},
  imageJob:{agent:'gemini',status:'failed',flow:{state:'waiting',recipients:['claude','codex'],tasks:2,finish:'timeout'}},
};
const receipt={calls:5,reported:4,planningCalls:1,planningTokens:3300,tokens:24300,input:19900,output:4400,
  failedCalls:1,incomplete:true,durationMs:38700,elapsedMs:67400,overheadMs:28700,
  cacheRead:14500,uncachedInput:3500,reasoning:960,localChecks:12,handoffMs:12400,
  rows:[
    {stage:'planning',agent:'claude',kind:'lead',tokens:3300,input:2900,output:400,durationMs:2900,status:'ok'},
    {stage:'media',agent:'gemini',kind:'media',tokens:7800,input:7000,output:800,cacheRead:7000,
      status:'failed',durationMs:16700,reasoning:600},
    {stage:'execution',phase:'development',agent:'codex',kind:'task',tokens:12900,input:9700,output:3200,
      cacheRead:6200,cacheInInput:true,uncachedInput:3500,reasoning:360,status:'ok',durationMs:18000},
    {stage:'execution',phase:'verification',agent:'claude',kind:'task',tokens:300,input:300,output:0,cacheRead:1300,
      status:'ok',durationMs:1100},
    {stage:'execution',phase:'repair',agent:'claude',kind:'task',status:'cancelled'},
  ]};
const requests=[], deferred=[], lateFiles=[], urls=new Set();
const create=URL.createObjectURL.bind(URL), revoke=URL.revokeObjectURL.bind(URL);
URL.createObjectURL=file=>{const url=create(file);urls.add(url);return url;};
URL.revokeObjectURL=url=>{urls.delete(url);revoke(url);};
const el=s=>document.querySelector(s);
const has=s=>document.body.innerText.includes(s);
const btn=s=>[...document.querySelectorAll('button')].find(b=>[b.textContent.trim(),b.ariaLabel].includes(s));
let current=structuredClone(plan), settings={lang:'zh-CN',dark:false,width:620,busy:false,recover:true};
const toggle=s=>{settings={...settings,...s};draw();};
const files=()=>el('input[type=file]');
function draw(){
  setLanguage(settings.lang);
  document.documentElement.dataset.theme=settings.dark?'dark':'light';
  const command=async file=>{requests.push(file);await new Promise((resolve,reject)=>deferred.push({resolve,reject}));};
  host.render(<main className="bg-canvas min-h-full px-4 py-6 text-ink text-sm">
    <article style={{maxWidth:settings.width}} className="mx-auto bg-surface py-4 px-5 rounded-2xl border border-line">
      <strong className="text-base">{settings.lang==='en'?'Portfolio home':'个人作品集首页'}</strong>
      <ImageHandoffCard message={current} busy={settings.busy} onRecover={settings.recover?command:undefined}/>
      <RequestUsage usage={settings.missing ? {calls:1,reported:0,planningCalls:1,planningTokens:0,tokens:0,
        failedCalls:1,incomplete:true,durationMs:0,rows:[{agent:'claude',kind:'lead',status:'failed'}]}:receipt}/>
    </article>
  </main>);
}
function view(state='waiting',extras={}){
  current=structuredClone(plan);
  if (state==='legacy') delete current.imageJob.flow;
  else {
    current.imageJob.flow.state=state;
    if(state!=='waiting'){
      current.plan={tasks:[{},{}]};
      current.planDecision='pending';
      if(state==='ready'){
        current.imageJob.status='generated';
        current.imageJob.flow.finish='late-failure';
        current.imageJob.flow.evidence='workspace';
      }
      delete current.pendingImage;
    }
  }
  Object.assign(current,extras);
  draw();
}
async function pick(kind='png'){
  const transfer=new DataTransfer();
  const add=(data,name)=>transfer.items.add(new File([data],name));
  if(kind==='png') add(sample,'Studio.png');
  if(kind==='late'){
    const file=new File([sample],'Late.png');
    file.arrayBuffer=()=>new Promise(resolve=>lateFiles.push(()=>resolve(sample.buffer)));
    transfer.items.add(file);
  }
  if(kind==='many'){add(sample,'Studio.png');add(sample,'Studio2.png');}
  if(kind==='bad') add('<svg></svg>','design.webp');
  if(kind==='broken') add(sample.slice(0,12),'broken.png');
  if(kind==='large') add(new Uint8Array(20*1024*1024+1),'portrait.png');
  if(kind==='jpg'||kind==='webp'){
    const canvas=document.createElement('canvas');
    canvas.width=96;canvas.height=120;
    const ctx=canvas.getContext('2d');
    ctx.fillStyle='#14455c';ctx.fillRect(0,0,96,120);
    const data=await new Promise(resolve=>canvas.toBlob(resolve,kind==='jpg'?'image/jpeg':'image/webp'));
    add(data,'A very long name '.repeat(10)+'.'+kind);
  }
  const field=files();
  Object.defineProperty(field,'files',{value:transfer.files,configurable:true});
  field.dispatchEvent(new Event('change',{bubbles:true}));
}
Object.assign(window,{plan,view,toggle,pick,el,has,btn,files,requests,deferred,lateFiles,urls});
draw();
