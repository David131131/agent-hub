// Only the workspace is under test. The document, host events and file service are in memory.
import { useLayoutEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Columns2, GitBranch } from 'lucide-react';
import { EditorWorkspace } from '../src/components/editor';
import { SourceReader } from '../src/components/deliverables/SourceReader';
import { editor912 } from '../src/i18n/editor912';
import { english } from '../src/i18n/strings';
import { setLanguage } from '../src/i18n';

Object.assign(english,editor912);
const root=createRoot(document.getElementById('root'));
const events=[];
const all = (type)=>events.filter(e=>e.type===type);
const el = selector=>document.querySelector(selector);
const has = text=>document.body.innerText.includes(text);
const btn = label=>[...document.querySelectorAll('button')].find(b=>
  b.getClientRects().length && (b.ariaLabel===label || b.textContent.trim()===label));
const path = name=>[...document.querySelectorAll('[data-editor-path]')].find(b=>b.dataset.editorPath===name && b.getClientRects().length);
function input(selector,value) {
  const node=el(selector);
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node),'value').set.call(node,value);
  node.dispatchEvent(new Event(node.tagName==='SELECT'?'change':'input',{bubbles:true}));
}

const files=(...paths)=>paths.map(path=>({path,kind:'file'}));
const folders=(...paths)=>paths.map(path=>({path,kind:'folder'}));
const file='src/orders.ts';
const code=`import { stock } from './inventory'
import type { Product } from './catalog'

export type Order = {
  id: string
  items: Product[]
  status: 'pending' | 'paid' | 'cancelled'
}

export function cancel(order: Order) {
  if (order.status !== 'pending') return false

  for (const item of order.items) {
    stock.release(item.id, item.quantity)
  }
  order.status = 'cancelled'
  return true
}

export function total(order: Order) {
  return order.items.reduce(
    (sum, item) => sum + item.price * item.quantity, 0
  )
}`;
const tab=(path,extra={})=>({id:path,path,dirty:false,...extra});
const defaults={
  source:'project',projectName:'Northwind',candidateLabel:'v3 · b9df1c2',
  tabs:[tab('README.md'),tab(file,{dirty:true}),tab('src/inventory.ts'),tab('test/orders.spec.ts')],
  activeId:file,recipient:'Codex',selection:{line:13,column:5,length:40},language:'TypeScript',eol:'LF',
  expanded:false,searchSignal:0,
};
let generation=0;
function show(options={}) {
  setLanguage(options.en?'en':'zh-CN');
  document.documentElement.dataset.theme=options.dark?'dark':'light';
  root.render(<Demo key={++generation} initial={{...defaults,...options}}/>);
}
function demoList(source,query) {
  events.push({type:'list',query,source});
  const {folder,search,offset}=query;
  if (search==='pending') return new Promise(resolve=>{window.finish=()=>resolve({entries:files('late.txt')});});
  if (search==='empty') return {entries:[]};
  if (search==='broken' && all('list').filter(e=>e.query.search==='broken').length===1)
    throw new Error('Read interrupted');
  if (search) return offset ? {entries:files('src/orders.ts','test/orders.spec.ts'),truncated:true}
    : {entries:files(file),nextOffset:2};
  if (source==='candidate') return {entries:files('review.ts',file)};
  if (folder==='src') return {entries:[...folders('src/components'),...files('src/catalog.ts','src/inventory.ts',file,'src/server.ts','src/styles.css')]};
  if (folder) return {entries:[]};
  return offset ? {entries:files('tsconfig.json')} : {entries:[...folders('docs','public','src','test'),...files('package.json','README.md')],nextOffset:6};
}
function Demo({initial}) {
  const [state,update]=useState(initial);
  const patch=change=>update(prev=>({...prev,...change}));
  const active=state.tabs.find(t=>t.id===state.activeId);
  const record=(type,value)=>events.push({type,value});
  useLayoutEffect(()=>{
    window.patch=patch;
    window.changeActive=diff=>patch({tabs:state.tabs.map(t=>t===active ? {...t,...diff} : t)});
    window.many=()=>patch({tabs:[...defaults.tabs,...Array.from({length:12},(_,i)=>tab('src/feature-'+i+'.tsx'))],
      activeId:'src/feature-11.tsx'});
  });
  function open(path,isNew=false) {
    const candidate=state.source==='candidate'?state.candidateLabel:undefined;
    const id=candidate?'c:'+path:path;
    const entry=tab(path,{id,candidate,dirty:isNew,unsavedNew:isNew});
    patch({activeId:id,tabs:state.tabs.some(t=>t.id===id)?state.tabs:[...state.tabs,entry]});
  }
  const {width,en}=state;
  return <main className="h-screen flex bg-canvas justify-center">
    <div className="bg-surface shadow-sm min-w-0 h-full" style={{width:state.expanded?'100%':width||'100%'}}>
      <EditorWorkspace {...state} sourceKey={state.projectName+':'+state.source}
        onSource={source=>patch({source})} list={q=>Promise.resolve(demoList(state.source,q))}
        onOpen={path=>{record('open',path);open(path);}}
        onNew={async path=>{
          record('new',path);
          if(path==='src/taken.ts')throw Error('File already open');
          if(path==='pending.ts')await new Promise(resolve=>{window.finishNew=()=>resolve();});
          else open(path,true);
        }}
        onSelect={id=>{record('select',id);patch({activeId:id});}}
        onCloseTab={id=>record('close',id)} onSave={()=>record('save',state.activeId)}
        onReload={()=>record('reload',state.activeId)} onFind={()=>record('find')}
        onQuote={()=>record('quote',state.recipient)} onDismiss={()=>patch({error:null,notice:null})}
        onExpand={()=>patch({expanded:!state.expanded})} onHide={()=>record('hide')}
        tools={<button data-tool="" aria-label="Compare" onClick={()=>record('compare')} className="px-1 text-ink-secondary"><Columns2 size={14}/></button>}
        activity={state.activity && <div data-activity="" className="px-3 py-2 flex items-center gap-2 text-ink-secondary">
          <GitBranch size={14}/>{en?'Current session · 2 files changed':'本次会话 · 2 个文件已变更'}
        </div>}>
        <div data-document="" className="h-full overflow-auto">
          {active && <SourceReader body={code} json={false}/>}
        </div>
      </EditorWorkspace>
    </div>
  </main>;
}
Object.assign(window,{show,el,has,btn,events,all,input,path});
show({activity:true});
