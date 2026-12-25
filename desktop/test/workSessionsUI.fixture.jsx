// Offline fixture. The same in-memory host survives renderer remounts.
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
const codex={id:'codex',label:'Codex',engine:'native',resume:'native',fingerprint:'codex-original'};
const hub={id:'ollama@local',label:'本机助手',engine:'hub',resume:'history',fingerprint:'hub-1',note:'仅使用已授权的隔离工具'};
const gemini={...codex,id:'gemini',label:'Gemini',fingerprint:'gemini-1',resume:'history',blocked:'当前成员仅可只读咨询'};
const first={id:'run-1',taskId:'filter-1',prompt:'给项目列表加一个「只看活跃项目」开关。',phase:'pending',message:'候选已保留，等待审阅。',
  started:1751100000000,from:'a2345678d654654',head:'a94d2536bc759fc',continuity:'new',
  answer:'已添加筛选开关。切换后，列表只展示有任务正在执行的项目。',
  activity:['读取项目列表','修改侧边栏','执行筛选回归'],files:['src/ProjectList.tsx','test/projectFilter.test.ts'],
  checks:[{name:'项目筛选回归',state:'passed',durationMs:32,detail:'4 项断言全部通过'}],verification:'passed',calls:1,tokens:842,canReview:true};
const make=(id,member,title)=>({id,member,title,rounds:[],updated:1,draft:''});
const state={
  A:{projectKey:'key-A',revision:1,members:[codex,hub,gemini],remaining:4,sessions:[
    {...make('filter',codex,'只看活跃项目'),rounds:[first],candidateId:'run-1'},
    {...make('local',hub,'项目列表空状态'),draft:'先设计离线占位'},
    {...make('review',codex,'项目搜索快捷键'),rounds:[{...first,id:'history-1',taskId:'search-1',phase:'published',canReview:false,prompt:'添加搜索入口'}]},
  ]},
  B:{projectKey:'key-B',revision:1,members:[hub],sessions:[make('b',hub,'另一个项目的会话')]},
};
let dir='A', seq=0, epoch=1, focus, workFocus;
const listeners=new Set();
const notify=(path=dir)=>listeners.forEach(fn=>fn(path));
function patch(update,path=dir){update(state[path]);state[path].revision++;notify(path);}
const client={
  async filePatch(id,name) {
    events.push({type:'patch',id,name});
    return {text:'+ const active = true;\n+ const privateNote = 42;',truncated:false};
  },
  onWorkSessions(fn){listeners.add(fn);return ()=>listeners.delete(fn);},
  async workSessions(path,c){
    events.push({...c,path});
    const s=state[path], row=s.sessions.find(t=>t.id===c.id);
    if(c.type==='list' && flags.offline)throw Error('连接已断开');
    if(c.type!=='list' && c.projectKey!==s.projectKey)throw Error('项目不匹配');
    if(c.type==='create')s.sessions.unshift(make('new'+(++seq),s.members.find(m=>m.id===c.member),'未命名工作'));
    if(c.type==='draft'){
      if(flags.full)throw Error('存储空间已满');
      row.draft=c.text;
    }
    if(c.type==='rename')row.title=c.title;
    if(c.type==='run'){
      if(flags.deny)throw Error('已取消原生确认');
      if(c.fingerprint!==row.member.fingerprint || c.lastId!==row.rounds.at(-1)?.id || c.candidateId!==row.candidateId)throw Error('版本不匹配');
      row.draft='';
      row.rounds.push({id:'round-'+(++seq),taskId:'pin-selected',prompt:c.text,phase:'running',message:'正在处理筛选条件',
        from:row.rounds.at(-1)?.head,continuity:'verified',started:Date.now(),activity:['读取项目状态','更新选中项逻辑'],
        files:['src/ProjectList.tsx'],checks:[],calls:1});
    }
    if(c.type==='stop'){
      if(c.requestId!==row.rounds.at(-1).id)throw Error('错误轮次');
      Object.assign(row.rounds.at(-1),{phase:'stopped',message:'本轮已停止。'});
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
  async consultations(){return {projectKey:'key-'+dir,revision:1,members:[
    {...gemini,name:'Gemini',blocked:undefined,model:'test-model'}, {...codex,name:'Codex'}
  ],topics:[]};},
};
const last=()=>state.A.sessions.find(t=>t.id==='filter').rounds.at(-1);
function render(){
  const workspace={path:dir,conversationId:'lead-'+dir,activity:'idle',liveTasks:[],messages:[]};
  const work={dir,client,workspace,statuses:[],focus:workFocus,
    onConsultDraft:async(member,text,fingerprint,key)=>events.push({type:'consultDraft',member,text,fingerprint,key}),
    onReview:id=>events.push({type:'review',id}),onAssistance:()=>events.push({type:'assist'})};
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
Object.assign(window,{all,el,btn,field,has,change,state,flags,delayed,patch,last,notify,render,
  theme:name=>document.documentElement.dataset.theme=name,
  locate:id=>{focus=undefined;workFocus={id,nonce:++seq};render();},
  both:()=>{workFocus={id:'filter',nonce:++seq};focus={id:'',nonce:++seq};render();},
  restart:()=>{epoch++;focus=workFocus=undefined;render();},
  move:path=>{dir=path;focus=workFocus=undefined;render();},
});
render();
