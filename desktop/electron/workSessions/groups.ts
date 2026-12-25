import { randomUUID } from 'node:crypto';
import { inspectRepairSource } from '../../../src/core/desktopRepair.js';
import { isClean } from '../../../src/core/git.js';
import { checkedTaskTree } from '../../../src/core/recovery.js';
import { assertProject } from '../../../src/core/projectIdentity.js';
import { containsSecret } from '../../../src/core/assistance.js';
import { deliveryRecord } from '../../../src/core/review.js';
import type { GroupCommand, WorkGroup, WorkSession } from '../../src/shared/workSessions.js';
import { active, type StoredWork, type WorkBook } from './store.js';

type Group = NonNullable<StoredWork['group']>;
export function groupOwner(book: WorkBook) {
  const entries = [...book.entries.values()].filter((r) => r.group);
  if (entries.length > 1) throw Error('检测到不一致的协作组，已停止写入。');
  return entries[0];
}
const changed = () => Error('协作组、成员或候选已改变，请刷新后核对。');
const running = (s: WorkSession) => !!s.rounds.length && active(s.rounds.at(-1)!);
function validExcerpt(book: WorkBook, text: string) {
  if (
    containsSecret(text) ||
    [...book.entries.values()].some((r) => r.checkout?.nativeId && text.includes(r.checkout.nativeId))
  )
    throw Error('交接内容可能包含登录信息或原生会话标识，请移除后再试。');
}
function append(book: WorkBook, row: StoredWork, text: string) {
  const next = [row.session.draft, text].filter(Boolean).join('\n\n');
  if (next.length > 16000) throw Error('追加后草稿超出 16000 字，请先整理接收方草稿。');
  const before = row.session.draft;
  row.session.draft = next;
  try {
    book.save(row);
  } catch (error) {
    row.session.draft = before;
    throw error;
  }
}

export function groupView(group: Group, sessions: WorkSession[]): WorkGroup {
  const view: WorkGroup = structuredClone(group);
  const [a, b] = group.ids.map((id) => sessions.find((s) => s.id === id));
  const combo = view.combination;
  if (!a || !b) {
    view.blocked = '协作成员记录不完整，请解散后重新邀请。';
    for (const s of [a, b]) if (s) s.blocked = view.blocked;
    return view;
  }
  if (combo && combo.phase !== 'checking' && combo.head) {
    try {
      const { d } = deliveryRecord(combo.id);
      if (d.comparison?.head !== combo.head) throw changed();
      if (d.published) combo.phase = 'published';
      else if (d.outcome === 'discarded' || d.outcome === 'reverted') combo.phase = d.outcome;
      else if (d.outcome !== 'pending') throw changed();
      combo.canReview = d.published || d.outcome === 'pending';
      if (combo.phase === 'published') combo.message = '组合已采纳。请基于更新后的项目新建会话。';
      if (combo.phase === 'discarded') combo.message = '已丢弃组合，成员候选仍保留。';
      if (combo.phase === 'reverted') combo.message = '已撤销组合改动。';
    } catch {
      combo.stale = true;
      combo.canReview = false;
      combo.message = '无法核对组合候选，请检查运行历史。';
    }
  }
  if (
    combo &&
    combo.phase !== 'published' &&
    (combo.inputs[0] !== a.candidateId || combo.inputs[1] !== b.candidateId || a.blocked || b.blocked)
  )
    combo.stale = true;
  if (combo?.phase === 'published' || combo?.phase === 'checking') {
    view.blocked = combo.phase === 'checking' ? '正在检查组合，请稍候。' : '已采纳组合，请新建工作会话。';
    a.blocked = b.blocked = view.blocked;
    return view;
  }
  if (a.blocked || b.blocked) view.blocked = '请核对两份尚未采纳的候选。';
  if (running(a) || running(b)) view.blocked = '请等成员工作完成后组合。';
  if (!a.candidateId || !b.candidateId) view.blocked = '需要两份待审阅的成员候选。';
  if (group.transfer) {
    const source = group.transfer.from === a.id ? a : b,
      receiver = source === a ? b : a;
    source.blocked = group.transfer.accepted ? '已转交给另一位成员。' : '等待接收方确认转交。';
    if (!group.transfer.accepted) view.blocked = receiver.blocked = source.blocked;
  } else if (group.afterFirst && !b.candidateId && (!a.candidateId || a.candidateId === group.starting[0])) {
    b.blocked = '等待邀请方完成新的候选版本。';
  }
  return view;
}

// Pin only the selected files' revision. A peer never inherits an adapter,
// an approval, an existing live checkout or another member's transcript.
export function inheritedSource(book: WorkBook, group: Group | undefined, s: WorkSession) {
  if (!group || s.candidateId) return;
  let owner = group.ids[0],
    runId = group.starting[0];
  if (group.transfer?.accepted) {
    owner = group.transfer.from;
    runId = group.transfer.candidateId;
  } else {
    if (s.id !== group.ids[1] || group.independent) return;
    if (group.afterFirst) runId = book.entries.get(owner)?.session.candidateId ?? null;
  }
  if (!runId) return;
  const round = book.entries.get(owner)?.session.rounds.find((r) => r.id === runId);
  if (!round?.head || owner === s.id) throw changed();
  return { owner, runId, head: round.head };
}

// Keep Git I/O off the synchronous state/IPC read path. Re-check both the
// pinned delivery and any live working copy before exchanging ownership.
export async function checkTransfer(book: WorkBook, sourceId: string, candidateId: string) {
  const row = book.entries.get(sourceId);
  if (!row || row.session.candidateId !== candidateId) throw changed();
  const checkout = row.checkout;
  const source = await inspectRepairSource(book.dir, candidateId, sourceId);
  if (
    source.key !== book.projectKey ||
    source.candidateKey !== row.candidateKey ||
    source.head !== row.session.rounds.find((r) => r.id === candidateId)?.head
  )
    throw changed();
  if (checkout) {
    const { dir } = await checkedTaskTree(book.dir, 'work', checkout.runId, source.head, book.dir);
    assertProject(dir, checkout.key);
    if (!(await isClean(dir))) throw Error('来源工作目录有未保存的改动，已保留现场，暂时无法转交。');
    assertProject(dir, checkout.key);
  }
}

export function editGroup(
  book: WorkBook,
  action: GroupCommand,
  sessions: WorkSession[],
  ready: (s: WorkSession) => boolean,
  combine: (owner: StoredWork, group: Group) => void,
  coordinated = false,
) {
  const origin = book.entries.get(action.id);
  if (!origin) throw changed();
  const current = groupOwner(book);
  const group = current?.group;
  const ids = action.type === 'invite' ? [action.id, action.peerId] : group?.ids;
  if (
    !ids ||
    !ids.includes(action.id) ||
    ids[0] === ids[1] ||
    ids.some((id, n) => (book.entries.get(id)?.session.candidateId ?? null) !== action.versions[n])
  )
    throw changed();
  const target = book.entries.get(ids.find((id) => id !== action.id)!);
  const persist = (owner: StoredWork, next?: Group) => {
    const before = owner.group;
    owner.group = next;
    try {
      book.save(owner);
    } catch (e) {
      owner.group = before;
      throw e;
    }
  };
  if (action.type === 'invite') {
    if (group || !target) throw Error('请先结束现有协作或重新选择同伴。');
    for (const row of [origin, target]) {
      const s = sessions.find((s) => s.id === row.session.id);
      if (!s || s.blocked || running(s) || !ready(s)) throw changed();
    }
    if (action.afterFirst && target.session.candidateId) throw Error('依赖任务请选用没有候选的新会话。');
    if (origin.base && target.base && (origin.base !== target.base || origin.ref !== target.ref)) throw changed();
    for (const text of action.tasks) validExcerpt(book, text);
    persist(origin, {
      id: randomUUID(),
      ids: [action.id, action.peerId],
      tasks: action.tasks,
      starting: action.versions,
      afterFirst: action.afterFirst,
      ...(coordinated && !action.afterFirst ? { independent: true } : {}),
    });
    return;
  }
  if (!group || !current || group.id !== action.groupId || group.combination?.phase === 'checking') throw changed();
  if (action.type === 'disband') {
    persist(current);
    return;
  }
  if (!target) throw changed();
  const view = groupView(
    group,
    sessions.map((s) => ({ ...s })),
  );
  if (action.type === 'combine') {
    if (view.blocked) throw Error(view.blocked);
    combine(current, group);
    return;
  }
  if (action.type === 'reference' || action.type === 'offer') {
    validExcerpt(book, action.text);
    if (action.type === 'reference') {
      append(book, target, action.text);
      return;
    }
    const candidateId = origin.session.candidateId;
    if (
      !candidateId ||
      group.transfer ||
      target.session.candidateId ||
      target.checkout ||
      !ready(target.session) ||
      sessions.find((s) => s.id === action.id)?.blocked
    )
      throw Error('转交需要有效候选与可接手的空白工作会话。');
    persist(current, { ...group, transfer: { from: action.id, text: action.text, accepted: false, candidateId } });
    return;
  }
  if (action.type === 'answer') {
    const offer = group.transfer;
    if (
      !offer ||
      offer.accepted ||
      offer.from !== target.session.id ||
      offer.candidateId !== action.candidateId ||
      target.session.candidateId !== offer.candidateId
    )
      throw changed();
    if (!action.accept) {
      persist(current, { ...group, transfer: undefined });
      return;
    }
    if (
      origin.session.candidateId ||
      origin.checkout ||
      !ready(origin.session) ||
      sessions.find((s) => s.id === target.session.id)?.blocked
    )
      throw changed();
    validExcerpt(book, offer.text);
    // Write the draft first. Failure cannot transfer execution rights or send anything.
    append(book, origin, offer.text);
    persist(current, { ...group, transfer: { ...offer, accepted: true } });
  }
}
