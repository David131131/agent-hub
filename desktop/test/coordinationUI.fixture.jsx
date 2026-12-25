// Local fake host with durable state across React remounts, no real account or network.
import { createRoot } from 'react-dom/client';
import { CoordinationCard } from '../src/components/coordination';
import { InlineContext } from '../src/components/deliverables/InlineResults';

const root = createRoot(document.getElementById('root'));
const actions = [], delayed = [], flags = {};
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
const gemini = {id:'gemini',name:'Gemini',engine:'native',continuation:'native',fingerprint:'gemini-a',images:true};
const plan = {
  goal:'在项目列表里加入「只看活跃项目」开关',
  summary:'先统一活跃状态的判断，再接入侧栏。切换项目后保留筛选，当前项目始终可见。',
  tasks:[
    {id:'rules',type:'backend',title:'定义活跃状态，补齐筛选测试',dependsOn:[],
      instructions:'在项目状态中区分执行中和等待协助，保留当前项目。',
      acceptance:'执行中和等待协助都计入活跃项目。'},
    {id:'switch',type:'frontend',title:'加入筛选开关和空状态',dependsOn:['rules'],
      instructions:'将开关放在侧栏项目列表上方，记录上次所选状态。',
      acceptance:'切换项目或重新打开后保留选择，列表为空时能一键清除筛选。'},
  ],
};
const setup = {
  projectKey:'local',base:'bda241ec7817fed58a4ce457ee1be756a11da1bb',ref:'main',revision:'rev1',
  members:[codex,claude],remaining:8,permission:'每次询问',
  sessions:[
    {id:'sessionA',member:'codex',title:'项目状态',lastId:'round0'},
    {id:'empty',member:'codex',title:'项目列表'},
    {id:'active',member:'claude',title:'侧栏布局',candidateId:'old'},
  ],
  forcedSequence:'第二项需要第一项的成果。',
  reasons:{rules:'Codex 负责状态逻辑和回归测试。',switch:'Claude 接续第一项的候选版本，处理界面交互。'},
  suggested:{tasks:plan.tasks.map((t,i)=>({taskId:t.id,title:t.title,member:i?'claude':'codex',liveInput:!i})),
    combine:true,afterFirst:true,callLimit:4,minutes:30},
};

const listeners=new Set();
function emit(dir='/demo'){for (const fn of listeners) fn(dir);}
const state={dir:'/demo',conversationId:'lead',messageId:'plan',plan,reviewers:[gemini],record:null};
function progress(choice,phase='running'){
  const now=Date.now();
  const grant={...choice,id:'delegation',revision:setup.revision,projectKey:setup.projectKey,
    conversationId:state.conversationId,messageId:state.messageId,base:setup.base,ref:setup.ref,
    expiresAt:now+choice.minutes*60000,goal:plan.goal,
    tasks:choice.tasks.map(t=>{
      const m=setup.members.find(m=>m.id===t.member);
      return {...t,fingerprint:m.fingerprint,label:m.label,reason:setup.reasons[t.taskId],prompt:'私有任务说明'};
    })};
  const tasks=grant.tasks.map((t,i)=>{
    const sessionId=t.sessionId || 'new-'+t.taskId;
    if(phase==='draft')return {taskId:t.taskId,phase:'queued',sessionId,message:'已写入会话草稿'};
    const taskPhase=i?'waiting':'running';
    return {taskId:t.taskId,sessionId,phase:taskPhase,
      message:i?'需要你确认筛选开关的位置。':'正在补充等待协助的筛选用例。',
      round:{taskId:t.taskId,id:'round-'+t.taskId,phase:taskPhase,message:'',started:now,
        from:grant.base,answer:'咨询隐私',prompt:'会话隐私',calls:1,tokens:i?820:1640,
        files:[],checks:[],continuity:i?'new':'verified',activity:[i?'查看侧栏布局':'运行筛选测试']}};
  });
  return {grant,phase,tasks,started:now,calls:phase==='draft'?0:tasks.length,
    message:phase==='draft'?'请在各自会话中核对。':'两项分工已交给成员，等待你处理一项协助。'};
}
function finish(stale=false) {
  const r=state.record;
  Object.assign(r,{ended:Date.now(),phase:'failed',message:'筛选测试有一项未通过。请核对失败证据，决定是否补充修复要求。'});
  r.tasks.forEach((t,i)=>{
    t.phase='pending';
    t.message=i?'开关和空状态已更新。':'当前项目在重新打开后消失。';
    Object.assign(t.round,{phase:'pending',head:i?'a2b6ea13d9ca':'b006a12de4ef',canReview:true,
      verification:i?'passed':'failed',files:[i?'Sidebar.tsx':'filter.ts','filter.test.ts'],
      checks:[{name:'保留当前项目',state:i?'passed':'failed',durationMs:83,
        detail:i?'通过':'重新打开项目后应保留当前项，但筛选结果为空。'}],
      activity:['检查筛选结果']});
  });
  r.combination={id:'combined',head:'d41ccb82efe1',phase:'failed',stale,message:'组合后仍未通过筛选检查。',
    verification:'failed',canReview:true,inputs:r.tasks.map(t=>t.round.id),heads:r.tasks.map(t=>t.round.head),
    overlaps:['filter.test.ts'],files:['filter.ts','Sidebar.tsx'],checks:r.tasks[0].round.checks};
}
const client={
  onWorkSessions(fn){listeners.add(fn);return ()=>listeners.delete(fn);},
  async coordinate(dir,cid,mid,command){
    actions.push({dir,cid,mid,...structuredClone(command)});
    if(flags.reject===command.type){delete flags.reject;throw Error('授权已取消，请重新核对。');}
    let value;
    if(command.type==='prepare')value=setup;
    if(command.type==='start'||command.type==='draft'){
      state.record=progress(command.choice,command.type==='draft'?'draft':'running');
    }
    if(command.type==='stop'){
      if(!command.taskId) Object.assign(state.record,{phase:'stopped',ended:Date.now()});
      for(const t of state.record.tasks)if(!command.taskId||command.taskId===t.taskId)t.phase='stopped';
    }
    const result=structuredClone(value || state.record);
    if(flags.delay===command.type){
      delete flags.delay;
      await new Promise(resolve=>delayed.push(resolve));
    }
    return result;
  },
  async listArtifacts(query) {actions.push({type:'listArtifacts',...query});return {items:[]};},
  async getArtifact() {throw Error('不应读取文件');},
};
function render(next={}) {
  Object.assign(state,next);
  const {dir,conversationId,messageId,plan,coordinationId,reviewers,repairDrafts}=state;
  const fire=(type,id)=>actions.push({type,id});
  root.render(<div className="h-screen flex bg-canvas text-ink text-[13px]">
    <aside className="shrink-0 border-r border-line p-4 space-y-4" style={{width:204}}>
      <strong>Agent Hub</strong>
      <p className="text-ink-secondary">项目</p>
      <p className="bg-hover rounded-lg px-3 py-2 font-semibold">项目管理工具</p>
      <p className="text-ink-secondary px-3">主对话</p>
      <p className="text-ink-secondary px-3">工作会话</p>
    </aside>
    <main className="min-w-0 flex-1 overflow-auto px-6 py-4">
      <div className="mx-auto" style={{maxWidth:780}}>
        <p className="text-ink-secondary">主对话　/　活跃项目筛选</p>
        <InlineContext.Provider value={{dir,client,conversationId}}>
          <CoordinationCard {...{client,dir,conversationId,messageId,plan,coordinationId,reviewers,repairDrafts}}
            onBack={()=>fire('back')} onOpenWork={id=>fire('open',id)} onReview={id=>fire('review',id)}
            onPreview={id=>fire('preview',id)} onAssistance={id=>fire('assist',id)}
            onConsultDraft={async(id,text,fingerprint)=>actions.push({type:'consult',id,text,fingerprint})}/>
        </InlineContext.Provider>
      </div>
    </main>
  </div>);
}
Object.assign(window,{setup,plan,state,el,btn,field,change,has,all,delayed,flags,render,emit,finish,listeners,gemini,progress});
render();
