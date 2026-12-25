import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { ProjectsView } from '../src/components/ProjectsView';

const root = createRoot(document.getElementById('root'));
const projects = ['alpha', 'beta'].map(name => ({ name, path: '/sample/' + name, runCount: 1 }));
const makeRuns = total => Array.from({ length: total }, (_, index) => ({
  runId: '20261225-150000-' + String(index).padStart(4, '0'),
  projectName: projects[index % 2].name,
  summary: '记录 #' + index,
  cwd: projects[index % 2].path,
  ok: true, startedAt: '2026-12-25T07:01:00.000Z', doneTasks: 1, totalTasks: 1, mode: 'worktree',
}));
let refreshes = 0;
const details = [];
const props = {
  projects, currentProject: projects[0], projectActivities: {}, sessions: {}, isElectron: true,
  onRefresh() {
    ++refreshes;
    return new Promise((resolve, reject) => { window.refresh = { resolve, reject }; });
  },
  onLoadRunDetail(id) {
    return new Promise((resolve, reject) => {
      details.push({ id, reject, finish: () => resolve({ meta: { runId: id }, plan: { summary: id }, logs: {} }) });
    });
  },
};
window.details = details;
window.refreshCount = () => refreshes;
window.mount = (total, opening) => {
  const runs = makeRuns(total);
  if (runs[2]) runs[2].previousProject = true;
  if (runs[4]) runs[4].unreadable = 'result.json';
  flushSync(() => root.render(<ProjectsView {...props} runs={runs} opening={opening} />));
};

const layout = () => document.querySelector('#root > div').scrollHeight;
const median = values => values.sort((a,b) => a - b)[Math.floor(values.length/2)];
function type(input, query) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, query);
  flushSync(() => input.dispatchEvent(new Event('input', { bubbles: true })));
  layout();
}
// Synthetic data only. Time React render through forced layout, excluding IPC, reads and paint.
window.measure = total => {
  const runs = makeRuns(total);
  const mount = [], query = [], clear = [];
  let rows;
  for (let i = 0; i <= 5; i++) {
    flushSync(() => root.render(null));
    const t = performance.now();
    flushSync(() => root.render(<ProjectsView {...props} runs={runs} />));
    layout();
    const ready = performance.now();
    const input = document.querySelector('input[type=search]');
    rows = document.querySelectorAll('section:nth-of-type(2) > div:last-child > button').length;
    const a = performance.now();
    type(input, 'alpha');
    const b = performance.now();
    if (document.querySelector('button[aria-label^="打开「"]')) throw Error('Search did not filter');
    type(input, '');
    const c = performance.now();
    if (!document.querySelector('button[aria-label^="打开「"]')) throw Error('Clear failed');
    if (i) { mount.push(ready-t); query.push(b-a); clear.push(c-b); }
  }
  return { total, rows, mount: median(mount), query: median(query), clear: median(clear) };
};
