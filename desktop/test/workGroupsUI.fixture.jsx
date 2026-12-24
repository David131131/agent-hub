// Offline fixture. The same in-memory host supports two separate Codex sessions.
import {createRoot} from 'react-dom/client';
import {ConsultationWorkspace} from '../src/components/consultations';
import {AgentSprite} from '../src/components/pixel/AgentSprite';

const root=createRoot(document.getElementById('root'));
const events=[], delayed=[], flags={};
const all=type=>events.filter(e=>e.type===type);
const el=selector=>document.querySelector(selector);
const btn=text=>[...(el('dialog[open]')||document).querySelectorAll('button')].find(b=>
  b.getClientRects().length && [b.ariaLabel,b.title,b.textContent.trim()].includes(text));
const field=label=>el('[aria-label="'+label+'"]');
const has=text=>document.body.innerText.includes(text);
function change(label,value){
  const node=field(label);
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node),'value').set.call(node,value);
  node.dispatchEvent(new Event('input',{bubbles:true}));
}
const codex={id:'codex',images:true,label:'Codex',engine:'native',resume:'native',fingerprint:'codex-original'};
const hub={id:'ollama@local',label:'本机助手',engine:'hub',resume:'history',fingerprint:'hub-1',note:'仅使用已授权的隔离工具'};
const gemini={...codex,id:'gemini',label:'Gemini',fingerprint:'gemini-1',resume:'history',blocked:'当前成员仅可只读咨询'};
const first={id:'run-1',taskId:'filter-1',prompt:'给项目列表加一个「只看活跃项目」开关。',phase:'pending',message:'候选已保留，等待审阅。',
  started:1751100000000,from:'a2345678d654654',head:'a94d2536bc759fc',continuity:'new',
  answer:'已添加筛选开关。切换后，列表只展示有任务正在执行的项目。',
  activity:['读取项目列表','修改侧边栏','执行筛选回归'],files:['src/ProjectList.tsx','test/projectFilter.test.ts'],
  checks:[{name:'项目筛选回归',state:'passed',durationMs:32,detail:'4 项断言全部通过'}],verification:'passed',calls:1,tokens:842,canReview:true};
const make=(id,member,title)=>({id,member,title,rounds:[],updated:1,draft:''});

const tests=make('tests',codex,'项目筛选回归');
const owner={...make('filter',codex,'只看活跃项目'),rounds:[first],candidateId:first.id};
const state={
  A:{projectKey:'key-A',revision:1,members:[codex,hub,gemini],remaining:4,
     sessions:[owner,tests,{...make('other',hub,'另一份候选'),candidateId:'foreign',rounds:[{...first,id:'foreign',head:'badc0de'}]}]},
  B:{projectKey:'key-B',revision:1,members:[hub],sessions:[make('b',hub,'另一个项目的会话')]},
};
let dir='A', seq=0, epoch=1, focus, workFocus;
const listeners=new Set();
const notify=(path=dir)=>listeners.forEach(fn=>fn(path));
function patch(update,path=dir){update(state[path]);state[path].revision++;notify(path);}
const last=(id='filter')=>state.A.sessions.find(s=>s.id===id).rounds.at(-1);
const client={
  onWorkSessions(fn){listeners.add(fn);return ()=>listeners.delete(fn);},
  async workSessions(path,c){
    events.push({...c,path});
    const s=state[path], row=s.sessions.find(t=>t.id===c.id);
    if(c.type==='list' && flags.offline)throw Error('连接已断开');
    if(c.type!=='list' && c.projectKey!==s.projectKey)throw Error('项目不匹配');
    if(c.type==='draft'){
      if(flags.full)throw Error('草稿未能保存');
      row.draft=c.text;
    }
    if(c.type==='run'){
      if(c.fingerprint!==row.member.fingerprint || c.lastId!==row.rounds.at(-1)?.id || c.candidateId!==row.candidateId)throw Error('版本不匹配');
      row.draft='';
      row.rounds.push({id:'round-'+(++seq),taskId:'task-'+row.id,prompt:c.text,phase:'running',message:'正在进行修改',
        from:first.head,continuity:'verified',started:Date.now(),activity:['读取项目状态'],
        files:[],checks:[],calls:1});
    }
    if(c.type==='stop' && c.requestId===s.groups?.[0].combination?.id){
      if(c.id!==s.groups[0].ids[0])throw Error('组合绑定错误');
      s.groups[0].combination.phase='stopped';
    }else if(c.type==='stop'){
      if(c.requestId!==row.rounds.at(-1)?.id)throw Error('停止目标错误');
      Object.assign(row.rounds.at(-1),{phase:'stopped',message:'本轮已停止。'});
    }
    const g=s.groups?.[0];
    if(c.type==='create'){
      const m=s.members.find(m=>m.id===c.member && m.fingerprint===c.fingerprint);
      if(!m || m.blocked)throw Error('成员不可用');
      s.sessions.unshift(make('new-'+(++seq),m,'新建工作会话'));
    }
    if(c.type==='invite'){
      if(g || c.id===c.peerId)throw Error('已组队');
      s.groups=[{id:'pair-'+(++seq),ids:[c.id,c.peerId],starting:c.versions,tasks:c.tasks,afterFirst:c.afterFirst}];
    }
    if(g && c.groupId && c.type!=='run'){
      if(g.id!==c.groupId || JSON.stringify(c.versions)!==JSON.stringify(g.ids.map(id=>s.sessions.find(r=>r.id===id)?.candidateId||null)))throw Error('版本不符');
      const peer=s.sessions.find(r=>r.id===g.ids.find(id=>id!==c.id));
      if(c.type==='reference')peer.draft+=(peer.draft?'\n\n':'')+c.text;
      if(c.type==='offer')g.transfer={from:c.id,text:c.text,accepted:false,candidateId:row.candidateId};
      if(c.type==='answer'){
        if(c.id===g.transfer.from || c.candidateId!==g.transfer.candidateId)throw Error('接收目标不符');
        if(c.accept){g.transfer.accepted=true;row.draft+=g.transfer.text;peer.blocked='已转交';}
        else delete g.transfer;
      }
      if(c.type==='disband')delete s.groups;
      if(c.type==='combine')g.combination={id:'mix'+(++seq),phase:'checking',inputs:c.versions,
        heads:g.ids.map(id=>s.sessions.find(r=>r.id===id).rounds.at(-1).head),files:[],message:'正在组合两位成员的改动',checks:[],overlaps:[]};
    }
    if(c.type!=='list')s.revision++;
    const result=structuredClone(s);
    if(flags.delay===c.type){
      delete flags.delay;
      await new Promise(resolve=>delayed.push(resolve));
    }
    return result;
  },
  onConsultations(){return ()=>{};},
  async consultations(){return {projectKey:'chat-'+dir,revision:1,members:[{id:'gemini',name:'Gemini',engine:'native',model:'Gemini Pro',fingerprint:'review-only'}],topics:[]};},
  async filePatch(id,name){events.push({type:'patch',id,name});return {text:'未选中的第一行\n+ keepSelected = true\n不应自动同步的备注',truncated:false};},
};
function pair(){return state.A.groups[0];}
function finish(){
  patch(()=>{
    Object.assign(owner,{candidateId:'ui-v2',rounds:[{...first,id:'ui-v2',head:'61f031007bbd303',taskId:'logic',files:['ui.tsx']}]});
    Object.assign(tests,{candidateId:'test-v1',rounds:[{...first,id:'test-v1',head:'a5235fab2defd40',taskId:'regression',files:['regression.ts']}]});
  });
}
function complete(phase='pending'){
  patch(()=>Object.assign(pair().combination,{
    phase,head:'792cabc99dcb',canReview:phase==='pending',verification:phase==='pending'?'passed':'failed',
    message:phase==='pending'?'组合完成，个人候选均已保留。':'两位成员修改了同一位置，请核对冲突。',
    checks:[{name:'筛选行为回归',state:phase==='pending'?'passed':'failed',detail:'选中项目不应消失'}],
    overlaps:phase==='pending'?[]:['ui.tsx'],files:['ui.tsx','regression.ts']
  }));
}
let evidence;
async function attach(id='filter',opts={}){
  const canvas=document.createElement('canvas');
  canvas.width=128;canvas.height=72;
  const ctx=canvas.getContext('2d');
  ctx.fillStyle='#657499';ctx.fillRect(0,0,128,72);
  ctx.fillStyle='white';ctx.fillText('UI test',16,40);
  const png=await new Promise(resolve=>canvas.toBlob(resolve));
  const file=new File([png],opts.name || 'report.png',{type:'image/png'});
  if(opts.delayed){
    const read=file.arrayBuffer.bind(file);
    file.arrayBuffer=async()=>{await new Promise(resolve=>delayed.push(resolve));return read();};
  }
  const {head,id:runId}=pair().combination;
  evidence={id,projectKey:state.A.projectKey,file,head,runId,...opts};
  render();
}
function render(){
  const workspace={path:dir,conversationId:'lead-'+dir,activity:'idle',liveTasks:[],messages:[]};
  const work={dir,client,evidence,onClearEvidence:file=>{
    if(file===evidence?.file){events.push({type:'clear',name:file.name});evidence=undefined;render();}
  },workspace,statuses:[],focus:workFocus,
    onReview:id=>events.push({type:'review',id}),onAssistance:id=>events.push({type:'assist',id}),
    onPreview:id=>events.push({type:'preview',id}),
    onLeadDraft:text=>events.push({type:'lead',text}),
    onConsultDraft:async(member,text,fingerprint)=>events.push({type:'consult',member,text,fingerprint})};
  root.render(<div className="flex h-full text-ink">
    <aside className="shrink-0 bg-sidebar px-4 py-5 border-r border-line" style={{width:222}}>
      <h1 className="font-semibold">Agent Hub</h1>
      <div className="text-xs text-ink-muted mt-6 mb-2">当前项目</div>
      <div className="bg-active rounded-lg px-3 py-2 text-sm">{dir==='A'?'Agent Hub':'工作日志'}</div>
      <div className="mt-4 text-xs text-ink-secondary">改进项目列表</div>
    </aside>
    <main className="min-w-0 min-h-0 flex-1 flex flex-col">
      <div style={{height:62}} className="flex items-center px-4 gap-3 border-b border-line shrink-0 text-xs">
        <AgentSprite agent="codex" size={34}/><strong>Codex</strong>
        <span className="text-ink-secondary">项目成员</span>
      </div>
      <div className="flex-1 min-h-0">
        <ConsultationWorkspace key={epoch} {...{dir,client,workspace,focus,work}} statuses={[]} onBringBack={()=>{}} onBoard={()=>{}}>
          <div>Lead 原对话<input id="lead"/></div>
        </ConsultationWorkspace>
      </div>
    </main>
  </div>);
}
Object.assign(window,{attach,pair,finish,complete,all,el,btn,field,has,change,state,flags,delayed,patch,last,notify,render,
  theme:name=>document.documentElement.dataset.theme=name,
  locate:id=>{focus=undefined;workFocus={id,nonce:++seq};render();},
  both:()=>{workFocus={id:'filter',nonce:++seq};focus={id:'',nonce:++seq};render();},
  restart:()=>{epoch++;focus=workFocus=undefined;render();},
  move:path=>{dir=path;focus=workFocus=undefined;render();},
});
render();
