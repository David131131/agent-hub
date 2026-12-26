// Offline renderer fixture. Host events and navigation are emulated, with no tools or account access.
import { createRoot } from 'react-dom/client';
import { CoordinationCard } from '../src/components/coordination';
import { GoalInbox } from '../src/components/goals';
import { setLanguage } from '../src/i18n/index';
import { english } from '../src/i18n/strings';
import { goals98 } from '../src/i18n/goals98';
Object.assign(english,goals98);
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
const gemini={...codex,id:'gemini',label:'Gemini',fingerprint:'recipient'};
const listeners=new Set(),inboxListeners=new Set();
const item={id:'other',dir:'/projects/Notes',projectKey:'second',conversationId:'chat-2',messageId:'plan-2',
  at:Date.now(),kind:'approval',title:'笔记导出',message:'需要批准本地检查。',sessionId:'export',runId:'new'};
const inbox={muted:false,items:[item,{...item,id:'goal',dir:'/projects/Library',title:'完善项目筛选',kind:'decision',
  message:'是否开始下一阶段？',conversationId:'conversation',messageId:'message'}]};
let data;
function sample(mode,lang,dir){
  const t=(zh,en)=>lang==='en'?en:zh;
  const members=[codex,claude,gemini,{...claude,id:'kimi',label:'Kimi',blocked:'offline'}];
  const tasks=[
    ['data',t('统一筛选条件','Unify filters'),t('归档项目不再显示。','Archived projects stay hidden.')],
    ['list',t('更新列表和空状态','Update the list and empty state'),t('切换项目后仍保留筛选条件。','Filters survive project changes.')],
    ['export',t('核对导出内容','Verify export'),t('导出内容与列表一致。','Exports match the list.')],
  ].slice(0,mode==='plain'||mode==='preferred'?2:3).map(([id,title,acceptance],i)=>({
    id,title,acceptance,instructions:title,type:'frontend',dependsOn:i?[i===1?'data':'list']:[],
  }));
  const plan={goal:t('让项目列表与导出结果保持一致','Keep the list and export in sync'),summary:'',tasks};
  const suggested={tasks:tasks.map((task,i)=>({taskId:task.id,title:task.title,member:members[i].id})),
    afterFirst:true,combine:tasks.length===2,minutes:45,callLimit:8,tokenAlert:200000};
  const setup={projectKey:dir,revision:'preflight',members,
    sessions:[{id:'existing',member:'codex',title:'Data'},{id:'two',member:'claude',title:'List'}],
    base:'baseline',ref:'main',permission:'请求批准',remaining:14,suggested,
    reasons:Object.fromEntries(tasks.map(task=>[task.id,t('按计划指定的负责人','Assigned in the plan')]))};
  const grant={...suggested,id:'goal',projectKey:dir,conversationId:'conversation',messageId:'message',goal:plan.goal,
    revision:'preflight',ref:'main',base:'baseline',expiresAt:Date.now()+30*60000,combine:false,
    autonomy:{mode:'smart',repairs:1,handoffs:1,backups:['gemini'],adjustments:1},backupMembers:[gemini],
    tasks:suggested.tasks.map((s,i)=>({...s,label:members[i].label,fingerprint:members[i].fingerprint,
      reason:setup.reasons[s.taskId],prompt:'scope'}))};
  const reason=t('第一阶段已完成。核对列表交互后再继续。','The first stage is ready. Review list behavior before continuing.');
  const record={grant,phase:mode==='interrupted'?'interrupted':'running',calls:2,reportedTokens:3498,
    message:reason,started:Date.now()-60000,tasks:tasks.map((task,i)=>({taskId:task.id,sessionId:i<2?'work-'+i:undefined,
      phase:i===0?'pending':i===1&&mode==='running'?'running':'queued',message:''})),
    progress:{revision:6,state:mode,current:1,done:['data'],reason,repairs:0,adjustments:0,handoffs:0,
      decision:mode==='waiting'?'stage':undefined,canResume:mode==='waiting'||mode==='paused',canRecover:mode==='interrupted',
      events:[{kind:'stage',message:t('筛选条件已更新','Filters updated'),taskId:'data',sessionId:'work-0',at:Date.now(),head:'95873e'}]}};
  return {plan,setup,record,dir};
}
const client={
  onWorkSessions(fn){listeners.add(fn);return ()=>listeners.delete(fn);},
  onGoalInbox(fn){inboxListeners.add(fn);return ()=>inboxListeners.delete(fn);},
  async goalInbox(action){
    actions.push({...action});
    if(action.type==='mute')inbox.muted=action.muted;
    if(action.type==='dismiss') inbox.items=inbox.items.filter(n=>n.id!==action.id);
    const result=structuredClone(inbox);
    if(action.type!=='list') inboxListeners.forEach(fn=>fn(result));
    if(flags.delay==='list'){delete flags.delay;await new Promise(resolve=>delayed.push(resolve));}
    return result;
  },
  async coordinate(dir,cid,mid,command){
    actions.push(structuredClone(command));
    if(dir!==data.dir||cid!=='conversation'||mid!=='message')throw Error('Wrong scope');
    const r=data.record;
    if(command.type==='goal'){
      const p=r.progress;
      if(command.revision!==p.revision||command.id!==r.grant.id)throw Error('Wrong revision');
      p.revision++;
      p.decision=undefined;
      p.state={pause:'paused',resume:'running',takeover:'stopped',stop:'stopped',recover:'running'}[command.action];
      p.canResume=p.state==='paused';
      p.canRecover=false;
      r.phase=p.state==='stopped'?'stopped':'running';
    }else if(!['prepare','status','start','draft'].includes(command.type)) throw Error('Unexpected dispatch');
    if(command.type==='start'||command.type==='draft'){
      r.phase=command.type==='draft'?'draft':'running';
      r.progress.state='running';
    }
    const result=structuredClone(command.type==='prepare'?data.setup:r);
    if(flags.delay===command.type){delete flags.delay;await new Promise(resolve=>delayed.push(resolve));}
    return result;
  },
};
function show(mode='plain',lang='zh-CN',dir='/projects/Library'){
  setLanguage(lang);
  window.data=data=sample(mode,lang,dir);
  const planMode=['plain','preferred','multi'].includes(mode);
  root.render(<div className="flex h-screen bg-canvas text-ink">
    <aside className="p-3 w-48 shrink-0 border-r border-line"><p className="p-2 text-sm font-medium">Agent Hub</p>
      <GoalInbox client={client} onOpen={notice=>actions.push({type:'locate',notice})}/></aside>
    <main className="flex-1 min-w-0 h-screen overflow-y-auto px-5 pb-5" key={mode}>
      <CoordinationCard client={client} dir={dir} plan={data.plan} conversationId="conversation" messageId="message"
        preferAutonomy={mode==='preferred'} reviewers={[]} coordinationId={planMode?undefined:'goal'}
        onOpenWork={id=>actions.push({type:'open',id})} onReview={()=>{}} onAssistance={()=>{}}
        onPreview={()=>{}} onBack={()=>{}} onConsultDraft={async()=>{}}/>
    </main>
  </div>);
}
Object.assign(window,{all,el,btn,field,has,change,show,flags,delayed,inbox,
  emit:()=>listeners.forEach(fn=>fn(data.dir)), push:()=>inboxListeners.forEach(fn=>fn(structuredClone(inbox)))});
show();
