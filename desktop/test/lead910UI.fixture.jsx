// Isolated renderer. No preload, network service, account, or model.
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { LeadModePicker, PlanningRecovery, RouteCard } from '../src/components/leadRouting';
import { CoordinationCard } from '../src/components/coordination';
import { setLanguage } from '../src/i18n/index';
import { english } from '../src/i18n/strings';
import { lead910 } from '../src/i18n/lead910';

Object.assign(english,lead910);
const root = createRoot(document.getElementById('root'));
const events = [];
const el = selector => document.querySelector(selector);
const has = text => document.body.innerText.includes(text);
const btn = label => [...document.querySelectorAll('button')].find(b=>b.textContent.trim()===label);
const eventCount = type => events.filter(e=>e.type===type).length;
const attempt = {agent:'gemini', kind:'lead', status:'failed', tokens:4220, durationMs:3400, cacheRead:2800};
const worker = {agent:'codex', kind:'task', status:'ok', tokens:17480, durationMs:16300, cacheRead:9200};
const failed = {
  calls:1, reported:1, tokens:4220, planningCalls:1, planningTokens:4220, failedCalls:1,
  input:4120, output:100, cacheRead:2800, durationMs:3400, elapsedMs:4000, overheadMs:600,
  incomplete:false, rows:[attempt],
};
const mixed = {
  calls:3, reported:2, tokens:21700, planningCalls:2, planningTokens:4220, failedCalls:1,
  input:20100, output:1600, cacheRead:12000, durationMs:20500, elapsedMs:28100, overheadMs:7600,
  incomplete:true, rows:[attempt,{agent:'codex',kind:'lead',status:'ok',durationMs:800},worker],
};
const local = {
  ...mixed, localPlan:true, calls:1, reported:1, tokens:17480, planningCalls:0, planningTokens:0, failedCalls:0,
  input:15980, output:1500, cacheRead:9200, durationMs:16300, elapsedMs:18300, overheadMs:2000,
  incomplete:false, rows:[worker],
};

function Progress({en,usage}) {
  const title=en?'Document the download and setup steps':'补充下载和启动说明';
  const task={id:'a',title,type:'writing',instructions:title,acceptance:'README',dependsOn:[]};
  const end = Date.UTC(2026,11,23,4,45,12);
  const record={
    grant:{id:'g',messageId:'m',conversationId:'c',projectKey:'test',goal:title,base:'123abc',ref:'main',
      callLimit:6,minutes:30,expiresAt:end+1800000-usage.elapsedMs,strategy:'solo',afterFirst:false,combine:false,
      tasks:[{taskId:'a',member:'codex',title,label:'Codex',prompt:title,reason:'',fingerprint:'demo'}]},
    started:end-usage.elapsedMs,ended:end,phase:'completed',calls:1,reportedTokens:17480,usage,
    message:en?'The README is ready for review.':'README 已更新，请核对安装步骤。',
    tasks:[{taskId:'a',sessionId:'work',phase:'pending',message:''}],
  };
  const client={onWorkSessions(){return ()=>{};},async coordinate(dir,cid,mid,cmd){
    if(dir!=='/tmp/demo'||cid!=='c'||mid!=='m'||cmd.type!=='status'||cmd.id!=='g')throw Error('unexpected action');
    events.push(cmd);
    return record;
  }};
  return <CoordinationCard client={client} dir="/tmp/demo" conversationId="c" messageId="m" coordinationId="g"
    reviewers={[]} plan={{goal:title,summary:'',tasks:[task]}}/>;
}

function Scene({page,en,disabled,narrow}) {
  const [mode,change] = useState('smart');
  const [draft,edit] = useState('');
  const request=(en?'Update the README with installation steps for macOS and Windows.':
    '在 README 里补充 macOS 和 Windows 的下载、安装和首次启动说明。')+
    (narrow?'\n'+('README_很长的文件名').repeat(140):'');
  const route={level:page==='other'?'deep':'local',reason:'document',request,
    member:page==='missing'?undefined:'gemini'};
  const restore=async()=>{
    events.push({type:'restore',request});
    if(page==='reject')throw new Error('demo');
    if(page==='defer')await new Promise(resolve=>{window.finish=resolve;});
    edit(request);
  };
  const recovery=['failure','absent','reject','defer'].includes(page);
  const progress=['progress','local','old'].includes(page);
  return <main className="h-screen overflow-y-auto bg-canvas text-ink px-4 py-6">
    <div className="mx-auto" style={{maxWidth:narrow?320:680}}>
      {progress ? <Progress en={en} usage={page==='progress'?mixed:page==='local'?local:
        {...local,localPlan:undefined,elapsedMs:undefined,overheadMs:undefined,incomplete:true}}/> : <>
        <div className="surface-card rounded-2xl p-4 mb-5">
          <LeadModePicker disabled={disabled} value={mode} onChange={value=>{events.push({type:'mode',value});change(value);}}/>
        </div>
        <p className="ml-auto rounded-2xl bg-hover p-3 text-[13px] w-fit max-w-[90%] [overflow-wrap:anywhere]">
          {narrow?request.split('\n')[0]:request}
        </p>
        {recovery ? <div className="surface-card rounded-2xl p-4 mt-3">
          <p className="text-err text-[13px]">{en?'Gemini could not return a valid plan.':'Gemini 未返回有效的执行计划。'}</p>
          <PlanningRecovery usage={page==='failure'?failed:undefined} disabled={disabled} onRestore={restore}/>
        </div> :
        <RouteCard route={route} disabled={disabled} onOpen={()=>events.push({type:'open'})}
          onRestore={page==='missing'?undefined:restore}/>}
        <textarea className="surface-card mt-5 text-[13px] rounded-xl w-full p-3" aria-label="Draft"
          value={draft} onChange={e=>edit(e.target.value)} placeholder={en?'Write a message…':'输入消息…'}/>
      </>}
    </div>
  </main>;
}
let revision=0;
function show(page='route',lang='zh-CN',disabled=false,narrow=false){
  setLanguage(lang);
  document.documentElement.dataset.theme=lang==='en'?'dark':'light';
  root.render(<Scene key={++revision} en={lang==='en'} {...{page,disabled,narrow}}/>);
}
Object.assign(window,{btn,el,events,has,show,eventCount});
show();
