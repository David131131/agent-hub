import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { MockAdapter } from './helpers.js';
import { runConsultation } from '../src/core/consultations/index.js';
import { taskPrompt, reviewPrompt, leadSystemPrompt } from '../src/core/prompts.js';
import { ConfigSchema } from '../src/core/config.js';
import type { ChatMessage, Check, Delivery } from '../desktop/src/shared/types.js';
import type { WorkRound } from '../desktop/src/shared/workSessions.js';
import { workPrompt, workReply } from '../desktop/electron/workSessions/workPrompt.js';
import { checkEvidence, deliveryImpact, pairedReview, resultText } from '../desktop/src/components/briefs/result.js';
import { excerpt } from '../desktop/src/components/briefs/model.js';

const text = '已加入按商户搜索。';
const filler = '正在读取实现记录。\n'.repeat(48);
const technical = '改动的文件：src/Search.tsx';
const code = '\n```ts\nconst ready = true;\n```';
const report = (end: string) => '## 做了什么\n' + text + '\n## 实现过程\n' + filler + technical + '\n' + end;
const pending = { restrictClaims: true };
describe('only project an authored answer for display', () => {
  it.each([
    '还有一项未完成。',
    '变更会覆盖原始账单，无法撤销。',
    '会删除本地记录。',
    '将调用付费服务并扣款。',
    '需要你登录，允许发送图片给其他成员。',
    '仅当设备离线时才生效。',
    '未获得权限，不能继续。',
    '此步骤会上传密钥。',
    '手机布局还没验证。',
    '恢复可能丢失数据。',
    '没有保存备份。',
    '仍需先备份，\n然后再试用。',
    '授权范围：\n只能读取指定账单。',
    'The draft will be overwritten.',
    'Only if you opt in.',
    'No changes were applied.',
    'Payment required.',
    'Credentials may be exposed.',
    'DO NOT delete this folder.',
    'Files will be shared with the other reviewer.',
  ])('preserves a late condition or warning verbatim — %s', (warning) => {
    const original = report(warning);
    expect(excerpt(original) ?? original).toContain(warning);
    expect(resultText(original, pending)).toContain(warning);
  });
  it('keeps the change while folding short version metadata and paths', () => {
    expect(resultText(text + '\n' + technical + '\n版本：05ab73', pending)).toBe(text);
  });
  it.each(['详细解释原因', '给完整代码', '逐项比较', 'Please explain in detail', '给出完整方案'])(
    'retains the requested output for %s',
    (prompt) => {
      const original = report('授权确认后才能运行。');
      expect(resultText(original, { ...pending, prompt })).toBe(original);
    },
  );
  it.each([report('') + code, report('') + '\n| 列名 | 内容 |', '这是不同的两段。\n\n请保留第二段。'])(
    'preserves formatting without an excerpt %#',
    (original) => {
      expect(resultText(original, pending)).toBe(original);
    },
  );
  it.each(['都通过了。', '已成功应用到原项目。', '已全部完成。', 'All checks passed.', 'Everything is done.'])(
    'keeps an unsupported claim out of the lead — %s',
    (statement) => {
      expect(resultText(statement, pending)).toBe('');
      expect(resultText(statement, { restrictClaims: false })).toBe(statement);
    },
  );
  it('does not promote an unsupported claim next to a separate warning', () => {
    expect(resultText('全部通过了。手机布局未验证，不能采纳。', pending)).toBe('手机布局未验证，不能采纳。');
  });
  it('keeps a verified candidate feature separate from unconfirmed publication', () => {
    const quote = '已完成账单搜索。原项目已更新。';
    expect(resultText(quote, { ...pending, verifiedCandidate: true })).toBe('已完成账单搜索。');
    expect(resultText('可以通过商户名称找到这笔账单。', pending)).toContain('通过商户名称');
    expect(resultText('账单未通过检查。', pending)).toContain('未通过');
  });
  it('keeps qualified and ambiguous statements together', () => {
    expect(resultText('如果登录成功，\n才能完成第一次同步。', pending)).toBe('如果登录成功，\n才能完成第一次同步。');
    expect(resultText('如果登录成功，才能通过。', pending)).toBe('如果登录成功，才能通过。');
  });
  it('shows a long non-delivery or code answer unchanged when the user wants the full reply', () => {
    const q = '估算成本并比较方案。\n' + report('') + code;
    expect(resultText(q, { ...pending, complete: true })).toBe(q);
  });
  it('keeps the redacted source for native follow-up even when hidden in the short view', () => {
    const answer = workReply('password=secret1\n' + report('未验证手机布局。'));
    const round: WorkRound = {
      ...answer,
      id: 'r',
      taskId: 'work',
      prompt: '测试搜索',
      started: 1,
      message: '',
      phase: 'pending',
      activity: [],
      files: ['a.ts'],
      checks: [],
      head: 'abc',
    };
    const before = JSON.stringify(round);
    resultText(answer.answer, pending);
    expect(JSON.stringify(round)).toBe(before);
    expect(round.answer).not.toContain('secret1');
    expect(round.answer).toContain(technical);
    expect(workPrompt({ ...round, prompt: '继续' }, [round]).prompt).toContain('未验证手机布局。');
    const resumed = workPrompt({ ...round, prompt: '继续' }, [round], 'thread');
    expect(resumed.prompt).not.toContain('未验证手机布局。');
    expect(resumed.tag.continuation).toBe('native');
    expect(resumed.prompt).toContain('请求协助');
  });
});

const pass: Check = { name: '类型检查', state: 'passed' };
const skipped: Check = { name: '窄屏', state: 'skipped' };
const fail: Check = { name: '账单检索', state: 'failed' };
const d: Delivery = {
  published: false,
  outcome: 'pending',
  verification: { status: 'passed', checks: [pass], files: ['a.ts'], baseline: [], repairs: [] },
};
describe('facts belong to the inspected version', () => {
  it.each([
    ['pending', false, '原项目未更新'],
    ['pending', true, '矛盾'],
    ['partial', true, '部分改动'],
    ['cancelled', false, '可能已有改动'],
    ['interrupted', false, '可能已有改动'],
    ['discarded', false, '原项目未更新'],
    ['reverted', false, '已恢复'],
    ['completed', true, '已更新项目'],
    ['completed', false, '可能已有改动'],
  ] as const)('%s with published=%s', (outcome, published, expected) => {
    expect(deliveryImpact({ ...d, outcome, published }, false)).toContain(expected);
  });
  it('prioritizes unresolved recovery and partial undo over a stale success', () => {
    expect(deliveryImpact({ ...d, published: true }, true)).toContain('待核对');
    expect(
      deliveryImpact({ ...d, outcome: 'reverted', recovery: { beforeFiles: ['a'], undoFiles: ['b'] } }, false),
    ).toContain('仅撤销');
    expect(deliveryImpact({ ...d, outcome: 'failed', undoKey: 'partial' }, false)).toContain('原项目中已有改动');
  });
  it('does not turn a past success, a skipped test or a missing check into a pass', () => {
    expect(checkEvidence([], 'passed')).toMatchObject({ passed: false, label: '没有检查记录' });
    expect(checkEvidence([pass, skipped], 'passed')).toMatchObject({ passed: false, label: '未完整验证' });
    expect(checkEvidence([pass], 'cancelled')).toMatchObject({ passed: false, label: '检查取消' });
    expect(checkEvidence([pass], undefined).passed).toBe(false);
    expect(checkEvidence([pass], 'passed').passed).toBe(true);
    expect(checkEvidence([pass], 'failed').failed).toBe(true);
  });
  it('surfaces failures before skipped and existing issues even with inconsistent metadata', () => {
    expect(checkEvidence([skipped, pass, { name: 'old', state: 'existing' }, fail], 'passed')).toMatchObject({
      failed: true,
      passed: false,
      problem: fail,
      count: { passed: 1, skipped: 1, existing: 1, failed: 1 },
    });
  });
  it('refuses an absent, unrelated or unsafe review even after pairing by the caller', () => {
    const msg: ChatMessage = { runId: 'run', id: 'r', role: 'review', timestamp: '', content: 'ok' };
    expect(pairedReview('run', msg)).toBe(msg);
    expect(pairedReview(undefined, { ...msg, runId: undefined })).toBeUndefined();
    for (const patch of [
      { runId: 'other' },
      { role: 'lead' as const },
      { isError: true },
      { delivery: d },
      { content: '  ' },
    ])
      expect(pairedReview('run', { ...msg, ...patch })).toBeUndefined();
  });
});

describe('existing calls only', () => {
  it('makes a single read-only consultation call and keeps its native session and full response', async () => {
    const full = report('') + code;
    const adapter = new MockAdapter('claude', () => ({ text: full, sessionId: 'official_7' }));
    const result = await runConsultation({
      adapter,
      agent: adapter.id,
      cwd: tmpdir(),
      topicId: 'topic',
      text: '请详细解释',
      resumeId: 'official_7',
      history: [{ role: 'user', text: 'private history' }],
      timeoutMs: 10000,
      signal: new AbortController().signal,
    });
    expect(result).toMatchObject({ ok: true, text: full, sessionId: 'official_7' });
    expect(adapter.calls).toHaveLength(1);
    expect(adapter.calls[0].prompt).not.toContain('private history');
    expect(adapter.calls[0].opts).toMatchObject({
      mode: 'readonly',
      resumeId: 'official_7',
      usageTag: { kind: 'consultation', taskId: 'topic' },
    });
    expect(adapter.calls[0].opts.systemPrompt).toContain('先答结论');
    expect(adapter.calls[0].opts.systemPrompt).toContain('不要写文件');
  });
  it('preserves plan JSON and worker handoff fields while separating audience-facing prose', async () => {
    const mock = new MockAdapter('codex', () => ({}));
    const config = ConfigSchema.parse({ lead: 'codex', enabledAgents: ['codex'] });
    const system = leadSystemPrompt({
      cwd: join(tmpdir(), 'empty-replies-fixture'),
      config,
      adapters: { codex: mock },
      statuses: [await mock.detect()],
    });
    for (const s of ['先答结论', '完整代码', '"reply"', '"plan"']) expect(system).toContain(s);
    const task = {
      id: 't',
      type: 'general' as const,
      agent: 'codex' as const,
      title: '搜索',
      instructions: '补充测试',
      dependsOn: [],
      acceptance: '测试通过',
    };
    const plan = { goal: '搜索', summary: '搜索', tasks: [task] };
    const prompt = taskPrompt({ agent: 'codex', plan, task, deps: [], projectContext: '' });
    for (const s of ['改动的文件', '交接约定', '需要注意', 'git commit']) expect(prompt).toContain(s);
    expect(reviewPrompt(plan, [])).toContain('区分候选和已应用');
    expect(mock.calls).toHaveLength(0);
  });
});
