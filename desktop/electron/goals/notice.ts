import { basename } from 'node:path';
import type { GoalNotice } from '../../src/shared/goals.js';
import type { CoordinationGrant } from '../../src/shared/coordination.js';
import type { WorkRound } from '../../src/shared/workSessions.js';
import type { Ledger } from '../workSessions/coordinationStore.js';
import { tr } from '../../src/i18n/index.js';

// A projection of live state, never an instruction. No prompts, answers or logs.
export function goalNotice(
  dir: string,
  ledger: Pick<Ledger, 'progress' | 'ended' | 'started'> & {
    grant: CoordinationGrant;
    tasks: { sessionId?: string }[];
  },
  round?: WorkRound,
  queued = false,
  budget = false,
  quiet = false,
): GoalNotice | undefined {
  const { grant, progress: p } = ledger;
  if (!p || !grant.autonomy) return;
  let kind: GoalNotice['kind'], message: string;
  if (p.state === 'interrupted') {
    kind = 'interrupted';
    message = tr('持续开发已中断，查看恢复选项。');
  } else if (p.state === 'stopped') return;
  else if (budget || p.decision === 'budget') {
    kind = 'budget';
    message = tr('请核对本次委托的剩余额度。');
  } else if (p.state === 'review') {
    if (round && ['published', 'discarded', 'reverted'].includes(round.phase)) return;
    kind = 'review';
    message = tr('本次持续开发已结束，请审阅成果。');
  } else if (p.state === 'failed') {
    kind = 'blocked';
    message = tr('持续开发遇到阻碍，请查看处理建议。');
  } else if (round?.awaitingApproval) {
    kind = 'approval';
    message = tr('需要你批准当前操作。');
  } else if (round?.phase === 'waiting' && !queued && round.live?.stage !== 'queued') {
    kind = 'assistance';
    message = tr('成员正在等待你的协助。');
  } else if (quiet && round?.phase === 'running' && (!round.live || round.live.stage==='executing')) {
    kind = 'quiet';
    message = tr('五分钟没有新活动。成员可能仍在运行，请查看进度。');
  } else if (p.state === 'waiting') {
    kind = 'decision';
    message = tr(p.reason);
  } else return;
  return {
    id: grant.id,
    dir,
    projectKey: grant.projectKey,
    conversationId: grant.conversationId,
    messageId: grant.messageId,
    kind,
    message,
    title: basename(dir) + ' · ' + grant.tasks[p.current].title,
    sessionId: ledger.tasks[p.current].sessionId,
    runId: round?.id,
    at: Date.now(),
  };
}

// Count observed idle time, not wall time across system sleep or a clock change.
// No Git, IPC, network or model call is needed to update a sample.
export class GoalActivity {
  private sampleAt?: number;
  private since = 0;
  private key = '';
  quiet = false;
  sample(r: WorkRound | undefined, now = Date.now()) {
    const key =
      r?.phase === 'running' && !r.ended && !r.awaitingApproval && (!r.live || r.live.stage==='executing')
        ? [r.id, r.live?.since, r.live?.lastOutputAt, r.live?.lastFileAt, r.lastToolAt, r.activity.length, r.activity.at(-1)].join('|')
        : '';
    if (
      !key ||
      key !== this.key ||
      this.sampleAt === undefined ||
      now < this.sampleAt ||
      now - this.sampleAt > 60_000
    )
      this.since = now;
    this.key = key;
    this.sampleAt = now;
    this.quiet = !!key && now - this.since >= 300_000;
    return this.quiet;
  }
}
