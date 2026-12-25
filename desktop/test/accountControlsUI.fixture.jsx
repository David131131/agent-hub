// Offline renderer fixture. No preload, model, account, network, or install access.
import {createRoot} from 'react-dom/client';
import {AccountsView} from '../src/components/AccountsView';
import {SetupGuide} from '../src/components/SetupGuide';
import {AGENT_IDS} from '../src/shared/types';

const root=createRoot(document.getElementById('root'));
const events=[], delayed=[], flags={};
const all=type=>events.filter(e=>e.type===type);
const el=selector=>document.querySelector(selector);
const btn=text=>[...([...document.querySelectorAll('dialog[open]')].at(-1)||document).querySelectorAll('button')].find(b=>
  b.getClientRects().length && [b.ariaLabel,b.title,b.innerText.split("\n")[0],b.textContent.trim()].includes(text));
const field=label=>el('[aria-label="'+label+'"]');
const has=text=>document.body.innerText.includes(text);
const row=id=>el('#connection-'+id);
function change(label,value){
  const node=field(label);
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node),'value').set.call(node,value);
  node.dispatchEvent(new Event(node.tagName==='SELECT'?'change':'input',{bubbles:true}));
}

const config={enabledAgents:['claude','codex','codex@editor','kimi','dsh','gemini'],
  lead:'codex',reviewer:'claude',agents:Object.fromEntries(AGENT_IDS.map(id=>[id,{}]))};
const state=Object.fromEntries([...AGENT_IDS,'codex@editor'].map(id=>[id,{
  id, name:id, installed:id!=='kimi', auth:['dsh','kimi','gemini'].includes(id)?'missing':'ok',
  installCommand:'npm install -g HIDDEN', loginHint:'终端 HIDDEN', detail:'/private/HIDDEN',
  ...(id==='codex'?{pingTarget:id,pingPassed:true}:{}),
}]));
const settings={providers:{qwen:{model:'fixture-qwen',url:'https://maas.qianwenaiapi.com/compatible-mode/v1'}},
  api:{model:'fixture-api',url:'https://example.invalid/v1'},ollama:{port:11434,model:'fixture'},lmstudio:{port:1234}};
const meta={nodeRuntime:{source:'built-in'},hubHome:'/private/HIDDEN',projectsDir:'/private/HIDDEN'};
let statuses=structuredClone(Object.values(state)), dir='A', tab='cli', guide=false;
const refresh=async(ping,id)=>{
  events.push({type:'refresh',ping,id});
  statuses=Object.values(state).map(s=>s.disabled ? {...s,installed:false,auth:'missing'} : {...s});
  render();
};
function set(id,values){
  Object.assign(state[id],values);
  return refresh(false);
}
const client={
  async connectionAction(id,type,key){
    events.push({id,type});
    if(flags.fail===type)return {ok:false,message:'请在终端执行 HIDDEN /private/fake'};
    if(type==='install'&&id==='gemini')return {ok:false,message:'请按官方指南安装 Antigravity，完成后重新检测。'};
    if(type==='install')state[id].installed=true;
    if(type==='login'&&flags.hold) await new Promise(resolve=>delayed.push(resolve));
    if(type==='login'||type==='dshKey'){
      if(type==='dshKey'&&key!=='fixture-only')throw Error('invalid test key');
      state[id].auth=['dsh','kimi'].includes(id)?'unknown':'ok';
    }
    if(type==='enable'||type==='disable'){
      for(const item of Object.values(state).filter(s=>s.id.split('@')[0]===id)){
        item.disabled=type==='disable';
        delete item.pingPassed;
        delete item.pingTarget;
      }
    }
    return {ok:true,status:type==='inspect'?{...state[id]}:undefined};
  },
  async connectionProgress(id){
    return {message:'请在官方页面完成登录。',code:id==='kimi'?'DEMO-1234':undefined};
  },
  async getConnections(){return structuredClone(settings)},
  async testAgent(id,dir){
    events.push({type:'test',id,dir});
    if(flags.delayTest)await new Promise(resolve=>delayed.push(resolve));
    return {...state[id],disabled:false,auth:'ok',pingTarget:flags.wrong?'kimi':id,pingPassed:true,
      pingModel:settings.providers[id]?.model??(id==='compatible'?settings.api.model:undefined)};
  },
  async localAction(action){
    events.push({type:'local',action});
    const provider=action.provider;
    return {status:{provider,status:'online'},models:[{id:'fixture',name:'示例模型',provider,source:'local',
      availability:'available',dispatchAllowed:true,capabilities:{text:'supported'}}]};
  },
};
function render(){
  const activeClient=flags.legacy?legacy:client;
  const choose=next=>{tab=next;render()};
  const dismiss=()=>{guide=false;render()};
  const fallback=async id=>{events.push({type:'legacy',id});return {ok:true}};
  root.render(<div className="h-full flex text-ink">
    <aside className="shrink-0 bg-sidebar px-4 py-5 border-r border-line" style={{width:212}}>
      <strong className="text-sm">Agent Hub</strong>
      <div className="text-xs text-ink-muted mt-6 mb-2">当前项目</div>
      <div className="px-3 py-2 text-sm">记账助手</div>
      <div className="mt-4 bg-hover rounded-lg px-3 py-2 text-sm font-medium">模型与连接</div>
    </aside>
    <main className="min-w-0 flex-1 h-full">
      <AccountsView key={dir} client={activeClient} {...{meta,dir,config,statuses,tab,choose}}
        onInstall={fallback} onLogin={fallback} onDetect={refresh}
        onVerified={id=>events.push({id,type:'verified'})} onInvalidate={id=>events.push({id,type:'invalidate'})}
        onGuide={()=>{guide=true;render()}}/>
      {guide&&<SetupGuide key={dir} client={activeClient} enabled={config.enabledAgents} preferred="codex"
        {...{meta,dir,statuses,refresh,dismiss}} connections={next=>{guide=false;choose(next)}}
        finish={id=>{events.push({type:'finish',id});dismiss()}}/>}
    </main>
  </div>);
}
const legacy={...client,connectionAction:undefined};
Object.assign(window,{el,all,field,has,btn,change,row,flags,delayed,events,render,set,state,
  theme:name=>document.documentElement.dataset.theme=name,
  move:path=>{dir=path;render()},
});
render();
