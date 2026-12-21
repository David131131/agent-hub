import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from '../src/App';
import { createMockClient } from '../src/services/mockClient';
import { emptyWorkspace } from '../src/shared/workspace';
import type { HubClient } from '../src/shared/client';
import type { NotificationTarget } from '../src/shared/notifications';
import type { DesktopStatus, ProgressUpdate } from '../src/shared/desktop';
import { describeConversation } from '../src/shared/conversations';
import type { LiveTaskRecord, WorkspaceState, WorkspaceUpdate, HelpResponse } from '../src/shared/types';
import type { Card } from '../src/components/assistance/displayState';

const client = createMockClient();
const projects = await client.listProjects();
const [home, other] = projects.map((p) => p.path);
const runId = '20261220-123456-abcd';
const tasks: LiveTaskRecord[] = [
  ['claude', 'copy', '确定作品集首页的叙事风格', 'writing', 'running'],
  ['codex', 'api', '实现作品数据接口与缓存', 'backend', 'running'],
  ['gemini', 'assets', '整理项目封面与案例资料', 'design', 'running'],
  ['dsh', 'review', '核对接口返回字段', 'testing', 'queued'],
  ['codex', 'setup', '初始化页面框架', 'frontend', 'done'],
].map(([agent, id, title, type, status]) => ({
  agent,
  task: { id, title, type, instructions: title, dependsOn: id === 'review' ? ['api'] : [] },
  waveIndex: id === 'review' ? 1 : 0,
  reason: 'routing',
  status,
  startedAt: Date.now() - 42000,
  lastOutputAt: Date.now(),
  output: '',
  filesChanged: [],
})) as LiveTaskRecord[];
const questions: Card['query'][] = [
  {
    kind: 'choice',
    question: '作品集首页以哪种方式介绍你？',
    reason: '首屏标题和项目排序需要统一风格。',
    completed: '已整理 6 个案例，并提取每个项目的主要成果。',
    nextStep: '根据你的选择撰写首页文案，交给设计成员排版。',
    options: ['先介绍我，再展示代表作品', '直接展示作品，个人介绍放在页尾', '用时间线讲述创作经历'],
  },
  {
    kind: 'github',
    question: '请登录 GitHub，核对当前仓库的访问权限。',
    summary: '接口测试已通过，正在确认远端仓库状态。',
  },
  { kind: 'input', question: '请补充代表项目的资料。', summary: '可以粘贴描述，或附上一份案例清单。' },
  {
    kind: 'choice',
    question: '需要覆盖哪些界面？',
    multiple: true,
    options: ['桌面布局', '手机布局', '浅色与深色主题'],
  },
];
const cards: Card[] = questions.map((query, index) => ({
  id: 'q' + index,
  stableId: 's' + index,
  created: Date.now() - 86000,
  phase: 'waiting',
  runId,
  query,
  participants: [{ agent: tasks[index].agent, title: tasks[index].task.title, taskId: tasks[index].task.id }],
  ...(index === 1 ? { repo: 'example/portfolio', autoVerify: false } : {}),
}));
const stamp = new Date().toISOString();
const history = {
  role: 'system' as const,
  id: 'h',
  content: '协助 · 页面语言 · 已选择中文',
  timestamp: stamp,
  assistance: {
    requestId: 'old',
    stableId: 'old',
    kind: 'choice' as const,
    question: '页面默认使用哪种语言？',
    participants: cards[0].participants,
    decision: '简体中文',
    result: '已应用到页面模板',
    outcome: 'answered' as const,
    resolvedAt: Date.now(),
  },
};
const state: WorkspaceState = {
  ...emptyWorkspace(home),
  conversationId: 'portfolio',
  conversationTitle: '搭建个人作品集',
  revision: 1,
  activity: 'running',
  runMode: 'worktree',
  runId,
  runTitle: '个人作品集 · 首页与项目展示',
  jobId: 'job',
  jobStartedAt: Date.now() - 112000,
  liveTasks: tasks,
  requests: [cards[0], cards[2]],
  messages: [
    { id: 'u', role: 'user', content: '帮我把作品集做成一个简洁的网站，突出最近的项目。', timestamp: stamp },
    {
      id: 'lead',
      role: 'lead',
      agent: 'claude',
      content: '我会先整理项目素材和文案，同时搭建页面和数据接口。最后一起核对展示效果。',
      timestamp: stamp,
    },
    history,
  ],
};
const all: Record<string, WorkspaceState> = {
  [home]: state,
  [other]: { ...emptyWorkspace(other), conversationId: 'notes' },
};
const listeners = new Set<(update: WorkspaceUpdate) => void>();
const notifications = new Set<() => void>();
const progressListeners = new Set<(update: ProgressUpdate) => void>();
let notification: NotificationTarget | { action: 'new-task' } | undefined;
const resets:string[]=[];
const statusListeners=new Set<(status:DesktopStatus)=>void>();
let status: DesktopStatus={launchSupported:true,launch:false,claude:false,diagnostics:[],quiet:[]};
function publish(patch:Partial<DesktopStatus>) {
  status={...status,...patch};
  statusListeners.forEach(cb=>cb(status));
}
const sent: HelpResponse[] = [];
let reject = false;
const changes: string[] = [];
function update(
  patch: Partial<Omit<WorkspaceState, 'requests'>> & { requests?: Card[] },
  dir = home,
  reason: WorkspaceUpdate['reason'] = 'change',
) {
  const ws = (all[dir] = { ...all[dir], ...patch, revision: all[dir].revision + 1 });
  listeners.forEach((cb) => cb({ state: ws, reason }));
}
function requests(items: Card[]) {
  update({ requests: items }, home, 'assistance');
}
function recover(legacy = false) {
  update({
    activity: 'idle',
    jobId: undefined,
    requests: [cards[0], cards[2]].map((c) => ({
      ...c,
      phase: 'interrupted',
      recovery: legacy
        ? undefined
        : { scope: 'run', taskIds: ['copy', 'assets'], requestIds: ['q0', 'q2'], canResume: true },
    })),
  });
}
const api: HubClient = {
  ...client,
  async getQuotas(force,dir) {
    const quotas=await client.getQuotas(force,dir);
    return quotas.map(q=>q.id==='claude'&&!status.claude
      ? {...q,available:false,buckets:[],note:'查询已关闭 · 在账号页开启'} : q);
  },
  async desktop(command){
    if(command==='enableClaude'||command==='disableClaude')publish({claude:command==='enableClaude'});
    if(command==='launchOn'||command==='launchOff')publish({launch:command==='launchOn'});
    if(command==='acknowledge')publish({problem:undefined});
    return status;
  },
  onDesktopStatus(cb){
    statusListeners.add(cb);
    return ()=>statusListeners.delete(cb);
  },
  async openProject(dir) {
    const res = await client.openProject(dir);
    return { ...res, workspace: all[dir] ?? res.workspace };
  },
  async getOpenWorkspaces() {
    return Object.values(all);
  },
  onWorkspace(cb) {
    listeners.add(cb);
    return () => listeners.delete(cb);
  },
  onProgress(cb) {
    progressListeners.add(cb);
    return () => progressListeners.delete(cb);
  },
  async listConversations(dir, query) {
    const row = describeConversation(all[dir], query ?? '');
    return row ? [row] : [];
  },
  onNotification(cb) {
    notifications.add(cb);
    return () => notifications.delete(cb);
  },
  async takeNotification() {
    const dest = notification;
    notification = undefined;
    return dest;
  },
  async workspaceAction(dir, action) {
    if(action.type==='reset'){
      resets.push(dir);
      update({conversationId:'new',messages:[],requests:[]},dir);
    }
    if (action.type === 'switch-conversation') {
      changes.push(action.id);
      update({ conversationId: action.id, requests: [cards[3], cards[2]] }, dir);
    }
  },
  async respond(dir, cid, input) {
    if (all[dir]?.conversationId !== cid || !all[dir].requests?.some((c) => c.id === input.id))
      throw Error('请求已失效');
    sent.push(input);
    await new Promise((resolve) => setTimeout(resolve, 80));
    if (reject) {
      reject = false;
      throw Error('未找到检查点，请检查保留的文件。');
    }
    const action = String(input.action);
    if (action === 'watch' || action === 'unwatch')
      update(
        { requests: all[dir].requests?.map((c) => (c.id === input.id ? { ...c, autoVerify: action === 'watch' } : c)) },
        dir,
      );
    else if (action === 'verify') {
      update({ requests: [{ ...cards[1], phase: 'checking' }] }, dir);
      await new Promise((resolve) => setTimeout(resolve, 240));
      update(
        {
          requests: [
            {
              ...cards[1],
              verification: {
                status: 'failed',
                message: '当前账号没有该仓库的写入权限。请切换账号后重试。',
                retryable: true,
              },
            },
          ],
        },
        dir,
      );
    } else if (action === 'resume') {
      update({ requests: [], activity: 'running' }, dir);
      await new Promise((resolve) => setTimeout(resolve, 60));
      update({ requests: [{ ...cards[0], id: 'new' }] }, dir);
    } else {
      const pending: Card[] = all[dir].requests ?? [];
      const current = pending.find((c) => c.id === input.id)!;
      const remaining = pending.filter((c) => {
        if (action === 'dismiss' && !current.recovery) return c.phase !== 'interrupted';
        if (action === 'dismissAll') return c.phase !== 'interrupted' || c.runId !== current.runId;
        return c.id !== input.id;
      });
      update({ requests: remaining }, dir);
    }
  },
};
if (location.search === '?setup=1' || location.search === '?setup=cloud') {
  api.getMeta = async () => ({ ...(await client.getMeta()), mode: 'electron' });
  api.testAgent = async (id) => ({
    ...(await client.detectAgents()).find((s) => s.id === id)!, pingPassed: true, pingTarget: id,
  });
}
if (location.search === '?setup=cloud') {
  api.listProjects = async () => [];
  api.getOpenWorkspaces = async () => [];
  api.getConnections = async () => ({
    ollama: { port: 11434 }, lmstudio: { port: 1234 }, api: undefined,
    providers: { qwen: { url: 'https://maas.qianwenaiapi.com/compatible-mode/v1', model: 'qwen-demo' } },
  });
  api.testAgent = async (id) => {
    if (id !== 'qwen') throw Error('Unexpected test target');
    return { ...(await client.detectAgents())[0]!, id, name:'Qwen', auth: 'ok', pingPassed: true, pingTarget: id, pingModel: 'qwen-demo' };
  };
}
// Simulate release notifications without contacting GitHub or downloading software.
if (new URLSearchParams(location.search).has('updates')) {
  let state: import('../src/shared/updates').UpdateState = {current:'0.8.1', phase:'current', latest:'0.8.1'};
  const listeners = new Set<(s: typeof state) => void>();
  const calls: string[] = [];
  localStorage.setItem('hub.autoCheckUpdates', 'off');
  api.onUpdateState = fn => { listeners.add(fn); return () => listeners.delete(fn); };
  api.appUpdate = async action => { calls.push(action); return state; };
  Object.assign(window, { updateCalls: calls, release(patch: Partial<typeof state>) {
    state = { current:'0.8.1', latest:'0.8.2', phase:'available', ...patch };
    for (const fn of listeners) fn(state);
  }});
}
window.agentHub = api;
Object.assign(window, {
  demo: {
    cards,
    tasks,
    state,
    all,
    home,
    other,
    sent,
    resets,
    status:()=>status,
    menu:(value:NotificationTarget|{action:'new-task'})=>{
      notification=value;
      notifications.forEach(fn=>fn());
    },
    problem:()=>{
      const problem={issue:'unexpected' as const,at:Date.now(),active:1};
      publish({problem,diagnostics:[problem]});
    },
    quiet:()=>{
      const since=Date.now()-310000;
      update({liveTasks:all[home].liveTasks.map(t=>t.task.id==='api'?{...t,startedAt:since-30000,lastOutputAt:since}:t),
        jobStartedAt:since-35000});
      publish({quiet:[{path:home,conversationId:state.conversationId,runId,taskId:'api',since}]});
    },
    progress(dir: string) {
      const current = all[dir];
      all[dir] = { ...current, revision: current.revision + 1 };
      const { messages, ...progress } = all[dir];
      progressListeners.forEach(fn => fn(progress));
    },
    longChat: () => update({
      messages: Array.from({ length: 3000 }, (_, i) => i === 35
        ? { id: 'm35', content: '旧版预算核对', role: 'lead', agent: 'claude', costUsd: 0.017, timestamp: stamp }
        : { id: 'm' + i, content: '消息 ' + i, role: 'user', timestamp: stamp }),
    }, other),
    changes,
    update,
    requests,
    recover,
    reject: () => {
      reject = true;
    },
    notify: (path: string, conversationId: string, requestId: string) => {
      notification = { path, conversationId, requestId, tab: 'chat' };
      notifications.forEach((fn) => fn());
    },
  },
});
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
