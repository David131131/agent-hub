// Isolated renderer. All projects, usage figures, member replies and delays are local test data.
import { createRoot } from 'react-dom/client';
import { ConsultationWorkspace } from '../src/components/consultations';
import { AgentSprite } from '../src/components/pixel/AgentSprite';

const root = createRoot(document.getElementById('root'));
const events = [];
const all = type => events.filter(e => e.type === type);
const el = selector => document.querySelector(selector);
const btn = text => [...(el('dialog[open]') || document).querySelectorAll('button')]
  .find(x => x.getClientRects().length && [x.ariaLabel,x.textContent.trim(),x.title].includes(text));
const has = text => document.body.innerText.includes(text);
const field = label => el('[aria-label="' + label + '"]');
function change(label,value) {
  const node = field(label);
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node),'value').set.call(node,value);
  node.dispatchEvent(new Event('input',{bubbles:true}));
}
function upload(name) {
  const input=el('input[type=file]');
  const transfer=new DataTransfer();
  transfer.items.add(new File(['仅供测试'],name));
  input.files=transfer.files;
  input.dispatchEvent(new Event('change',{bubbles:true}));
}
const codex={id:'codex',name:'Codex',model:'GPT-5',engine:'native',continuation:'native',images:true,fingerprint:'code1'};
const gemini={...codex,id:'gemini@设计',name:'Gemini · 设计',model:'Gemini Pro',fingerprint:'gem1'};
const local={id:'ollama',name:'Ollama',model:'Qwen',engine:'local',continuation:'transcript',images:false,fingerprint:'local1'};
const api={...local,engine:'api',id:'kimi',name:'Kimi',model:'K2',fingerprint:'api1',blocked:'今日调用额度已用完'};
let seq=0;
function topic(member,id,title) {
  return { member,id,title,draft:'',phase:'idle',calls:0,updated:Date.now(),messages:[] };
}
const projects={
  north:{projectKey:'north-1',revision:1,members:[codex,gemini,local,api],topics:[
    {...topic(gemini,'design','空白页面的引导'),calls:1,tokens:804,messages:[
      {id:'q1',role:'user',text:'新用户打开日记时，怎样让第一步更清楚？',at:1700000100000},
      {id:'a1',role:'assistant',at:1700000110000,text:'建议只保留一个主操作，按钮写成「写下今天的第一句」。\n\n把导入旧日记放在下方，用文字链接呈现。用户完成第一篇后，再显示标签和日历。'},
    ]},
    {...topic(local,'local','离线保存的取舍'),draft:'访客模式要保存多久？'},
    {...topic(codex,'code','本地存储结构'),messages:[{id:'a2',role:'assistant',at:0,text:'A'.repeat(5000)}]},
    {...topic(api,'api','导出与分享')},
  ]},
  south:{projectKey:'south-1',revision:1,members:[local],topics:[topic(local,'south','另一个项目的话题')]},
};
const listeners=new Set();
let dir='north', focus, lead='原有主对话草稿', conversationId='main';
const flags={};
const delayed=[];
const notify=(path=dir)=>listeners.forEach(f=>f(path));
function patch(update,path=dir){
  update(projects[path]);
  projects[path].revision++;
  notify(path);
}
const client={
  onConsultations(fn){listeners.add(fn);return ()=>listeners.delete(fn);},
  async consultations(path,c){
    const state=projects[path];
    const row=state.topics.find(t=>t.id===c.id);
    events.push({...c,path});
    if(c.type!=='list' && c.projectKey!==state.projectKey)throw Error('项目错误');
    if(c.type==='send' && flags.noBudget)throw Error('剩余预算不足，请调整预算后再发送。');
    if(c.type==='draft' && flags.noSpace)throw Error('没有剩余空间');
    if(c.type==='create')state.topics.unshift(topic(state.members.find(m=>m.id===c.member),'new'+ ++seq,'新咨询 '+seq));
    if(c.type==='rename')row.title=c.title;
    if(c.type==='draft')row.draft=c.text;
    if(c.type==='delete')state.topics=state.topics.filter(t=>t!==row);
    if(c.type==='send'){
      row.phase=flags.queue?'queued':'running';
      row.note=flags.queue?'账号忙碌，正在等待名额':'';
      row.requestId='req-'+row.id;
      row.draft='';
      row.messages.push({id:'u'+ ++seq,role:'user',text:c.text,files:c.files?.map(f=>f.name),at:Date.now()});
    }
    if(c.type==='stop'){
      if(!row.requestId || row.requestId!==c.requestId)throw Error('请求已变化');
      row.phase='stopped';row.note='已停止本次咨询';delete row.requestId;
    }
    if(c.type!=='list')state.revision++;
    const result=structuredClone(state);
    if(flags.delay===c.type){
      delete flags.delay;
      await new Promise(resolve=>delayed.push(resolve));
    }
    return result;
  },
};
function render() {
  const workspace={runId:'run-journal-07',activity:'running',conversationId,conversationTitle:'日记应用初版',
    liveTasks:[{agent:'codex',task:{id:'w1',title:'实现日记编辑器'},status:'running',output:'日志不能带入'}],
    messages:[{id:'lead1',role:'lead',content:'需要保密的原始备注。引用这段主对话。不要附带其他材料。'}]};
  root.render(<div className="flex h-full text-ink">
    <aside style={{width:218}} className="shrink-0 bg-sidebar px-4 py-5 border-r border-line">
      <h1 className="font-semibold">Agent Hub</h1>
      <div className="text-xs text-ink-muted mt-6 mb-2">当前项目</div>
      <div className="bg-active rounded-lg px-3 py-2 text-sm">{dir==='north'?'晴天日记 · north':'南方手记 · south'}</div>
      <div className="text-xs text-ink-secondary mt-4">日记应用初版</div>
    </aside>
    <main className="flex-1 min-w-0 min-h-0 flex flex-col bg-canvas">
      <div style={{height:66}} className="flex gap-3 items-center shrink-0 border-b border-line px-4 text-xs">
        <AgentSprite agent="codex" size={36}/>
        <strong>Codex</strong><span className="text-ink-secondary">正在实现日记编辑器</span>
      </div>
      <div className="flex-1 min-h-0">
        <ConsultationWorkspace dir={dir} client={client} workspace={workspace} focus={focus}
          statuses={[
            {id:'codex',pingTarget:'codex',pingPassed:true,pingModel:'GPT-5',installed:true,auth:'ok'},
            {id:gemini.id,pingTarget:gemini.id,pingPassed:true,pingModel:'other',installed:true,auth:'ok'},
          ]} onBoard={()=>events.push({type:'board'})}
          onBringBack={text=>{if(flags.media)throw Error('主对话处于图片模式，请先切回对话。');events.push({type:'back',text});lead+=' + '+text;render();}}>
          <p id="lead">{lead}</p><input id="kept"/>
        </ConsultationWorkspace>
      </div>
    </main>
  </div>);
}
Object.assign(window,{el,field,btn,all,has,change,upload,notify,patch,render,projects,flags,delayed,
  focusTopic:id=>{ focus={id,nonce:++seq};render(); },
  conversation:id=>{conversationId=id;render();},
  move:path=>{dir=path;focus=undefined;render();},
  theme:name=>document.documentElement.dataset.theme=name,
  excerpt:text=>{const input=field('引用原文');const i=input.value.indexOf(text);input.focus();input.setSelectionRange(i,i+text.length);input.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));},
});
render();
