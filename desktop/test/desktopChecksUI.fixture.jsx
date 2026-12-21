// Real RuntimeConsole with an in-memory IPC fixture. No external process or model is started.
import { createRoot } from 'react-dom/client';
import { RuntimeConsole } from '../src/components/runtime/RuntimeConsole';

const root = createRoot(document.getElementById('root'));
const events = [];
const record = (name, details={}) => events.push({name, ...details});
const all = name => events.filter(e=>e.name===name);
let seq = 0;
let runtime;
const flags={};
const el = selector=>document.querySelector(selector);
const btn = text=>[...document.querySelectorAll('button')].find(x=>x.textContent.trim()===text||x.ariaLabel===text);
const has = text=>document.body.innerText.includes(text);
function change(label,value) {
  const node=el('[aria-label="'+label+'"]');
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node),'value').set.call(node,value);
  node.dispatchEvent(new Event(node.tagName==='SELECT'?'change':'input',{bubbles:true}));
}
const ipc = {
  detectRuntime: async()=>[{kind:'electron', title:'每日账本',entry:'main.cjs',web:false,fingerprint:'ledger',details:['本地离线演示项目']}],
  startRuntime: async query=>{
    record('launch',query);
    return runtime={id:'instance-'+(++seq),kind:'electron',phase:'running',web:false,window:query.desktop ? flags.window || 'ready' : 'manual',command:'electron .',logs:['应用进程已启动','日常账本 · 演示数据']};
  },
  stopRuntime:async id=>{record('quit',{id});},
  getRuntimeStatus:async ()=>({...runtime,window:flags.window || runtime.window,phase:flags.exited?'exited':'running'}),
};
const close=()=>root.render(null);
const onFeedback=async draft=>{
  if(flags.draftError) throw Error('请切回对话模式');
  record('draft',{text:draft.text,type:draft.attachment?.type,size:draft.attachment?.size});
};

const box = text => [...document.querySelectorAll('label')].find(x=>x.textContent.includes(text))?.querySelector('input');
const saved = new Map();
let check;
let nextId=0;
const plans = [{action:'window'},{action:'tab',target:'交易明细',expected:'全部交易'},{action:'search',expected:'测试账单'}];
const previous = {
  id:'history',runtimeId:'old',dir:'/demo',runId:'A',capture:false,
  startedAt:Date.now()-300000,endedAt:Date.now()-299000,phase:'failed',message:'上次未找到搜索结果',
  steps:plans.map((s,i)=>({...s,state:i===2?'failed':'passed',actual:i===2?'没有匹配项':'已确认',elapsedMs:100})),
};
function update(phase) {
  check = {...check,phase,
    message: phase==='stopped' && flags.confirm ? '已取消，未执行验收。' : phase==='manual' ? '遇到登录页，需要你接管。' : phase==='failed' ? '搜索结果不符，请核对预期文字。'
      : phase==='paused' ? '操作已暂停。' : phase==='passed' ? '已核对全部步骤。' : '',
    steps:check.steps.map((s,i,steps)=>{
      const last = i===steps.length-1;
      const state = flags.confirm ? (phase==='stopped' ? 'skipped' : 'pending') : !last || phase==='passed' ? 'passed' : phase==='failed' ? 'failed' : phase==='manual' ? 'attention'
        : phase==='stopped' ? 'skipped' : 'running';
      return {...s,state,actual:state==='failed'?'未显示「测试账单」':state==='attention'?'等待登录':
        state==='passed'?['窗口已响应','已显示全部交易','找到匹配的账单'][i]:'等待处理',
        shot: (check.capture && state==='failed') ? 'evidence' : undefined,elapsedMs:24+i*27};
    })};
  return structuredClone(check);
}
Object.assign(ipc,{
  desktopCheckPlan:async ({dir},steps)=>{
    if(steps){record('save',{dir,steps});saved.set(dir,steps);}
    return structuredClone(saved.get(dir)||[]);
  },
  desktopCheckHistory:async ({dir})=>dir==='/demo'?[previous]:[],
  startDesktopCheck:async q=>{
    record('start',q);
    if(flags.deny) throw Error('已拒绝桌面验收授权');
    check = {...q,id:'audit-'+(++nextId),startedAt:Date.now()};
    const result=update(flags.confirm ? 'confirming' : 'running');
    if(flags.hold) await new Promise(r=>flags.release=r);
    return result;
  },
  desktopCheckStatus:async id=>{
    record('status',{id});
    const result=structuredClone(check);
    if(flags.delayPoll) await new Promise(r=>flags.unblock=r);
    return result;
  },
  controlDesktopCheck:async (id,command)=>{
    record('control',{id,command});
    if(flags.pauseError && command==='pause') throw Error('暂停请求失败，请重试');
    return update(({takeover:'manual',pause:'paused',resume:'running',stop:'stopped'})[command]);
  },
  desktopCheckShot:async (id,shot)=>{
    record('shot',{id,shot});
    const canvas=document.createElement('canvas');
    canvas.width=180;canvas.height=58;
    const ctx=canvas.getContext('2d');
    ctx.fillStyle='#eef3f7';ctx.fillRect(0,0,180,58);
    ctx.fillStyle='#334454';ctx.font='14px system-ui';ctx.fillText('没有匹配的账单',30,35);
    return new Uint8Array(await (await new Promise(r=>canvas.toBlob(r))).arrayBuffer());
  },
});
function render(dir='/demo',runId='B') {
  root.render(<RuntimeConsole source={{dir,runId}} close={close} client={ipc} onFeedback={onFeedback}/>);
}
Object.assign(window,{el,btn,all,box,has,flags,events,change,update,render,ready:true});
render();
