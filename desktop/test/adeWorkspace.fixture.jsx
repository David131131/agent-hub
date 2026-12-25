// Local fake host with durable state across React remounts, no real account or network.
import { createRoot } from 'react-dom/client';
import { ConsultationWorkspace } from '../src/components/consultations';
import { AgentSprite } from '../src/components/pixel/AgentSprite';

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
const first = {id:'run-1',taskId:'filter-1',phase:'pending',message:'候选版本已保存，等待你审阅。',
  prompt:'给项目列表加一个「只看活跃项目」开关，刷新页面后保留我的选择。',started:1751100000000,from:'a2345678d654654',head:'a94d2536bc759fc',
  answer:'已在项目列表顶部添加筛选开关。开启后只显示正在执行或等待协助的项目，刷新页面时会沿用上次选择。',
  activity:['读取项目列表','修改侧边栏','运行筛选回归测试'],files:['src/ProjectList.tsx','test/projectFilter.test.ts'],
  checks:[{name:'项目筛选回归',state:'passed',durationMs:32,detail:'4 项断言全部通过'}],verification:'passed',calls:1,tokens:842,canReview:true};
const work={projectKey:'project-a',revision:1,members:[codex,claude],remaining:8,sessions:[
  {id:'filter',member:{...codex,liveInput:undefined},title:'只看活跃项目',draft:'',updated:4,candidateId:first.id,rounds:[first]},
  {id:'search',member:claude,title:'搜索快捷键',draft:'',updated:1,rounds:[]},
]};
const consult={projectKey:'project-a',revision:1,members:[gemini],topics:[
  {id:'design',member:gemini,title:'空白页引导',draft:'',phase:'idle',updated:3,calls:1,messages:[
    {id:'a1',role:'assistant',text:'建议只保留一个主按钮，其他操作放在次要位置。',at:1751100000100}]},
]};
const wsListeners=new Set(), topicListeners=new Set();
const last=()=>work.sessions[0].rounds.at(-1);
function patch(fn){fn(last(),work);work.revision++;wsListeners.forEach(fn=>fn('A'));}
function reply(){
  consult.topics[0].messages.push({id:'a2',role:'assistant',at:Date.now(),text:'可以增加简短提示。'});
  consult.revision++;
  topicListeners.forEach(fn=>fn('A'));
}
let dir='A', epoch=0, focus, workFocus, serial=0;
const client = {
  onWorkSessions(fn){wsListeners.add(fn);return ()=>wsListeners.delete(fn);},
  onConsultations(fn){topicListeners.add(fn);return ()=>topicListeners.delete(fn);},
  async consultations(path,command) {
    if(path!=='A')return {...consult,projectKey:'project-b',topics:[]};
    if(command.type==='draft'){consult.topics[0].draft=command.text;consult.revision++;}
    return structuredClone(consult);
  },
  async filePatch(id,name){
    actions.push({type:'patch',id,name});
    return {text:'- showAll()\\n+ showActive()',truncated:false};
  },
  async workSessions(path,c) {
    if(path!=='A')return {...work,projectKey:'project-b',sessions:[]};
    if(c.type==='list') {
      flags.reads=(flags.reads||0)+1;
      const snapshot=structuredClone(work);
      if(flags.delay==='list'){ delete flags.delay;await new Promise(resolve=>delayed.push(resolve)); }
      return snapshot;
    }
    if(c.projectKey!==work.projectKey)throw Error('旧项目');
    actions.push(c);
    const session=work.sessions.find(s=>s.id===c.id);
    if(c.type==='draft'){
      if(flags.full)throw Error('存储已满');
      session.draft=c.text;
    }
    if(c.type==='run'){
      session.draft='';
      session.rounds.push({id:'work-'+(++serial),taskId:'filter',prompt:c.text,started:Date.now(),phase:'running',
        message:'正在补充筛选测试',activity:['读取筛选条件','检查测试数据'],files:[],checks:[],liveInput:c.liveInput});
    }
    if(c.type==='steer'){
      const r=session.rounds.at(-1);
      if(!r.canSteer || r.id!==c.requestId || session.draft!==c.text || session.member.fingerprint!==c.fingerprint)
        throw Error('错误派发');
      const status=flags.status||'received';
      (r.guidance??=[]).push({id:c.guidanceId,text:c.text,status,at:Date.now()});
      if(status==='received')session.draft='';
    }
    if(c.type==='stop')Object.assign(session.rounds.at(-1),{phase:'stopped',canSteer:false,message:'本轮已停止'});
    work.revision++;
    const result=structuredClone(work);
    if(flags.delay===c.type){ delete flags.delay;await new Promise(resolve=>delayed.push(resolve)); }
    return result;
  },
};
const dock=document.createElement('div');
dock.style.width='192px';
const mount=node=>{if(node)node.append(dock)};
function render(){
  const workspace={path:dir,conversationId:'lead-'+dir,conversationTitle:'产品规划',activity:'idle',liveTasks:[],messages:[]};
  const props={dir,client,workspace,statuses:[]};
  const options={...props,focus:workFocus,onReview:id=>actions.push({id,type:'review'}),
    onPreview:id=>actions.push({id,type:'preview'}),onAssistance:()=>{}};
  root.render(<div className="flex h-full text-ink">
    <aside style={{width:224}} className="shrink-0 bg-sidebar px-4 py-5 border-r border-line">
      <h1 className="font-semibold">Agent Hub</h1>
      <div className="text-xs text-ink-muted mt-6 mb-2">当前项目</div>
      <div className="bg-hover rounded-lg px-3 py-2 text-sm font-medium">{dir==='A'?'项目管理工具':'工作日志'}</div>
      <div ref={mount}/>
    </aside>
    <main className="min-w-0 min-h-0 flex-1 flex flex-col">
      <div style={{height:58}} className="flex items-center px-4 gap-3 border-b border-line shrink-0 text-xs">
        <AgentSprite agent="codex" size={34}/><strong>Codex</strong><span className="text-ink-secondary">项目成员</span>
      </div>
      <div className="flex-1 min-h-0">
        <ConsultationWorkspace key={epoch} {...props} sessionDock={dock} focus={focus} work={options} onBringBack={()=>{}} onBoard={()=>{}}>
          <div className="p-4">Lead 主会话<input id="lead"/></div>
        </ConsultationWorkspace>
      </div>
    </main>
  </div>);
}
Object.assign(window,{all,el,btn,field,change,has,actions,flags,delayed,work,patch,last,reply,consult,
  restart:()=>{epoch++;focus=workFocus=undefined;render();},
  move:path=>{dir=path;focus=workFocus=undefined;render();},
  both:()=>{epoch++;workFocus={id:'filter',nonce:++serial};focus={id:'',nonce:++serial};render();},
  theme:name=>document.documentElement.dataset.theme=name,
});
render();
