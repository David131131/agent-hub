// All files, members, runs and IPC replies are local, deterministic test data.
import { createRoot } from 'react-dom/client';
import { useRef, useState } from 'react';
import { ConsultationWorkspace } from '../src/components/consultations';
import { ReferenceProvider, ReferencePicker } from '../src/components/references';
import { Sidebar } from '../src/components/Sidebar';
import { TitleBar } from '../src/components/TitleBar';
import { WorkbenchProvider } from '../src/components/workbench';
import { english } from '../src/i18n/strings';
import { references913 } from '../src/i18n/references913';
import { setLanguage } from '../src/i18n';
import { inputKind } from '../../src/core/mediaTypes';

Object.assign(english,references913);
const root = createRoot(document.getElementById('root'));
const events = [], flags = {}, delayed = [];
const all = type => events.filter(e => e.type === type);
const el = selector => document.querySelector(selector);
const visible = selector => [...document.querySelectorAll(selector)].filter(x => x.getClientRects().length);
const active = () => el('dialog[open]') || document;
const btn = name => [...active().querySelectorAll('button')].find(b => b.getClientRects().length &&
  [b.ariaLabel,b.title,b.textContent.trim()].includes(name));
const field = label => [...active().querySelectorAll('[aria-label]')].find(n => n.getClientRects().length && n.ariaLabel===label);
const has = s => document.body.innerText.includes(s);
const input = (label, value) => {
  const node = field(label);
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node),'value').set.call(node,value);
  node.dispatchEvent(new Event('input',{bubbles:true}));
};
const pick = (...names) => {
  const file=[...active().querySelectorAll('input[type=file]')].find(n=>!n.closest('[inert]'));
  const data=new DataTransfer();
  for (const name of names) data.items.add(new File(['test data'],name));
  file.files=data.files;
  file.dispatchEvent(new Event('change',{bubbles:true}));
};
const typeAt = (label,extra={}) => {
  const node = field(label);
  node.focus();
  node.setSelectionRange(node.value.length,node.value.length);
  return node.dispatchEvent(new KeyboardEvent('keydown',{key:'@',shiftKey:true,bubbles:true,cancelable:true,...extra}));
};
const bytes = text=>new TextEncoder().encode(text);
const png = Uint8Array.from(atob(SAMPLE_PNG), c=>c.charCodeAt(0));
function silentWav() {
  const data = new Uint8Array(44+16000);
  const view = new DataView(data.buffer);
  const put = (at,v,len=4) => view[len===2?'setUint16':'setUint32'](at,v,true);
  data.set(bytes('RIFF')); put(4,data.length-8); data.set(bytes('WAVEfmt '),8); put(16,16);
  put(20,1,2); put(22,1,2); put(24,8000); put(28,16000); put(32,2,2); put(34,16,2);
  data.set(bytes('data'),36); put(40,16000);
  return data;
}
// Capture a tiny in-memory canvas stream. No microphone, camera or network.
async function testVideo() {
  const canvas=document.createElement('canvas');
  canvas.width=160;canvas.height=96;
  const ctx=canvas.getContext('2d'), stream=canvas.captureStream(10);
  try {
    const parts=[];
    const recorder=new MediaRecorder(stream,{mimeType:'video/webm;codecs=vp8'});
    recorder.ondataavailable=e=>parts.push(e.data);
    const finished=new Promise((resolve,reject)=>{recorder.onstop=resolve;recorder.onerror=reject;});
    recorder.start();
    for (const color of ['#527f8c','#8796c9','#255577']) {
      ctx.fillStyle=color;
      ctx.fillRect(0,0,160,96);
      await new Promise(resolve=>setTimeout(resolve,120));
    }
    recorder.stop();
    await finished;
    return new Uint8Array(await new Blob(parts).arrayBuffer());
  } finally {stream.getTracks().forEach(track=>track.stop());}
}

let seq=0;
function asset(name,data,extra={}) {
  return {scope:'project',kind:inputKind(name),id:'file-'+(++seq),name,created:1780226400000,size:data.length,
    revision:'version-'+seq,data,...extra};
}
const meta = ({data,...row})=>row;
const project=[
  asset('Studio.png',png,{source:'Gemini'}),
  asset('Brief.md',bytes('# Morning Light\n\n<article>\n  Reference text only\n</article>\n\n## Palette\n\n- Pale blue\n- Slate gray\n- Evergreen')),
  asset('Release.pdf',bytes('document')),
  asset('Opening.wav',silentWav()),asset('Charts.xlsx',bytes('sheet')),asset('Notes.docx',bytes('notes')),
];
const chat=[
  asset('Draft.md',bytes('North draft'),{scope:'chat',id:'shared-name',conversationId:'n',conversation:'North'}),
  asset('Draft.md',bytes('South draft'),{scope:'chat',id:'shared-name',conversationId:'s',conversation:'South'}),
  asset('Sample.png',png,{scope:'chat',conversationId:'old',conversation:'Storyboard',source:'Codex'}),
  asset('Untitled text'.repeat(13)+'.txt',bytes('Long'),{scope:'chat',conversationId:'long',conversation:'Notes'}),
];
const replacement=[asset('Other.md',bytes('Another project'))];
const member=(id,label,images=true)=>({id,label,name:label,images,engine:'native',resume:'native',continuation:'native',
  liveInput:id==='codex',fingerprint:id+'-fp'});
const codex=member('codex','Codex'), claude=member('claude','Claude'), gemini=member('gemini','Gemini');
const local={...member('ollama','Ollama',false),engine:'local',continuation:'transcript'};
const make=(id,member,title)=>({id,member,title,draft:'',updated:1780226400000,rounds:[]});
const base={id:'r1',taskId:'hero',phase:'pending',prompt:'Use a quieter image for the hero section.',message:'准备审阅',
  ended:1780226400000,started:1780226390000,head:'abcde123456',from:'e0412112233',answer:'The landing page now uses a single image.',
  activity:[],files:['src/hero.tsx'],checks:[],canReview:true};
const work={revision:1,members:[codex,claude,gemini],sessions:[
  {...make('hero',codex,'Landing page'),rounds:[base],candidateId:'r1'},
  make('style',claude,'Typography'),make('other',codex,'Cards'),make('video',gemini,'Quick tour'),
]};
const consult={revision:1,members:[gemini,claude,local],topics:[gemini,claude,local].map((m,i)=>({
  ...make('topic'+i,m,['Storyboard','Review notes','Offline text'][i]),phase:'idle',messages:[],calls:0,
}))};
let projectKey='first', mode='chat', dir='Morning Light', focus, workFocus, evidence;
const listeners=new Set();
const client={
  async references(path,c){
    if(c.projectKey!==projectKey || path!==dir)throw Error('Wrong project');
    events.push({...c,path});
    const store=projectKey==='first'?project:replacement;
    if(c.type==='list') {
      const source=c.scope==='project'?store:chat;
      const rows=source.filter(x=>(x.name+' '+(x.conversation||'')).toLowerCase().includes(c.query.toLowerCase()));
      if(c.query==='blocked')throw Error('hidden host diagnostics');
      if(c.query==='corrupt')throw Error('Error invoking remote method: 项目素材索引损坏，已保留原文件。');
      if(c.query==='delay')await new Promise(r=>delayed.push(r));
      const end=c.offset+6;
      return {items:rows.slice(c.offset,end).map(meta),next:end<rows.length?end:undefined,warning:flags.warning};
    }
    if(c.type==='add') {
      const items=c.files.map(f=>asset(f.name,f.bytes));
      store.unshift(...items);
      return {items:items.map(meta)};
    }
    const row=[...store,...chat].find(x=>x.id===c.pin.id && x.conversationId===c.pin.conversationId && x.revision===c.pin.revision);
    if(!row)throw Error('Unknown pin');
    if(c.type==='read'){
      if(flags.read){delete flags.read;await new Promise(r=>delayed.push(r));}
      return {items:[meta(row)],bytes:flags.invalid===row.name?new Uint8Array():row.data};
    }
    if(c.type==='keep' && row.scope==='chat'){
      const kept=asset(row.name,row.data);
      store.unshift(kept);
      return {items:[meta(kept)]};
    }
    if(c.type==='remove' && row.scope==='project'){
      store.splice(store.indexOf(row),1);
      return {items:[]};
    }
    throw Error('Unrecognized library command');
  },
  onConsultations(){return ()=>{};},
  onWorkSessions(fn){listeners.add(fn);return ()=>listeners.delete(fn);},
  consultations:async (path,c)=>apply(path,c,consult,consult.topics),
  workSessions:async (path,c)=>apply(path,c,work,work.sessions),
};
async function apply(path,c,state,rows) {
  if(c.type!=='list'){
    if(c.projectKey!==projectKey || path!==dir)throw Error('Wrong project');
    events.push(c);
    const row=rows.find(r=>r.id===c.id);
    if(c.type==='draft')row.draft=c.text;
    else if(c.type==='send'){
      row.draft='';
      row.messages.push({id:'question',at:Date.now(),role:'user',text:c.text,files:c.files.map(f=>f.name)});
    } else if(c.type==='run'){
      if(flags.reject)throw Error('Cancelled confirmation');
      if(!flags.incomplete){
        row.draft='';
        row.rounds.push({...base,id:'active',prompt:c.text,referenceNames:c.files?.map(f=>f.name),phase:'running',
          canSteer:true,canReview:false,head:undefined,started:Date.now(),ended:undefined,answer:undefined,files:[]});
      }
    } else throw Error('Unexpected request');
    state.revision++;
  }
  return structuredClone({...state,projectKey});
}
function Lead() {
  const ref=useRef(null);
  const [files,set]=useState([]);
  window.leadFiles=files;
  window.replaceFiles=()=>set([new File(['new'],'replacement.md')]);
  return <div className="p-6 flex flex-col justify-end h-full">
    <textarea ref={ref} rows={3} aria-label="Lead" className="surface-card p-3 rounded-xl"/>
    <div className="flex gap-2 mt-2">
      <ReferencePicker scope="lead-1" files={files} inputRef={ref} mode={mode}
        onAdd={chosen=>{events.push({type:'attach',chosen});set([...files,...chosen]);}}/>
      {files.map((file,i)=><span key={i}>{file.name}</span>)}
    </div>
  </div>;
}
const config={enabledAgents:['claude','codex','gemini'],lead:'claude',reviewer:'codex',agents:{claude:{},codex:{},gemini:{}}};
let theme='light';
function Host() {
  const [dock,setDock]=useState(null);
  const p={name:dir,path:dir,isGit:true,isClean:true};
  const workspace={path:dir,conversationId:'lead-1',conversationTitle:'Morning Light',activity:'idle',liveTasks:[],
    messages:[],requests:[],permissionMode:'ask',config};
  const props={dir,client,workspace,statuses:[]};
  const options={...props,evidence,focus:workFocus,onReview:()=>{},onAssistance:()=>{},
    onClearEvidence:()=>{events.push({type:'clear'});evidence=undefined;render();}};
  return <ReferenceProvider dir={dir} projectKey={projectKey} client={client}>
    <WorkbenchProvider dir={dir} config={config} leadReady onTargetChange={next=>window.target=next}>
      <div className="flex h-full">
        <Sidebar activeTab="chat" onSelectTab={()=>{}} currentProject={p} projects={[p]} projectActivities={{}}
          sessions={{[dir]:workspace}} opening="" updateBlocker="" onSessionDock={setDock}
          quotas={[]} runningCount={0} totalCostUsd={0} theme={theme} mascotMode="always"/>
        <main className="flex-1 min-w-0 flex flex-col">
          <TitleBar project={p} activeTab="chat" projectActivity="idle" helpLabel=""/>
          <div className="flex-1 min-h-0">
            <ConsultationWorkspace {...props} sessionDock={dock} work={options} focus={focus} onBringBack={()=>{}} onBoard={()=>{}}>
              <Lead key={projectKey}/>
            </ConsultationWorkspace>
          </div>
        </main>
      </div>
    </WorkbenchProvider>
  </ReferenceProvider>;
}
function render(){root.render(<Host/>);}
function go(kind,id) {
  focus=kind==='work'?undefined:{id:id??'',nonce:++seq};
  workFocus=kind==='work'?{id,nonce:++seq}:undefined;
  render();
}
function show(en,dark) {
  setLanguage(en?'en':'zh-CN');
  document.documentElement.dataset.theme=theme=dark?'dark':'light';
  render();
}
function capture() {
  evidence={id:'hero',file:new File([png],'hero.png',{type:'image/png'}),projectKey,runId:base.id,head:base.head};
  render();
}
const revoked=[];
const release=URL.revokeObjectURL.bind(URL);
URL.revokeObjectURL=url=>{revoked.push(url);release(url);};
Object.assign(window,{all,el,visible,btn,field,has,input,pick,typeAt,events,flags,delayed,go,show,capture,revoked,
  swap:()=>{projectKey='new-identity';go('lead');},
  changeMode:value=>{mode=value;render();},
  changeMember:()=>{work.members[0]={...codex,fingerprint:'new'};work.revision++;listeners.forEach(fn=>fn(dir));},
});
testVideo().then(data=>{project.push(asset('Demo.webm',data));render();}).catch(error=>console.error(error));
