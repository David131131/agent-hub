// Offline renderer. The host owns all decisions and all model calls.
import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import { setLanguage } from '../src/i18n/index';
import { english } from '../src/i18n/strings';
import { validation915 } from '../src/i18n/validation915';
import { ValidationModePicker, RoundEfficiency } from '../src/components/validation';
import { RequestUsage } from '../src/components/strategy/RequestUsage';
import { RoundView } from '../src/components/workSessions/RoundView';

Object.assign(english,validation915);
const root=createRoot(document.getElementById('root'));
const events=[];
const el=selector=>document.querySelector(selector);
const has=text=>document.body.innerText.includes(text);
const all=type=>events.filter(x=>x.type===type);
const btn=label=>[...document.querySelectorAll('button')].find(b=>b.getClientRects().length &&
  [b.getAttribute('aria-label'),b.textContent.trim()].includes(label));
const base={
  id:'run-1',taskId:'work',prompt:'Check the player',started:Date.now()-120000,message:'',
  activity:['npm run test:player'],files:['src/player.ts'],checks:[],phase:'running',
  live:{stage:'executing',since:Date.now()-119000},lastToolAt:Date.now()-20000,
};
const request={
  calls:3,reported:3,tokens:135000,planningCalls:1,planningTokens:5000,
  durationMs:94000,elapsedMs:113000,failedCalls:0,incomplete:false,localChecks:16,
  input:120000,output:15000,cacheRead:105000,uncachedInput:15000,reasoning:2400,
  rows:[
    {agent:'gemini',kind:'lead',stage:'planning',status:'ok',tokens:5000,input:4400,output:600,durationMs:12000},
    {agent:'qwen',kind:'task',stage:'execution',phase:'development',status:'ok',tokens:104000,
      input:92800,output:11200,cacheRead:84000,cacheInInput:true,uncachedInput:8800,reasoning:2000,durationMs:68000},
    {agent:'qwen',kind:'task',stage:'execution',phase:'development',status:'ok',tokens:26000,
      input:22800,output:3200,cacheRead:21000,cacheInInput:true,uncachedInput:1800,reasoning:400,durationMs:14000},
  ],
};

let generation=0;
function show(options={}) {
  setLanguage(options.en?'en':'zh-CN');
  document.documentElement.dataset.theme=options.dark?'dark':'light';
  root.render(<Fixture key={++generation} initial={options}/>);
}
const emit=(type,value)=>events.push({type,value});
Object.assign(window,{el,btn,show,events,all,has});

function Fixture({initial}) {
  const [s,update]=useState(initial);
  const patch=delta=>update(prev=>({...prev,...delta}));
  window.patch=patch;
  const validation={
    mode:s.mode??'smart',scope:'standard',checks:(s.count??4)+2,
    repeat:{kind:'test',level:s.level??'repeat',count:s.count??4,result:s.result??'passed'},
    ...s.validation,
  };
  const round={...base,prompt:s.en?'Fix the player’s pause button and run the player tests.':'修复播放器暂停按钮，运行相关测试。',...s.round};
  const draft=text=>{
    emit('draft',{id:round.id,text});
    if(s.reject)throw Error('private-host-error');
    if(s.defer)return new Promise((resolve,reject)=>{window.settle=fail=>fail?reject(Error('late-error')):resolve();});
  };
  const done={...round,ended:Date.now(),phase:'pending',continuity:'verified',head:'test-candidate',canReview:true,inputTokens:22000};
  const history=[{...done,id:'prev1',inputTokens:10000},{...done,id:'prev2',inputTokens:15000},done];
  const receipt={...validation,repeat:undefined,checks:s.view==='usage'?0:validation.checks,local:16,extended:true,
    self:{method:s.method??'estimated',tokens:26000,total:130000},...s.receipt};
  const view=s.view??'live';
  return <main className="bg-canvas text-ink overflow-y-auto" style={{height:'100vh',padding:'16px'}}>
    <div style={{maxWidth:s.narrow?310:620,margin:'0 auto'}} className="space-y-3">
      {view==='live' && <aside className="rounded-2xl p-4 bg-surface">
        <ValidationModePicker value={s.mode} disabled={s.disabled}
          onChange={mode=>{emit('mode',mode);patch({mode});}}/>
      </aside>}
      <article className="rounded-2xl p-4 bg-surface space-y-2">
        <header className="text-sm font-medium">
          {view==='usage'?(s.en?'Request summary':'需求摘要'):(s.en?'Codex · Player controls':'Codex · 播放器控制')}
        </header>
        {view==='live' && <>
          {!s.narrow && <div data-log=""><RoundView round={round} member="Codex" engine="native" current index={3}
            review={id=>emit('review',id)}/></div>}
          <RoundEfficiency round={{...round,validation:s.legacy?undefined:validation}} onDraft={s.readonly?undefined:draft}/>
        </>}
        {view==='finished' && <RoundEfficiency round={{...done,validation:s.legacy?undefined:receipt}}
          history={s.trend?history:undefined} onDraft={draft}/>}
        {view==='usage' && <RequestUsage usage={{...request,validation:s.legacy?undefined:Array(s.entries??1).fill(receipt)}}/>}
      </article>
    </div>
  </main>;
}

show();
