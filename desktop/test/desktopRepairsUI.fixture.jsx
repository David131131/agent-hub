// Render the real results page and trial UI with an offline, in-memory client.
import { createRoot } from 'react-dom/client';
import { DeliverablesView } from '../src/components/deliverables';

const root = createRoot(document.getElementById('root'));
const events = [];
const record = (name, details={}) => events.push({name, ...details});
const all = name => events.filter(e=>e.name===name);
let seq = 0;
let runtime;
const flags={};
const el = selector=>document.querySelector(selector);
const controls = selector=>[...(el('dialog[open]')||document).querySelectorAll(selector)];
const btn = text=>controls('button').find(x=>x.textContent.trim()===text||x.ariaLabel===text);
const has = text=>(el('dialog[open]')||document.body).innerText.includes(text);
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

const box = label=>controls('label').find(x=>x.textContent.includes(label))?.querySelector('input');
const steps = [
  {action:'window',state:'passed',actual:'已识别应用窗口',elapsedMs:71},
  {action:'tab',target:'账单',expected:'本月账单',state:'passed',actual:'已切换到账单',elapsedMs:86},
  {action:'search',expected:'测试账单',state:'failed',actual:'未显示匹配的明细',elapsedMs:327,shot:'demo-frame'},
  {action:'assert',expected:'总计',state:'skipped'},
];
const plans = steps.map(({action,target,expected})=>({action,target,expected}));
let report;
Object.assign(ipc, {
  listArtifacts: async()=>({items:[],warnings:[]}),
  desktopCheckPlan: async()=>plans,
  startDesktopCheck: async q=>{
    record('check',q);
    report={...q,id:'check-'+seq,phase:'failed',startedAt:Date.now()-600,endedAt:Date.now(),
      steps:steps.map(({shot,...step})=>({...step,...(q.capture && shot ? {shot} : {})})),message:'搜索未通过，后续检查已跳过。'};
    return structuredClone(report);
  },
  desktopCheckHistory: async ({dir})=>['passed','failed'].map((phase,i)=>({
    dir,id:'archive-'+i,phase,runId:'old-'+i,startedAt:Date.now()-30000-i*5000,
    message:'历史验收',capture:false,steps:steps.map(({shot,...s},n)=>i ? s : {...s,state:'passed',
      actual:n===2?'已显示匹配的明细':n===3?'已显示总计':s.actual}),
  })),
  desktopCheckStatus: async()=>report,
  controlDesktopCheck: async (id,command)=>record('unexpected',{id,command}),
});
function render(dir='/demo/Ledger',conversationId='current') {
  const runs=[{cwd:dir,conversationId,runId:'source-01',startedAt:new Date().toISOString(),goal:'账单筛选',outcome:'pending'}];
  root.render(<DeliverablesView dir={dir} conversationId={conversationId} runs={runs} initialRunId="source-01"
    client={ipc} assets={[]} agents={['claude','codex']} onReview={id=>record('review',{dir,id})}
    onFeedback={async draft=>record('draft',{dir,text:draft.text,attached:!!draft.attachment})} onPreview={()=>{}}/>);
}

let rows=[];
let offer;
const head='f81202d67ba8edb1';
function update(phase, status) {
  const r=rows[0];
  r.phase=phase;
  r.message=({ready:'修复候选已生成，请授权试运行并复验。',passed:'复验已结束，请审阅候选的改动。',
    stopped:flags.native?'已取消，未调用模型。':'本轮已停止。',checking:'正在检查修复后的独立窗口。'})[phase]||'';
  if(phase==='ready') Object.assign(r,{head:'d5a7e2190abf',candidateId:'fixed-02',canReview:true,
    files:['src/Ledger.tsx','src/filter.ts'],tokens:1830,calls:2,canReplay:true});
  if(status) {
    const n=r.partial?3:4;
    r.canReplay=phase==='passed';
    r.canReview=phase!=='checking';
    r.after={...r.before,phase:status,runId:r.candidateId,
      message:status==='manual'?'需要登录，请接管。':'',
      steps:r.before.steps.slice(0,n).map((s,i)=>({...s,elapsedMs:55+i*20,
        state:i<2||status==='passed'?'passed':i===2?'running':'pending',
        actual:i<2?s.actual:status==='passed'?(i===2?'已显示匹配的明细':'已显示总计'):'等待检查'}))};
  }
}
Object.assign(ipc,{
  prepareDesktopRepair:async q=>{
    record('prepare',q);
    if(flags.bad)throw Error('来源已变化，请重新验收');
    const mode=flags.mode || 'automatic';
    const preflight={mode,entry:'main.cjs',electronVersion:'36.4.0',dependencyCount:3,
      message:mode==='manual'?'原生模块无法复制到试运行目录。':mode==='stale'?'项目已切换版本。':'已核对入口、锁文件与依赖。'};
    if (mode==='manual') preflight.issues=['better-sqlite3 包含原生扩展','缺少依赖 decimal.js'];
    if(flags.long){
      preflight.entry='演示项目/应用目录/'.repeat(28)+'main.cjs';
      preflight.issues.push('依赖版本与锁文件不一致。'.repeat(50));
    }
    const result={preflight,token:'offer-'+all('prepare').length,sourceRunId:report.runId,sourceHead:head,
      remaining:flags.unknown?undefined:flags.empty?0:14,reason:flags.unknown?'预算设置无法读取':undefined,agents:[{id:'codex',label:'Codex',images:true},{id:'claude',label:'Claude Code',images:false}]};
    if(flags.expired) Object.assign(result,{token:'',sourceHead:'',reason:'该报告已失效，请重新验收。'});
    if(flags.hold){ flags.hold=false;await new Promise(resolve=>flags.ready=resolve); }
    else offer=result;
    return result;
  },
  startDesktopRepair:async q=>{
    record('start',q);
    if(q.token!==offer.token)throw Error('预检已失效');
    if(flags.noBudget)throw Error('确认期间预算已用完，未派发');
    if(flags.reject)throw Error('已取消确认，未调用模型');
    const r={dir:q.dir,conversationId:q.conversationId,id:'fix-'+seq,phase:'repairing',agent:q.agent,
      sourceHead:head,manualOnly:q.manualOnly,preflight:offer.preflight,before:{...report,steps:report.steps.map(({shot,...s})=>s)},selected:[2],startedAt:Date.now(),
      files:[],canReplay:false,canReview:false,message:'正在隔离副本中修复账单筛选。'};
    if(flags.native) Object.assign(r,{phase:'confirming',message:'等待系统确认修复范围'});
    rows.unshift(r);
    return structuredClone(r);
  },
  desktopRepairs:async q=>{
    record('list',q);
    const result=structuredClone(rows.filter(r=>r.dir===q.dir && r.conversationId===q.conversationId));
    if(flags.legacy) for(const r of result) {
      delete r.attempts; delete r.preflight; delete r.manualOnly;
    }
    if(flags.delay){flags.delay=false;await new Promise(res=>flags.release=res);}
    return result;
  },
  replayDesktopRepair:async (q,id,partial)=>{
    record('replay',{...q,id,partial});
    if(flags.block)throw Error('请先结束原试运行');
    rows[0].partial=partial;
    update('checking','running');
    return structuredClone(rows[0]);
  },
  controlDesktopRepair:async (q,id,command)=>{
    record('control',{...q,id,command});
    if(command==='clear'){rows=rows.filter(r=>r.id!==id);return;}
    if(command==='stop'){update('stopped');return;}
    update('checking',({pause:'paused',resume:'running',takeover:'manual'})[command]);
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

// Only the fixture advances the job. Every replay request still goes through the UI.
function candidateMode(mode) {
  const r=rows[0];
  r.preflight={mode,entry:'main.cjs',electronVersion:'36.4.0',dependencyCount:4,
    message:mode==='manual'?'候选新增了无法复制的本机依赖。':'候选依赖已核对。',
    issues:mode==='manual'?['ledger-native 包含原生扩展']:[]};
  r.message='已保留来源和新候选。';
}
function finish(stage) {
  const r=rows[0];
  const passed=stage==='pass';
  const phase=passed?'passed':stage==='cancelled'?'stopped':stage==='check'?'failed':'incomplete';
  const total=r.partial?3:4;
  const message=({preflight:'缺少 ledger-native',launch:'启动进程提前退出',window:'目标窗口被隐藏',
    cancelled:'已取消本次授权',check:'明细仍未刷新',pass:'本次范围内的检查已通过。'})[stage];
  update(phase,passed?'passed':undefined);
  if(!passed) r.after=undefined;
  Object.assign(r,{message,canReplay:true,canReview:true});
  const time=Date.now();
  r.attempts=[...(r.attempts||[]),{phase,stage:passed?'check':stage,partial:r.partial,
    passed:passed?total:0,total,startedAt:time-300,endedAt:time,message}].slice(-6);
}
Object.assign(window,{el,btn,all,box,has,flags,events,change,update,candidateMode,finish,render,ready:true});
render();
