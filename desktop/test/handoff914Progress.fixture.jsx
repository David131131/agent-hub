import {createRoot} from 'react-dom/client';
import {useState} from 'react';
import {useWorkState} from '../src/components/workSessions/useWorkState';
import {useConsultations} from '../src/components/consultations/useConsultations';
import {ActivityClock, CheckActivity, Phase} from '../src/components/workSessions/ProgressLine';
import {teamDesks} from '../src/components/pixel/teamDesks';
import {PixelBoardStudio} from '../src/components/pixel/PixelBoardStudio';
import {setLanguage} from '../src/i18n';

let hidden=false;
Object.defineProperty(document,'hidden',{configurable:true,get:()=>hidden});
const hide=value=>{hidden=value;document.dispatchEvent(new Event('visibilitychange'));};
const wake=()=>{hide(false);window.dispatchEvent(new Event('focus'));document.dispatchEvent(new Event('resume'));};
const signals={work:new Set(),consult:new Set()};
const calls=[], delayed=[];
let delayNext=false;
const emit=(dir='A',kind='work')=>signals[kind].forEach(fn=>fn(dir));
const listen=kind=>fn=>{signals[kind].add(fn);return ()=>signals[kind].delete(fn);};
const now=Date.now();
const make=(dir,id='codex')=>({projectKey:dir,revision:1,members:[],sessions:[{
  id:'w',title:'Landing page',member:{id,label:id,engine:'native'},rounds:[{
    id:'work-'+dir,taskId:'work',started:now-400_000,phase:'running',live:{stage:'executing',since:now-400_000,lastOutputAt:now},
    message:'已收到成员输出',activity:['等待成员执行','已收到成员输出'],checks:[],files:[],
  }],
}]});
const discuss=dir=>({projectKey:dir,revision:1,members:[],topics:[{id:'discussion',member:{id:'gemini'},phase:'running',title:'Palette'}]});
const books={A:make('A'),B:make('B','claude')},topics={A:discuss('A'),B:discuss('B')};
const latest=dir=>books[dir].sessions[0].rounds[0];
function finish(dir='A') {
  Object.assign(latest(dir),{ended:Date.now(),phase:'pending',answer:'Ready '+dir});
  topics[dir].topics[0].phase='idle';
  topics[dir].revision++;
  books[dir].revision++;
}
const read=kind=>async(dir,c)=>{
  calls.push({kind,dir,type:c.type});
  if(c.type!=='list')throw Error('Unexpected dispatch');
  const snapshot=structuredClone(kind==='work'?books[dir]:topics[dir]);
  if(delayNext===kind){delayNext=false;await new Promise(resolve=>delayed.push(resolve));}
  return snapshot;
};
const client={workSessions:read('work'),onWorkSessions:listen('work'),consultations:read('consult'),onConsultations:listen('consult')};
function Live(){
  const [dir,change]=useState('A');
  window.change=change;
  const work=useWorkState(dir,client);
  const session=useConsultations(dir,client);
  const round=work.state?.sessions[0]?.rounds[0];
  const team=teamDesks({enabledAgents:['codex','gemini','claude'],lead:'claude',reviewer:'codex'},{
    workspace:{activity:'idle'},sessions:work.state?.sessions,topics:session.state?.topics,onOpen() {},
  });
  return <main className="bg-canvas text-ink min-h-full p-5 space-y-5 text-sm">
    <PixelBoardStudio team={team}/>
    <div id="work" data-project={work.state?.projectKey} className="mx-auto max-w-2xl">
      {round && <div className="space-y-2">
        <div className="flex flex-wrap gap-3 items-center"><Phase round={round}/>
          {round.ended == null && <ActivityClock round={round}/>}</div>
        {round.ended==null && <CheckActivity progress={{started:round.started,index:1,total:1,name:'typecheck',lastOutput:round.live?.lastOutputAt}}/>}
        <p>{round.answer}</p>
      </div>}
    </div>
    <div id="discussion" hidden data-project={session.state?.projectKey}>{session.state?.topics[0]?.phase}</div>
  </main>;
}
const el=q=>document.querySelector(q);
const langs=english=>{setLanguage(english?'en':'zh-CN');document.documentElement.dataset.theme=english?'dark':'light';emit('B');};
Object.assign(window,{el,emit,books,topics,latest,calls,delayed,finish,hide,wake,langs,
  hold:kind=>{delayNext=kind;}, count:kind=>calls.filter(c=>c.kind===kind).length,
  reading:()=>Array.from(document.querySelectorAll('[role=timer]'),e=>e.textContent),
  ready:dir=>el('#work').dataset.project===dir&&el('#discussion').dataset.project===dir,
});
createRoot(el('#root')).render(<Live/>);
