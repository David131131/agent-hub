// Local fake host with durable state across React remounts, no real account or network.
import { createRoot } from 'react-dom/client';
import { CoordinationCard } from '../src/components/coordination';
import { useState } from 'react';
import { ChatView } from '../src/components/ChatView';
import { WorkSessionWorkspace } from '../src/components/workSessions/WorkSessionWorkspace';
import { useWorkState } from '../src/components/workSessions/useWorkState';
import { UsageButton, UsageProvider } from '../src/components/UsageControls';

const root = createRoot(document.getElementById('root'));
const actions = [], delayed = [], flags = {};
const all = type => actions.filter(e=>e.type===type);
const el = selector=>document.querySelector(selector);
const btn = text=>[...(el('dialog[open]')||document).querySelectorAll('button')].find(b=>
  b.getClientRects().length && [b.ariaLabel,b.title,b.textContent.trim()].includes(text));
const field = label=>el('[aria-label="'+label+'"]');
const has = text=>document.body.innerText.includes(text);
function change(label,value){
  const node=field(label)||document.getElementById(label);
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node),'value').set.call(node,value);
  node.dispatchEvent(new Event(node.nodeName==='SELECT'?'change':'input',{bubbles:true}));
}
const codex = {id:'codex',label:'Codex',engine:'native',resume:'native',fingerprint:'codex-a',liveInput:true};
const claude = {...codex,id:'claude',label:'Claude',fingerprint:'claude-a',liveInput:false};
const gemini = {id:'gemini',name:'Gemini',engine:'native',continuation:'native',fingerprint:'gemini-a',images:true};
const now=Date.now();
const mid='search';
const dir='/demo';
const config={lead:'codex',reviewer:'gemini',review:true,enabledAgents:['codex','gemini'],smartRouting:{enabled:false},
  adaptivePlanning:{enabled:false},workMode:'balanced',agents:{codex:{},gemini:{}},verification:{maxRepairRounds:0}};
const files=['src/ProjectList.tsx','src/filter.ts','test/filter.test.ts','test/list.test.tsx'];
const checks=[{name:'类型检查',state:'passed',durationMs:2200},{name:'筛选回归测试',state:'passed'},
  {name:'桌面端构建',state:'skipped',detail:'未获得本轮权限'}];
const head='9a002f48db45ee1c4ac9';
const longReport=['## 做了什么','项目列表已支持按名称和路径搜索，清空搜索会恢复全部项目。',
  '## 分工与改动', ...Array.from({length:12},(_,i)=>'- 第 '+(i+1)+' 项实现记录，涉及项目列表、搜索栏、清除按钮和筛选用例。'),
  '## 还没做什么 / 存在的问题','- 桌面端构建尚未执行。','## 建议下一步','- 在项目页试一下搜索和清除。'].join('\n');
const delivery={outcome:'pending',comparison:{mode:'worktree',base:'19814a',head},published:false,
  verification:{status:'unverified',checks,files,baseline:[],repairs:[],added:48,removed:6}};
const msgs=[{id:'a',role:'system',content:'验收报告',runId:mid,delivery},
  {id:'b',role:'review',content:longReport,reviewer:'gemini',runId:mid}];
const round={id:mid,taskId:'work',prompt:'给项目页加一个搜索框，支持按名称和路径查找。',started:now-23500,
  ended:now,phase:'pending',head,from:'19814a',canReview:true,message:'已保留候选，请审阅或继续修改。',
  answer:longReport,files,checks,activity:[],verification:'unverified',tokens:220822,calls:1,continuity:'verified'};
const session={id:'original',member:codex,title:'项目搜索',draft:'原会话的补充',updated:now,candidateId:mid,rounds:[round]};
const work={projectKey:'demo',revision:1,members:[codex],sessions:[session],remaining:8};
const report={settings:{mode:'balanced',dailyLimit:12,tokenAlert:300000},today:4,projects:[],records:[
  {agent:'codex',kind:'task',result:'ok',start:now,runId:mid,taskId:'search-ui',grantId:'demo-search',tokens:220822,
    continuation:'native',tokenUsage:{scope:'delta',input:210000,cacheRead:178000,output:10822,reasoning:3500,cacheInInput:true,reasoningInOutput:true},
    contextChars:{prompt:759,instructions:123,summary:0}},
  {agent:'gemini',kind:'task',result:'ok',start:now-2000,runId:mid,taskId:'search-unit',grantId:'demo-search',tokens:85366,
    continuation:'fresh',tokenUsage:{scope:'turn',input:81903,output:3463}},
  {agent:'codex',kind:'lead',result:'ok',start:now-4000,tokens:20269},
  {agent:'gemini',kind:'review',result:'cancelled',start:now-6000},
]};
const plan={goal:'在项目页搜索',summary:'支持按名称和路径搜索。',tasks:[{id:'search-ui',title:'项目列表搜索',type:'frontend',
  instructions:'保留搜索前的列表顺序。',dependsOn:[],acceptance:'清空搜索后显示全部项目。'}]};
let notify;
const client={
  async getUsage(){return structuredClone(report);},
  async saveUsage(path,next){actions.push({type:'save',path,...next});report.settings=next;},
  onWorkSessions(fn){notify=fn;return ()=>{notify=undefined;};},
  async workSessions(path,cmd){
    actions.push({...cmd,path});
    if(cmd.type==='fork'){
      if(flags.reject)throw Error('候选来源已失效');
      work.sessions.unshift({id:'fork',title:'接续 · 项目搜索',member:codex,updated:Date.now(),rounds:[],
        draft:'保留现有筛选功能，核对新需求。',forkedFrom:{sessionId:cmd.id,head:cmd.head,candidateId:cmd.candidateId}});
      work.revision++;
    }
    return structuredClone(work);
  },
  async coordinate(path,cid,messageId,cmd) {
    actions.push(cmd);
    if(cmd.type==='prepare')return {projectKey:'demo',ref:'main',base:'19814a',revision:'rev',members:[codex],
      sessions:[],reasons:{'search-ui':'按指定成员执行'},remaining:8,permission:'请求批准',
      suggested:{tasks:[{taskId:'search-ui',title:'项目列表搜索',member:'codex'}],afterFirst:false,combine:false,
        minutes:30,callLimit:4,tokenAlert:report.settings.tokenAlert}};
    return {grant:{...cmd.choice,id:'g',conversationId:cid,messageId,projectKey:'demo',goal:plan.goal,
      tasks:[{...cmd.choice.tasks[0],label:'Codex',prompt:'实现搜索'}],expiresAt:now+600000},
      tasks:[{taskId:'search-ui',sessionId:'original',phase:'pending',round}],reportedTokens:220822,
      unreportedCalls:1,calls:2,phase:'completed',ended:now,message:'候选已生成，请审阅。'};
  },
};
function refresh(){work.revision++;notify?.(dir);}
function Desk(){
  const [selected,select]=useState('original');
  const channel=useWorkState(dir,client);
  return <WorkSessionWorkspace visible selected={selected} select={select} dir={dir} channel={channel}
    onReview={id=>actions.push({type:'review',id})}/>;
}
const nothing=()=>{};
function render(page='chat'){
  root.render(<div className="flex h-screen bg-canvas text-ink text-[13px]">
    <UsageProvider client={client} dir={dir} busy={false} name="项目管理工具" revision={1} config={config}>
      <aside className="shrink-0 border-r border-line p-4 space-y-4 bg-sidebar" style={{width:178}}>
        <strong>Agent Hub</strong>
        <p className="text-ink-secondary">项目管理工具</p>
        <p className="bg-hover rounded-lg p-2">{page==='work'?'工作会话':'主对话'}</p>
        <UsageButton/>
      </aside>
      <main className="flex-1 min-w-0 min-h-0 flex flex-col">
        {page==='work' ? <Desk/> : page==='plan' ? <div className="px-5 overflow-auto">
          <CoordinationCard client={client} dir={dir} conversationId="lead" messageId="search-plan" plan={plan} reviewers={[]} onBack={nothing}/>
        </div> : <ChatView messages={msgs} dir={dir} config={config} statuses={[]} catalogs={[]} liveTasks={[]}
          leadReady input={flags.direct?'整理项目列表':''} draft={{mode:'chat',files:[],agent:'codex'}} conversation={{title:'项目列表搜索',id:'lead'}}
          onOpenBoard={nothing} onSend={async text=>{actions.push({type:'normal',text})}}
          onDirect={flags.direct ? async text=>{actions.push({type:'direct',text})} : undefined} setInput={nothing} setMedia={nothing}/>}
      </main>
    </UsageProvider>
  </div>);
}
Object.assign(window,{btn,el,has,all,field,change,render,refresh,flags,session,round,report,delivery,longReport,msgs});
render();
