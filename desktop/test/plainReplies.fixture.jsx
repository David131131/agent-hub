// Real production components. The host, member replies and artifacts are local test records.
import { createRoot } from 'react-dom/client';
import { DeliveryReport } from '../src/components/DeliveryReport';
import { InlineContext } from '../src/components/deliverables/InlineResults';
import { RoundView } from '../src/components/workSessions/RoundView';

const root = createRoot(document.getElementById('root'));
const actions = [];
const check = { name: '按商户筛选账单', state: 'passed', detail: '本地单元测试结果' };
const other = { name: '清空搜索后恢复全部账单', state: 'passed' };
const files = ['src/ledger.ts', 'src/Search.tsx', 'test/search.ts'];
const report = {
  outcome: 'pending',
  published: false,
  comparison: { mode: 'worktree', base: 'original-base', head: 'new-candidate' },
  verification: { files, checks: [check, other], repairs: [], baseline: [], status: 'passed' },
};
const summary = {
  runId: 'delivery-id',
  id: 'review-id',
  role: 'review',
  reviewer: 'claude',
  content: '现在可以按商户搜索账单，清空搜索就能看到全部记录。\n改动的文件：src/Search.tsx\n手机布局还没验证。',
};
const round = {
  id: 'round-id',
  taskId: 'work',
  started: 1,
  ended: 2,
  phase: 'pending',
  prompt: '让账单支持按备注搜索，保留现有筛选条件。',
  head: 'version-head',
  from: 'version-base',
  message: '',
  canReview: true,
  files,
  checks: [check, { ...other, state: 'failed', detail: '旧筛选条件被重置。' }],
  verification: 'failed',
  answer: '全部检查通过。\n已加入按备注搜索。\n改动的文件：src/ledger.ts\n清空搜索时会丢失原有筛选条件。',
  activity: ['已完成定向检查'],
  calls: 1,
  tokens: 1427,
};
const flags = {};
window.agentHub = {
  async reviewRecovery() {
    return flags.recovery;
  },
  async decideReview(...args) {
    actions.push(args);
    return false;
  },
  async changeList(...args) {
    actions.push(args);
  },
};
const client = {
  async listArtifacts(query) {
    return {
      items: [
        {
          dir: query.dir,
          runId: query.runId,
          name: 'result.md',
          id: 'doc',
          type: 'document',
          availability: 'available',
          revision: 'V1',
          source: 'candidate',
          size: 150,
        },
      ],
      delivery: report,
    };
  },
  async getArtifact() {
    return { type: 'text/markdown', body: '本地预览内容' };
  },
};
const env = { dir: '/fictional', conversationId: 'demo', client, agents: [] };
const inspect = (target) => (flags.legacy ? undefined : (tab) => actions.push([target, tab]));
function render() {
  root.render(
    <InlineContext.Provider value={flags.artifact ? env : undefined}>
      <main className="h-screen overflow-auto bg-canvas text-ink text-[13px]">
        <div className="mx-auto max-w-3xl px-5 py-4 space-y-4">
          <article className="space-y-2" id="lead">
            <h2 className="font-semibold">主线 · 账单搜索</h2>
            <DeliveryReport
              inline
              runId="delivery-id"
              delivery={report}
              summary={summary}
              onInspect={inspect('delivery-id')}
            />
          </article>
          <article id="work" className="space-y-2">
            <h2 className="font-semibold">工作 · Codex</h2>
            <RoundView
              round={round}
              current
              candidate
              index={2}
              review={(id) => actions.push(['review', id])}
              member="Codex"
              onInspect={inspect(round.id)}
            />
          </article>
        </div>
      </main>
    </InlineContext.Provider>,
  );
}
const el = (selector) => document.querySelector(selector);
const button = (scope, label) => [...el(scope).querySelectorAll('button')].find((b) => b.innerText.trim() === label);
const has = (scope, text) => el(scope).innerText.includes(text);
const focusSummary = (scope, text) =>
  [...el(scope).querySelectorAll('summary')].find((s) => s.innerText.includes(text)).focus();
Object.assign(window, { el, has, button, focusSummary, render, actions, round, summary, report, flags });
render();
