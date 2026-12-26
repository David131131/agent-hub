// Local-only coordination receipts and draft callbacks for the isolated renderer.
import {createRoot} from 'react-dom/client';
import {CoordinationCard} from '../src/components/coordination';
import {setLanguage} from '../src/i18n/index';
import {english} from '../src/i18n/strings';
import {lead99} from '../src/i18n/lead99';
Object.assign(english,lead99);
const root = createRoot(document.getElementById('root'));
const actions=[];
const all = type => actions.filter(e=>e.type===type);
const el = selector=>document.querySelector(selector);
const btn = text=>[...(el('dialog[open]')||document).querySelectorAll('button')].find(b=>
  b.getClientRects().length && [b.ariaLabel,b.title,b.textContent.trim()].includes(text));
const field = label=>el('[aria-label="'+label+'"]');
const has = text=>document.body.innerText.includes(text);
function change(label,value){
  const node=field(label);
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node),'value').set.call(node,value);
  node.dispatchEvent(new Event(node.nodeName==='SELECT'?'change':'input',{bubbles:true}));
}
const codex = {id:'codex',label:'Codex',engine:'native',resume:'native',fingerprint:'codex-a',liveInput:true};
const claude = {...codex,id:'claude',label:'Claude',fingerprint:'claude-a',liveInput:false};
const gemini={...codex,id:'gemini',label:'Gemini',fingerprint:'recipient'};
const members=[codex,claude,{...gemini,engine:'hub',resume:'history'},{...codex,id:'blocked',label:'Offline',blocked:'offline'}];
const reviewers=members.slice(0,3).map(m=>({...m,name:m.label,model:'Demo'}));
const listeners=new Set();
const sample=(mode,en)=>{
  const parallel=mode==='parallel';
  const tasks=[
    ['schema','统一库存和预留规则','Unify inventory and reservations','不得超出可用库存。','Never oversell available stock.'],
    ['view','完善订单页面','Update order details','取消订单后释放预留量。','Release reservations on cancellation.'],
    ['check','补充回归测试','Add regression tests','重复取消不再释放库存。','Repeated cancellation cannot release stock twice.'],
  ].slice(0,parallel?2:3).map(([id,zh,title,check,acceptance],i,all)=>({
    id,title:en?title:zh,acceptance:en?acceptance:check,dependsOn:!parallel&&i?[all[i-1][0]]:[],
    type:'backend',instructions:'instructions-'+id,
  }));
  const plan={goal:en?'Keep orders and inventory in sync':'保持订单与库存一致',summary:'',tasks};
  const rows=tasks.map((task,i)=>({taskId:task.id,title:task.title,member:i===1?'claude':'codex'}));
  const suggested={tasks:rows,callLimit:6,minutes:45,afterFirst:!parallel,combine:parallel,tokenAlert:100000};
  const setup={projectKey:'demo',base:'base123',ref:'main',reasons:{schema:'按 Lead 计划指定的成员',view:'按 Lead 计划指定的成员',
    check:'按 Lead 计划指定的成员'},revision:'latest',members,permission:'请求批准',remaining:8,
    sessions:[{id:'old',member:'codex',title:'Core'},{id:'front',member:'claude',title:'Checkout'}],
    suggested,strategy:{primary:'codex',recommended:parallel?'parallel':'review',reason:parallel?'independent':'linked',
      skills:['strategy','tokens','quality','team']}};
  if(mode==='legacy')delete setup.strategy;
  if(mode==='continue'){
    setup.strategy.recommended='continue';
    setup.advice={strategy:'sequence',signals:[],criteria:[]};
    rows.forEach(t=>{t.member='codex';});
  }
  const receipt={id:'turn',taskId:'schema',phase:'pending',started:1,ended:2,head:'fca12e',tokens:17480,calls:1,canReview:false,continuity:'verified',
    message:'',prompt:'private material',activity:[],files:['inventory.ts'],checks:[],verification:'passed'};
  const record={grant:{...suggested,id:'grant',projectKey:'demo',conversationId:'chat',messageId:'proposal',revision:'latest',
    ref:setup.ref,base:setup.base,goal:plan.goal,expiresAt:Date.now()+120000,strategy:'review',afterFirst:false,
    tasks:rows.map((t,i)=>({...t,member:'codex',label:'Codex',reason:'按 Lead 计划指定的成员',prompt:'private material',
      acceptance:tasks[i].acceptance,fingerprint:codex.fingerprint}))},
    phase:'completed',started:1,ended:2,calls:1,reportedTokens:17480,message:en?'Candidate ready':'已生成候选',
    tasks:rows.map((t,i)=>({taskId:t.taskId,sessionId:'work',phase:'pending',message:'',round:!i?receipt:undefined})),
    usage:{calls:3,reported:2,tokens:21700,input:20100,output:1600,cacheRead:12600,durationMs:36200,planningCalls:1,
      planningTokens:4220,failedCalls:1,incomplete:true,rows:[
        {agent:'claude',kind:'lead',status:'ok',tokens:4220,durationMs:4200},
        {agent:'codex',kind:'task',status:'ok',tokens:17480,durationMs:32000,cacheRead:12600},
        {agent:'codex',kind:'repair',status:'failed'}]}};
  if(mode==='unreported') record.usage={calls:1,reported:0,tokens:0,planningTokens:0,planningCalls:1,
    durationMs:0,failedCalls:0,incomplete:true,rows:[{agent:'claude',kind:'lead',status:'started'}]};
  if(mode==='conflict'){
    record.grant.strategy='continue';
    record.grant.autonomy={mode:'smart',repairs:1,adjustments:1,handoffs:0,backups:[]};
    record.progress={state:'waiting',current:1,revision:4,repairs:0,adjustments:0,handoffs:0,done:['schema'],events:[],
      decision:'stage',canResume:true,reason:en?'Prior test conflicts with cancellation requirements.':'上一阶段测试与取消订单的要求冲突。'};
    record.phase='running';delete record.ended;
    record.message=record.progress.reason;
    delete record.usage;
  }
  return {plan,record,setup};
};
const client={
  onWorkSessions(fn){listeners.add(fn);return ()=>listeners.delete(fn);},
  async coordinate(dir,cid,mid,cmd){
    if(dir!=='/tmp/demo'||cid!=='chat'||mid!=='proposal')throw Error('wrong project');
    actions.push(structuredClone(cmd));
    if(cmd.type==='prepare')return structuredClone(data.setup);
    if(!['status','start','draft'].includes(cmd.type))throw Error('unexpected command');
    return structuredClone(data.record);
  },
};
let revision=0;
function show(mode='plan',lang='zh-CN'){
  setLanguage(lang);
  const en=lang==='en';
  const d=window.data=sample(mode,en);
  const id=['result','unreported','conflict'].includes(mode)?'grant':undefined;
  root.render(<main key={++revision} className="h-screen overflow-y-auto px-4 pb-4 bg-canvas text-ink">
    <div className="mx-auto" style={{maxWidth:730}}>
      <CoordinationCard client={client} dir="/tmp/demo" plan={d.plan} conversationId="chat" messageId="proposal"
        coordinationId={id} reviewers={reviewers} onOpenWork={()=>{}} onReview={()=>{}} onAssistance={()=>{}}
        onPreview={()=>{}} onBack={()=>{}} onConsultDraft={async(member,text,fingerprint)=>{
          actions.push({type:'consult',member,text,fingerprint});
        }}/>
    </div>
  </main>);
}
Object.assign(window,{el,btn,change,field,has,all,show});
show();
