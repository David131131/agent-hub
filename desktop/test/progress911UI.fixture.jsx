import {createRoot} from 'react-dom/client';
import {english} from '../src/i18n/strings';
import {progress911} from '../src/i18n/progress911';
import {setLanguage} from '../src/i18n';
import {RoundView} from '../src/components/workSessions/RoundView';
import {WorkScene} from '../src/components/workSessions/WorkScene';
import {Composer} from '../src/components/workSessions/Composer';
import {CoordinationProgress} from '../src/components/coordination/CoordinationProgress';
import {RequestUsage} from '../src/components/strategy/RequestUsage';

// Mirror the integration entry in this isolated renderer, without reading user data.
Object.assign(english,progress911);
const root=createRoot(document.getElementById('root'));
const calls=[];
const member={id:'codex',label:'Codex',engine:'native',resume:'native',fingerprint:'local'};
const channel={ready:true, change:cmd=>{calls.push(cmd);}};
const drafts={text:()=>'',error:()=>'',flush:()=>{}};
const usage={
  calls:3,reported:2,tokens:21700,input:20100,output:1600,cacheRead:32500,planningCalls:2,
  planningTokens:4220,failedCalls:1,durationMs:38100,elapsedMs:34200,overheadMs:2800,incomplete:true,
  rows:[
    {agent:'gemini',kind:'lead',status:'failed',stage:'planning',tokens:4220,input:4120,output:100,
      cacheRead:23000,durationMs:3400,promptChars:98},
    {agent:'claude',kind:'lead',status:'ok',stage:'planning',durationMs:17000},
    {agent:'codex',kind:'task',status:'ok',stage:'execution',tokens:17480,input:15980,output:1500,
      cacheRead:9500,cacheInInput:true,durationMs:17700,promptChars:512},
  ],
};
const make=(started=Date.now())=>({
  id:'r-001',taskId:'settings',prompt:'Add an export option to the settings page.',
  phase:'running',started,live:{stage:'executing',since:started},message:'等待成员执行',
  activity:['准备独立工作目录','等待成员执行'],files:[],checks:[],
});
function Team({round,en}){
  const title=en?'Export preferences':'导出偏好设置';
  const item={taskId:'settings',title,member:'codex',label:'Codex',prompt:round.prompt};
  const second={...item,taskId:'summary',label:'Gemini',member:'gemini',title:en?'Add a test':'添加测试'};
  const queued={...make(),id:'r-002',taskId:'summary',phase:'waiting',message:'同一账号不允许并行，等待成员执行',
    live:{stage:'queued',since:Date.now()}};
  const record={grant:{id:'g',projectKey:'p',goal:en?'Export account preferences':'支持导出账号偏好设置',
    tasks:[item,second],callLimit:5,minutes:30,expiresAt:Date.now()+1200000,strategy:'parallel'},
    calls:1,phase:'running',message:'正在执行已授权的分工',started:round.started,
    tasks:[round,queued].map((r,i)=>({taskId:r.taskId,sessionId:'s'+i,phase:r.phase,round:r,message:'等待成员执行'}))};
  return <div className="text-xs bg-surface rounded-2xl border border-line leading-relaxed">
    <CoordinationProgress reviewers={[]} plan={{tasks:[]}} record={record} onAssistance={id=>calls.push({assist:id})}/>
  </div>;
}
function show(page='work',lang='zh-CN',round=make(),narrow=false){
  setLanguage(lang);
  const en=lang==='en';
  document.documentElement.dataset.theme=en?'dark':'light';
  const session={id:'s',member,rounds:[round],draft:'',title:'Preferences',candidateId:round.head?round.id:undefined};
  const state={sessions:[session],members:[member],projectKey:'project',revision:1};
  window.r=round;
  root.render(<main className="h-screen bg-canvas text-ink text-xs flex min-w-0" key={page+lang}>
    {page==='work' ? <>
      <section id="work" className="flex-1 min-w-0 flex flex-col">
        <header className="border-b border-line px-4 py-3 text-[13px] font-semibold">Codex · {en?'Export preferences':'导出偏好设置'}</header>
        <div className="flex-1 min-h-0 overflow-auto p-4">
          <RoundView round={round} index={1} current candidate={!!round.head} engine="native" member="Codex"/>
        </div>
        <Composer session={session} channel={channel} state={state} drafts={drafts}
          actions={{act:(_id,operation)=>operation()}} assist={id=>calls.push({assist:id})}/>
      </section>
      <WorkScene session={session} channel={channel} wide/>
    </> : <section id="card" className="mx-auto py-4 text-xs leading-relaxed overflow-auto" style={{width:narrow?320:652}}>
        {page==='team'? <Team round={round} en={en}/> :
          <RequestUsage usage={page==='progress'?{calls:2,reported:1,tokens:35879,planningCalls:1,planningTokens:35879,
            failedCalls:0,durationMs:361994,incomplete:false,input:23456,output:12423,cacheRead:51629,
            rows:[{agent:'gemini',kind:'lead',status:'ok',stage:'planning',tokens:35879,input:23456,output:12423,cacheRead:51629,durationMs:361994},
              {agent:'gemini',kind:'task',status:'started',stage:'execution',inFlight:true}]}:page==='live'?{calls:1,reported:0,tokens:0,planningCalls:0,planningTokens:0,
            failedCalls:0,durationMs:0,localPlan:true,incomplete:false,
            rows:[{agent:'gemini',kind:'task',status:'started',stage:'execution',inFlight:true}]}:page==='missing'?{calls:1,reported:0,tokens:0,planningCalls:1,planningTokens:0,
            failedCalls:1,durationMs:0,incomplete:true,rows:[{agent:'gemini',status:'failed',kind:'lead'}]}:usage}/>}
      </section>}
  </main>);
}
const el=s=>document.querySelector(s);
Object.assign(window,{show,make,calls,el,has:text=>document.body.innerText.includes(text),
  btn:label=>[...document.querySelectorAll('button')].find(b=>b.innerText.trim()===label)});
show();
