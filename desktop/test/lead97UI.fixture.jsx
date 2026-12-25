// Local fake host with durable state across React remounts, no real account or network.
import { createRoot } from 'react-dom/client';
import { CoordinationCard } from '../src/components/coordination';
import { setLanguage } from '../src/i18n/index';
import { english } from '../src/i18n/strings';
import { lead97 } from '../src/i18n/lead97';
Object.assign(english,lead97);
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
const live=new Set(), clocks=new Map();
const interval=window.setInterval.bind(window),clear=window.clearInterval.bind(window);
window.setInterval=(fn,ms,...args)=>{
  if(ms!==30000) return interval(fn,ms,...args);
  const id=-clocks.size-1;
  clocks.set(id,fn);
  return id;
};
window.clearInterval=id=>{if(!clocks.delete(id))clear(id);};
function visibility(hidden){
  Object.defineProperty(document,'hidden',{value:hidden,configurable:true});
  document.dispatchEvent(new Event('visibilitychange'));
}
visibility(false);

let data;
function example(mode,lang,dir){
  const t=(zh,en)=>lang==='en'?en:zh;
  const one=mode==='single',parallel=mode==='parallel',planMode=one||parallel||mode==='sequence';
  const tasks=[
    {id:'data',title:t('统一筛选条件','Unify filters'),type:'backend',dependsOn:[],
      instructions:t('查询和导出共用筛选逻辑。','Share filter logic across queries and export.'),
      acceptance:t('归档项目不出现在结果里。','Archived projects stay hidden.')},
    {id:'view',title:t('更新列表和空状态','Update the list and empty state'),type:'frontend',dependsOn:parallel?[]:['data'],
      instructions:t('用筛选后的结果刷新列表。','Refresh the list using filtered results.'),
      acceptance:t('切换项目后仍保留原有筛选条件。','Filters survive project changes.')},
  ].slice(0,one?1:2);
  const plan={goal:t('项目列表与导出结果保持一致','Keep the project list and export in sync'),
    summary:t('统一两个入口的筛选规则，保留当前选择。','Preserve the active filter across both views.'),tasks};
  const members=[codex,claude];
  const suggested={tasks:tasks.map((task,i)=>({taskId:task.id,title:task.title,member:members[i].id})),
    afterFirst:!parallel&&!one,combine:!one,callLimit:4,minutes:30};
  const criteria=tasks.map(task=>({taskId:task.id,acceptance:task.acceptance,state:'planned',total:0,passed:0}));
  const setup={projectKey:dir,revision:'preflight',members,sessions:[],base:'ab321eb43457',ref:'main',
    permission:'请求批准',remaining:12,suggested,
    forcedSequence:!one&&!parallel?t('列表依赖第一项提供的筛选逻辑。','The list needs the filter logic from the first task.'):undefined,
    reasons:{data:t('熟悉查询逻辑和筛选测试。','Familiar with the query and its tests.'),
      view:t('负责列表交互与状态恢复。','Owns list interactions and state restoration.')},
    advice:{strategy:one?'single':parallel?'parallel':'sequence',criteria,
      signals:!one&&!parallel?[{kind:'overlap',files:['src/filters.ts']}]:[]}};
  const grant={...suggested,id:'assignment',goal:plan.goal,revision:setup.revision,projectKey:dir,
    messageId:'message',conversationId:'conversation',ref:setup.ref,base:setup.base,expiresAt:Date.now()+600000,
    tasks:suggested.tasks.map((s,i)=>({...s,label:members[i].label,prompt:'private work instruction',
      reason:setup.reasons[s.taskId],fingerprint:members[i].fingerprint}))};
  const ended=mode!=='running';
  const record={grant,phase:ended?'failed':'running',started:Date.now()-40000,ended:ended?Date.now():undefined,
    message:ended?t('列表恢复检查未通过。','The filter restoration check failed.'):t('已完成筛选逻辑。','Filter logic is ready.'),
    calls:2,reportedTokens:3684,tasks:tasks.map((task,i)=>{
      const head=i?'bc12fd655f00':'951a222dd001';
      const phase=!i?'pending':ended?'failed':'waiting';
      return {taskId:task.id,phase,sessionId:'work-'+i,evidence:'current',
        message:i?(ended?t('重开项目后筛选条件丢失。','The saved filter was lost on reopen.'):t('请选择筛选条件的保存范围。','Choose where to save filters.')):t('筛选测试已完成。','Filter tests finished.'),
        round:{taskId:task.id,id:'run-'+i,phase,head:phase==='waiting'?undefined:head,canReview:phase==='pending',
          message:'',started:1,activity:[],files:['src/filters.ts'],prompt:'private',verification:i?(ended?'failed':undefined):'passed',
          checks:phase==='waiting'?[]:[{name:'filter',state:i?'failed':'passed',detail:'check details'}]}};
    })};
  record.advice={strategy:'sequence',signals:[{kind:ended?'failed':'waiting',taskId:'view'},{kind:'unknownUsage'}],
    criteria:criteria.map((c,i)=>({...c,state:i?(ended?'failed':'waiting'):'checksPassed',head:record.tasks[i].round.head,
      total:i?(ended?1:0):1,passed:i?0:1})),
    offers:ended?[{taskId:'view',revision:'offer',members:[gemini,{...codex,blocked:'offline'}],
      text:t('修复列表筛选的恢复逻辑。\n保留当前项目，重新验证切换与重开。','Fix filter restoration.\nKeep the current project and verify both switching and reopening.')}]:[]};
  return {dir,plan,record,setup,planMode};
}

const client={
  onWorkSessions(fn){live.add(fn);return ()=>live.delete(fn);},
  async coordinate(dir,cid,mid,command){
    actions.push(structuredClone(command));
    if(dir!==data.dir||cid!=='conversation'||mid!=='message')throw Error('Wrong scope');
    if(command.type==='reassign'){
      data.record.tasks[1].reassigned={member:command.member,sessionId:flags.badReceipt?'work-0':'fresh-draft'};
      data.record.advice.offers=[];
    }else if(!['status','prepare'].includes(command.type))throw Error('Unexpected dispatch');
    const result=structuredClone(command.type==='prepare'?data.setup:data.record);
    if(flags.delay===command.type){
      delete flags.delay;
      await new Promise(resolve=>delayed.push(resolve));
    }
    return result;
  },
};
function show(mode='sequence',lang='zh-CN',dir='/demo') {
  setLanguage(lang);
  window.data=data=example(mode,lang,dir);
  const fire=(type,id)=>actions.push({type,id});
  root.render(<main className="h-screen overflow-y-auto bg-canvas text-ink p-5">
    <div className="mx-auto" style={{maxWidth:740}}>
      <header className="text-sm font-medium">Agent Hub　/　{lang==='en'?'Project filters':'项目筛选'}</header>
      <CoordinationCard key={mode} {...{client,dir,plan:data.plan,conversationId:'conversation',messageId:'message',
        reviewers:[],coordinationId:data.planMode?undefined:data.record.grant.id}}
        onOpenWork={id=>fire('open',id)} onReview={id=>fire('review',id)} onAssistance={id=>fire('help',id)}
        onPreview={id=>fire('preview',id)} onBack={()=>fire('back')} onConsultDraft={async()=>fire('consult')}/>
    </div>
  </main>);
}
Object.assign(window,{all,el,btn,field,has,change,show,flags,delayed,clocks,visibility,
  pulse:()=>clocks.forEach(fn=>fn()),emit:()=>live.forEach(fn=>fn(data.dir))});
show();
