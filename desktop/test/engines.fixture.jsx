// Offline fixture. No preload, provider calls or persistent configuration.
import { createRoot } from 'react-dom/client';
import { TeamPicker } from '../src/components/TeamPicker';
import { AGENT_IDS } from '../src/shared/types';

const root = createRoot(document.getElementById('root'));
const enabledAgents = ['claude','codex','kimi','qwen','ollama@工程师','compatible@文档'];
const defaults = {
  enabledAgents, lead: 'claude', reviewer: 'codex', compactContext: true, parallelWorkers: true,
  concurrency: 3, review: true, agents: { 'ollama@工程师': { model: 'forge-8b' }, 'compatible@文档': { model: 'scribe-12b' } },
};
const map = {
  claude: { kind: 'native' }, codex: { kind: 'native' },
  kimi: { kind: 'reserved', reason: '当前仅用于对话、规划和评审' },
  qwen: { kind: 'reserved', reason: '保留厂商引擎，当前仅支持只读任务' },
  ollama: { kind: 'candidate', model: 'other-model' },
  'ollama@工程师': { kind: 'candidate', model: 'forge-8b' },
  'compatible@文档': { kind: 'hub', model: 'scribe-12b' },
  'ollama@新成员': { kind: 'candidate', model: 'another-model' },
};
const statuses = AGENT_IDS.map(id => ({ id, installed: true, auth: 'ok' }));
const fixture = { busy: false, engines: structuredClone(map), team: structuredClone(defaults), calls: [], saves: [] };
function render() {
  const { team, engines, busy } = fixture;
  const effective = { ...team, agents: { ...Object.fromEntries(AGENT_IDS.map(id => [id, {}])), ...team.agents } };
  root.render(<TeamPicker statuses={statuses} snapshot={{ team, effective }} busy={busy}
    save={async value => {
      fixture.saves.push(value);
      fixture.team = value || structuredClone(defaults);
      render();
    }}
    engines={fixture.legacy ? undefined : engines}
    onHubEngine={fixture.legacy ? undefined : async (id, enabled) => {
      fixture.calls.push([id, enabled]);
      if (fixture.hold) await new Promise(done => { fixture.release = done; });
      if (fixture.reject) throw new Error('工具测试未通过，请检查模型。');
      if (fixture.cancel) return;
      engines[id] = { ...engines[id], kind: enabled ? 'hub' : 'candidate' };
      render();
      if (fixture.refreshing) await new Promise(done => { fixture.finishRefresh = done; });
    }}/>);
}
const el = q => document.querySelector(q);
const btn = text => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === text || b.ariaLabel === text);
const dialog = () => el('dialog');
const change = (selector, value) => {
  const node = el(selector);
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node),'value').set.call(node,value);
  node.dispatchEvent(new Event(node.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
};
const route = 'select[aria-label="前端优先成员"]';
const routable = id => !!el(route)?.querySelector('option[value="' + id + '"]:not(:disabled)');
const card = label => el('button[title="' + label + '"]');
const panel = () => el('section[aria-label="Hub 引擎"]');
Object.assign(window, { fixture, render, el, btn, dialog, change, route, routable, card, panel });
render();
