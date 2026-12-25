// The two real editors share a work channel. No preload, filesystem, CLI or model calls.
import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import { CandidateReview } from '../src/components/workSessions/CandidateReview';
import { TopicView } from '../src/components/consultations/TopicView';
import { useWorkDrafts } from '../src/components/workSessions/useWorkDrafts';
import { useWorkState } from '../src/components/workSessions/useWorkState';
import { useConsultations } from '../src/components/consultations/useConsultations';
import { useDrafts } from '../src/components/consultations/useDrafts';
import { appendSelection, reviewDestination } from '../src/shared/reviewTransfer';

const el = (s) => document.querySelector(s);
const field = (label) => el('[aria-label="' + label + '"]');
const has = (text) => document.body.innerText.includes(text);
const btn = (text) =>
  [...(el('dialog[open]') || document).querySelectorAll('button')].find(
    (b) => b.getClientRects().length && [b.innerText.trim(), b.ariaLabel].includes(text),
  );
const set = (label, value) => {
  const node = field(label);
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node), 'value').set.call(node, value);
  node.dispatchEvent(new Event(node.nodeName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
};
const chosen = '跨月退款可能算在消费月。';
const full = '退款月份需要核对。' + chosen + '建议分别验证跨月和跨年两种情况。';
const editor = { id: 'codex', fingerprint: 'worker', label: 'Codex', engine: 'native', resume: 'native' };
const reviewer = {
  id: 'gemini',
  name: 'Gemini',
  fingerprint: 'reviewer',
  engine: 'native',
  continuation: 'native',
  images: true,
};
const round = {
  id: 'candidate',
  head: '12345abcde987',
  files: ['ledger.ts'],
  checks: [],
  ended: 2,
  canReview: true,
  phase: 'pending',
};
const session = {
  id: 'source',
  title: '月报',
  member: editor,
  draft: '旧草稿',
  candidateId: round.id,
  rounds: [round],
};
const state = {
  projectKey: 'project',
  revision: 1,
  members: [editor],
  sessions: [{ ...session, id: 'same-title' }, session],
};
const topic = {
  id: 'opinion',
  title: '跨月退款的计算方式',
  member: reviewer,
  phase: 'idle',
  draft: '',
  messages: [],
  calls: 0,
};
const consult = { projectKey: state.projectKey, topics: [topic], members: [reviewer], revision: 1 };
const actions = [],
  flags = {};
const all = (type) => actions.filter((a) => a.type === type);
let updateWork = () => {},
  updateTopics = () => {};
const dir = '/offline/monthly';
function refresh() {
  state.revision++;
  consult.revision++;
  updateWork(dir);
  updateTopics(dir);
}
let release;
const client = {
  onWorkSessions(cb) {
    updateWork = cb;
    return () => {};
  },
  onConsultations(cb) {
    updateTopics = cb;
    return () => {};
  },
  async filePatch(id, name) {
    actions.push({ type: 'patch', id, name });
    return { text: id === 'candidate' ? '+chargeMonth' : '+refundMonth', truncated: false };
  },
  async workSessions(path, cmd) {
    if (path !== dir) throw Error('wrong directory');
    actions.push(cmd);
    if (cmd.type === 'draft') {
      if (flags.saveError) throw Error('模拟保存失败');
      if (flags.slowSave) await new Promise((res) => (release = res));
      session.draft = cmd.text;
    }
    if (cmd.type === 'appendReview') {
      if (flags.hold) await new Promise((res) => (release = res));
      if (
        cmd.id !== session.id ||
        cmd.expectedDraft !== session.draft ||
        cmd.topicId !== topic.id ||
        cmd.messageId !== 'reply' ||
        !full.includes(cmd.text)
      )
        throw Error('草稿或选段已变化');
      reviewDestination(state, topic.reviewSource);
      session.draft = appendSelection(session.draft, cmd.text);
    }
    if (cmd.type !== 'list') state.revision++;
    return structuredClone(state);
  },
  async consultations(path, cmd) {
    if (path !== dir) throw Error('wrong project');
    actions.push(cmd);
    if (cmd.type === 'verifyReviewQuote') {
      if (flags.staleProject) throw Error('原讨论或项目已变化');
      return structuredClone(consult);
    }
    if (cmd.type === 'draft') topic.draft = cmd.text;
    if (cmd.type === 'send') {
      topic.messages = [
        { id: 'question', role: 'user', text: cmd.text, at: 1 },
        { id: 'reply', role: 'assistant', text: full, at: 2 },
      ];
      topic.calls++;
      topic.draft = '';
    }
    if (cmd.type !== 'list') consult.revision++;
    return structuredClone(consult);
  },
};

function App() {
  const channel = useWorkState(dir, client);
  const c = useConsultations(dir, client);
  const drafts = useWorkDrafts('project', channel.change);
  const topics = useDrafts('project', c.change);
  const [page, go] = useState('work');
  const [lead, write] = useState('已有负责人草稿');
  const s = channel.state?.sessions.find((x) => x.id === 'source');
  const t = c.state?.topics[0];
  if (!s || !t || !channel.ready) return null;
  Object.assign(window, { go, editWork: (text) => drafts.update(s.id, text) });
  return (
    <main className="mx-auto h-screen flex flex-col max-w-3xl text-xs bg-canvas text-ink">
      <h1 className="py-3 px-4 text-[13px] font-semibold border-b border-line">
        记账应用　·　{page === 'work' ? 'Codex · 月报' : page === 'lead' ? '负责人' : '单独讨论'}
      </h1>
      {page === 'work' && (
        <div className="p-4 space-y-3">
          <CandidateReview
            session={s}
            reviewers={[reviewer]}
            channel={channel}
            state={channel.state}
            onConsultDraft={async (member, text, fingerprint, key, source) => {
              actions.push({ type: 'create', member, text, fingerprint, key, source });
              topic.draft = text;
              topic.reviewSource = source;
              refresh();
              go('topic');
            }}
          />
          <textarea
            className="block p-3 w-full h-40 border border-line rounded-lg"
            aria-label="工作草稿"
            value={drafts.text(s)}
            onChange={(e) => drafts.update(s.id, e.target.value)}
          />
        </div>
      )}
      {page === 'lead' && <p>{lead}</p>}
      {page === 'topic' && (
        <TopicView
          state={c.state}
          topic={t}
          session={c}
          drafts={topics}
          workspace={{ conversationTitle: '产品讨论', messages: [] }}
          pending=""
          act={async (id, action) => action()}
          workChannel={channel}
          onOpenWork={(id) => {
            actions.push({ type: 'open', id });
            go('work');
          }}
          onBringBack={(text) => {
            write(lead + '\n' + text);
            go('lead');
          }}
        />
      )}
    </main>
  );
}
function selectQuote() {
  const input = field('引用原文');
  input.focus();
  const start = input.value.indexOf(chosen);
  input.setSelectionRange(start, start + chosen.length);
  input.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
}
Object.assign(window, {
  chosen,
  session,
  round,
  state,
  topic,
  consult,
  flags,
  el,
  has,
  btn,
  field,
  set,
  all,
  selectQuote,
  refresh,
  release: () => release(),
});
createRoot(el('#root')).render(<App />);
