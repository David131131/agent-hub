// Real React dialogs and native PageView. Only service decisions and check results are simulated.
import { createRoot } from 'react-dom/client';
import { RuntimeConsole } from '../src/components/runtime/RuntimeConsole';
import { ProjectPreviewDialog } from '../src/components/ProjectPreview';
import { BrowserReport } from '../src/components/checks';

const root = createRoot(document.getElementById('root'));
const source = { dir: '/fixture', runId: 'review-17' };
const status = { id: 'server-1', phase: 'running', kind: 'vite', logs: ['ready'], web: true, port: 5173 };
const events = [];
let sequence = 0;
const event = (action, values = {}) => events.push({ action, ...values });
const all = action => events.filter(e => e.action === action);
const flags = {};
const initialSteps = [
  { kind: 'page', state: 'passed', title: '打开项目首页', detail: '已显示页面内容' },
  { kind: 'visual', state: 'passed', title: '检查页面布局', device: 'desktop', scheme: 'light' },
  { kind: 'function', state: 'running', title: '筛选待办事项', detail: '等待列表更新', device: 'phone', scheme: 'dark' },
];
function finished(id, runId) {
  return {
    id, runId, startedAt: 1000, endedAt: 5400, title: '清单 · 首页', rounds: 0, phase: 'failed',
    steps: [
      { ...initialSteps[0], device:'desktop', scheme:'light', shot:'desktop-1' },
      initialSteps[1],
      { ...initialSteps[2], state: 'failed', detail: '选择「待办」后仍显示已完成项目。', shot: 'phone-1' },
      { kind: 'console', state: 'attention', title: '页面警告', detail: 'a'.repeat(1200), shot: 'missing' },
      { kind: 'model', state: 'skipped', title: '模型视觉分析', detail: '未授权' },
    ],
  };
}

let report;
let token;
let mode;
const open = async request => {
  token = request.token;
  event('page', request);
  await window.preview.open(request);
};
const client = window.agentHub = {
  detectRuntime: async () => [{ title: 'Vite', kind: 'vite', entry: 'index.html', fingerprint: 'entry', web: true }],
  startRuntime: async () => status,
  stopRuntime: async id => { event('stopRuntime', { id }); },
  getRuntimeStatus: async () => status,
  showRuntime: async (id, key, bounds) => {
    event('runtime', { id, key });
    await open({ token: key, bounds, ...source, name: 'index.html', interactive: true });
  },
  projectPreviews: async () => ({
    electron: false, limited: false,
    dev: mode === 'dev' ? { framework: 'Vite', command: 'vite' } : undefined,
    entries: ['index.html', 'details.html'].map(name => ({ name, type: 'text/html', modified: 1, size: 300 })),
  }),
  openPage: open,
  startDevPage: req => open({ ...req, name: 'index.html', interactive: true }),
  onPageExit: callback => { window.exitPage = callback; return () => { window.exitPage = undefined; }; },
  resizePage: window.preview.resize,
  closePage: async key => { event('close', { key }); await window.preview.close(key); },
  capturePage: window.preview.capture,
  startBrowserCheck: async request => {
    event('start', request);
    if (flags.reject) throw Error('页面已切换');
    const next = report = { id: 'check-' + ++sequence, runId: request.runId, title: '清单 · 首页',
      startedAt: 1000, rounds: 0, phase: flags.confirm ? 'confirming' : 'running', steps: flags.confirm ? [] : initialSteps };
    if (flags.wait) await new Promise(resolve => { window.releaseStart = resolve; });
    return next;
  },
  browserCheckStatus: async id => {
    const previous = report;
    event('poll', { id });
    if (flags.pollError) throw Error('尚未同步');
    if (flags.confirm) return report = { ...report, phase: 'running', steps: initialSteps };
    if (flags.delayPoll) await new Promise(resolve => { window.releasePoll = resolve; });
    if (flags.finish) return finished(id, previous.runId);
    return previous;
  },
  controlBrowserCheck: async (id, command) => {
    event('command', { id, command });
    if (flags.controlError) throw Error('请稍后再试');
    const phase = { pause: 'paused', takeover: 'manual', resume: 'running', stop: 'stopped' }[command];
    return report = { ...report, phase };
  },
  browserCheckShot: async (id, shot) => {
    event('shot', { id, shot });
    if (shot === 'missing') throw Error('证据已清理');
    return window.preview.capture(token);
  },
  latestBrowserCheck: async query => {
    event('latest', query);
    if (flags.noReport) return;
    return finished('saved', flags.wrongRun ? 'other' : query.runId);
  },
};
const close = () => root.render(null);
const onFeedback = async ({ text, attachment }) => {
  if (flags.failedDraft) throw Error('草稿暂时不可写');
  event('draft', { text, attached: attachment?.type, size: attachment?.size });
};
function render(view, theme = 'light') {
  document.documentElement.dataset.theme = theme;
  mode = view;
  events.length = 0;
  for (const key of Object.keys(flags)) delete flags[key];
  const common = { onFeedback, close };
  if (view === 'runtime') root.render(<RuntimeConsole {...common} source={source} client={client}/>);
  else if (view === 'history') root.render(<div style={{ margin: 24, maxWidth: 544 }}>
    <BrowserReport client={client} source={source} onFeedback={onFeedback}/></div>);
  else root.render(<ProjectPreviewDialog {...common} key={view} dir={source.dir} title="今日清单" cid="demo" artifacts={[]}
    onAttach={() => {}}/>);
}
const el = selector => document.querySelector(selector);
const btn = text => [...document.querySelectorAll('button')].find(n => n.textContent.trim() === text || n.ariaLabel === text);
const click = text => {
  const button = btn(text);
  if (!button || button.disabled) throw Error('Unavailable button: ' + text);
  button.click();
};
const has = text => document.body.innerText.includes(text);
Object.assign(window, { all, flags, render, el, btn, click, has, unmount: close });
