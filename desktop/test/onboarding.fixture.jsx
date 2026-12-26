import { useState } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { ChatView } from '../src/components/ChatView';
import { NewProjectModal } from '../src/components/NewProjectModal';
import { createMockClient } from '../src/services/mockClient';

const base = (await createMockClient().getConfig()).effective;
const root = createRoot(document.getElementById('root'));
const noop = () => {};
const statuses = ['codex', 'claude', 'qwen', 'ollama', 'gemini'].map(id =>
  ({ id, installed: id !== 'gemini', auth: id === 'gemini' ? 'missing' : 'ok' }));
const plan = {
  summary: '制作个人作品集首页',
  goal: '让访客了解我的作品和联系方式',
  tasks: [
    {id:'page', title:'搭建首页', type:'frontend', instructions:'创建 index.html，参考 https://example.org/demo.js。', dependsOn:[]},
    {id:'style', title:'适配手机', type:'design', instructions:'更新 index.html 和 styles/site.css', dependsOn:['page']},
  ],
};

let revision = 0;
function Chat({ options }) {
  const [input, setInput] = useState(options.input ?? '');
  const [overrides, setOverrides] = useState({});
  const enabledAgents = options.team ?? ['codex'];
  const config = { ...base, enabledAgents, lead: enabledAgents[0], review: false, workMode: options.workMode };
  const messages = options.plan ? [{
    id:'plan', role:'lead', content:'', timestamp:Date.now(), overrides,
    plan: options.blank ? { ...plan, tasks: [{ ...plan.tasks[0], instructions:'设计页面布局' }] } : plan,
  }] : options.waiting ? [{ id:'q',role:'user',content:'核对方案',demandId:'d',
    timestamp:options.stamp ?? new Date(Date.now()-125000).toISOString() }] : [];
  return <main style={{width: 'min(100%, 540px)', height:'100vh', margin:'auto'}}>
    <ChatView config={config} statuses={options.statuses ?? statuses} catalogs={[]} leadReady
      signals={options.signals} planIsolation={options.isolation} input={input} setInput={setInput}
      conversation={{ id:'1', title:'个人作品集', busy:false, canCreate:true, list:async()=>[], select:noop, create:noop, rename:noop }}
      messages={messages} liveTasks={[]} isThinking={!!options.waiting} isRunning={false} meetingEnabled={false}
      onToggleMeeting={noop} onUpdateAgent={noop} dir="/demo" setMedia={noop}
      draft={{mode:'chat', files:[], agent:config.lead}} onSend={window.dispatch}
      onDirect={options.full ? window.dispatch : undefined} onExecutePlan={window.dispatch}
      onAssign={(_, id, agent)=>setOverrides({ ...overrides, [id]:agent })}
      onRevisePlan={noop} onCancelPlan={noop} onOpenBoard={noop} onOpenAccounts={noop} onLocated={noop} />
  </main>;
}

window.showCase = (options = {}, reuse = false) => {
  if (!reuse) {
    revision++;
    window.calls = [];
    window.dispatch = async (...args) => { window.calls.push(args); };
    window.closedModal = false;
  }
  flushSync(() => root.render(options.modal ?
    <NewProjectModal key={revision} open={!options.closed} statuses={options.statuses ?? statuses}
      verifiedAgent={options.verified} gitAvailable={options.git} onClose={()=>{window.closedModal=true}}
      onPickFolder={async()=>'/demo/imported'} onManageAgents={()=>{window.managed=true}}
      onSubmit={async (input, team)=>{
        window.calls.push({input, team});
        if (options.slow) await new Promise(resolve => { window.finish = resolve; });
        if (options.error) throw Error('同名项目已存在 /demo/other');
        if (options.partial && window.calls.length === 1) {
          return { createdDir:'/demo/已创建的项目', message:'Git 初始化失败' };
        }
      }} /> :
    <Chat key={revision} options={options} />));
};

window.el = selector => document.querySelector(selector);
window.btn = text => [...document.querySelectorAll('button')].find(b => b.innerText.trim() === text);
window.fill = (selector, value) => {
  const field = el(selector);
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value').set.call(field, value);
  field.dispatchEvent(new Event('input', { bubbles: true }));
};
