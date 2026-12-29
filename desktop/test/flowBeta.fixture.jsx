import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { useState } from 'react';
import { EditorView } from '@codemirror/view';
import { Inspector } from '../src/components/inspection/Inspector';
import { DraftContext, WorkDraftAction } from '../src/components/inspection/ContinueHere';
import { SourceDraftProvider, SourceReceiver } from '../src/components/inspection/SourceDraft';
import { useFilePanel } from '../src/components/code/useFilePanel';
import { WorkbenchProvider, useWorkbenchTarget } from '../src/components/workbench';
import { DeliverablesView } from '../src/components/deliverables/DeliverablesView';
import { ProjectPreviewDialog } from '../src/components/ProjectPreview';
import { ReviewDialog } from '../src/components/ReviewDialog';
import { applyWorkspacePreferences } from '../src/workspaceMode';
import { setLanguage } from '../src/i18n';
import { english } from '../src/i18n/strings';
import { flowBeta } from '../src/i18n/flowBeta';

Object.assign(english,flowBeta); // Also works on the isolated branch, before the parent dictionary merge.
const dir='/demo/Trail', projectKey='1'.repeat(64), head='cd09af24e0'.repeat(4), base='32bc'.repeat(10);
const runId='20261225-121314-abcd',name='summary.md';
const pin={runId,head};
const noop=()=>{};
const work={dir,id:'work-a',kind:'work',runId,head,candidateId:runId,recipient:'Codex'};
const other={...work,id:'work-b',recipient:'Claude'};
const member={id:'codex',label:'Codex',fingerprint:'codex-1'};
const delivery={outcome:'pending',published:false,comparison:{head,base},
  verification:{status:'passed',files:[name],repairs:[],checks:[
    {name:'test',state:'failed',detail:'expected: 6 km\nreceived: 4 km'},
    {name:'lint',state:'failed',detail:'password=placeholder'},
  ]}};
const detail={meta:{runId,cwd:dir},result:{delivery}};
const artifact={name,dir,id:'artifact',source:'candidate',type:'document',size:60,
  availability:'available',runId,revision:'029da2d63f60',agents:['codex']};
const index={delivery,items:[artifact],warnings:[]};
const file={path:'route.ts',revision:'2'.repeat(64),text:'const distance = 6;\nexport const label = "Lake trail";\n',eol:'lf',bom:false};
const state=window.flow={events:[],head,pin,work,other,detail,index,artifact,file};
const log=(...e)=>state.events.push(e);
const block=key=>new Promise(resolve=>{state[key]=()=>{delete state[key];resolve();};});
const close=()=>log('close');
const client=window.agentHub={
  async getRunDetail(){return state.detail;},
  async listArtifacts(){if(state.delayList)await block('allowList');return state.index;},
  async getArtifact(item){log('preview',item.revision);return {type:'text/markdown',body:'# 湖畔路线\n\n步行距离 6 公里，沿湖南岸折返。'};},
  async workSessions(_dir,cmd){
    log('pin',cmd);
    if(state.delayPin)await block('allowPin');
    return {projectKey,members:[member],sessions:[{id:work.id,member,candidateId:runId,
      rounds:[{id:runId,head,ended:1,canReview:true,phase:'pending'}]}]};
  },
  async changeList(){ return {base,head,files:[{name,status:'M',binary:false,restricted:false,added:1,removed:1}],tasks:[]}; },
  async filePatch(){
    if(state.delayPatch)await block('allowPatch');
    return {text:'@@ -1 +1 @@\n-4 km\n+6 km',truncated:false,base,head:state.badPatch?base:head};
  },
  async decideReview(...args){log('decision',...args);},
  async editor(command){
    const {type,source,path}=command;
    log('editor',type,path);
    if(type==='list')return {ok:true,listing:{entries:[{path:'route.ts',kind:'file'}]}};
    if(type==='read'){
      if(path!==file.path)return {ok:false,error:'missing'};
      if(state.delayRead)await block('allowRead');
      if(source.candidate) return {ok:true,file:{...file,text:'const candidateDistance = 7;\n'}};
      return {ok:true,file:{...state.file}};
    }
    if(type==='save'){
      log('save',command.input);
      return {ok:true,file:{...file,...command.input,revision:'4'.repeat(64)}};
    }
    throw Error('unexpected editor request');
  },
  async projectPreviews(){return {entries:[
    {name:'index.html',type:'text/html',size:64},{name:'details.html',type:'text/html',size:64} ]};},
  onPageExit(){return noop;},
  async openPage(req){log('openPage',req.name,req.runId);},
  async closePage(){},async resizePage(){},async savePage(){return false;},
  async capturePage(){log('capture');await block('allowCapture');return new Uint8Array([1,2,3]);},
};
const common={client,projectKey,leadDraft:t=>log('lead',t),close,history:noop,preview:noop,
  changed:noop,dock:noop,review:noop};
const draft=t=>log('draft',t);
function Review({tab,branch}) {
  const [slot,dock]=useState(null);
  const [text,edit]=useState('原草稿');
  state.edit=edit;
  const [target]=useState(()=>({...work,tab}));
  return <DraftContext.Provider value={slot}>
    <main className="flex-1 p-6 text-ink bg-canvas"><h1>湖畔路线 · Codex</h1><p data-text="">{text}</p></main>
    <Inspector {...common} target={target} draftDock={dock} />
    <WorkDraftAction sessionId={branch||work.id} member="Codex · 湖畔路线" runId={runId} head={head}
      draft={text} disabled={false} update={t=>{draft(t);edit(t);}}/>
  </DraftContext.Provider>;
}

function Editor() {
  const [target,choose]=useState(work);
  const [text,setText]=useState('保留编辑器草稿');
  const files=useFilePanel({client,project:{name:'湖畔路线',path:dir,projectKey},chat:true,
    inspecting:false,closeInspector:noop,saved:noop,leadDraft:common.leadDraft,leadId:'lead'});
  state.switchTo=choose;
  state.files=files.controls;
  useWorkbenchTarget(target);
  return <SourceDraftProvider>
    <SourceReceiver {...target} limit={16000} draft={text} update={t=>{draft(t);setText(t);}}/>
    <main className="p-5 min-w-0 flex-1 bg-canvas text-ink">
      <h1 className="text-lg">{target.recipient} · 湖畔路线</h1>
      <p data-text="" className="whitespace-pre-wrap mt-3">{text}</p>
    </main>
    {files.pane}
  </SourceDraftProvider>;
}
const root=createRoot(document.getElementById('root'));
let serial=0;
window.mount=(type,opts={})=>{
  const {dark=false,lang='zh-CN',tab='checks',first='project/index.html'}=opts;
  document.documentElement.dataset.theme=dark?'dark':'light';
  setLanguage(lang);
  const id=++serial;
  const scene=type==='editor'?
    <WorkbenchProvider dir={dir}><Editor/></WorkbenchProvider>:
    type==='review'?<ReviewDialog id={runId} initialFile={name} delivery={opts.passed ? {...delivery,verification:{...delivery.verification,
      checks:[{name:'test',state:'passed'}]}} : delivery} close={close}/>:
    type==='inspector'?<Review tab={tab}/>:
    type==='preview'?<ProjectPreviewDialog dir={dir} cid="lead" title="湖畔路线" pendingId={runId}
      artifacts={[{kind:'image',name:'current.png',id:'current'}]} first={first} expectedHead={head}
      recipient={opts.recipient} onAttach={async (attachment,current)=>{
        if(state.delayAttach)await block('allowAttachment');
        if(current())log('attached',attachment.name);
      }} close={close} candidateAttachmentsOnly/>:
    type==='results'?<DeliverablesView dir={dir} conversationId="lead" initialRunId={runId} runs={[]}
      agents={['codex','claude']} client={client} onReview={noop} onPreview={noop}
      onFeedback={async d=>log('feedback',d)}/>:null;
  flushSync(()=>root.render(<div key={id} className="relative w-screen h-screen flex bg-canvas text-ink">{scene}</div>));
};
window.selectExcerpt=(selector)=>{
  const range=document.createRange();
  range.selectNodeContents(document.querySelector(selector));
  window.getSelection().removeAllRanges();
  window.getSelection().addRange(range);
};
window.editFile=(text,selection)=>{
  const view=EditorView.findFromDOM(document.querySelector('.cm-content'));
  if(text!==undefined)view.dispatch({changes:{from:0,to:view.state.doc.length,insert:text}});
  if(selection)view.dispatch({selection:{anchor:selection[0],head:selection[1]}});
};
window.preference=recovery=>applyWorkspacePreferences({mode:'auto',recovery});
window.el=s=>document.querySelector(s);
window.btn=label=>[...document.querySelectorAll('button')].find(b=>
  b.getAttribute('aria-label')===label||b.textContent.trim()===label);
window.has=text=>document.body.innerText.includes(text);
window.events=type=>flow.events.filter(e=>e[0]===type);
window.typeText=(selector,value)=>{
  const field=el(selector);
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field),'value').set.call(field,value);
  field.dispatchEvent(new Event(field.tagName==='SELECT'?'change':'input',{bubbles:true}));
};
