import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, expect, it } from 'vitest';
import { ConfigSchema } from '../src/core/config.js';
import { projectContextReader, readProjectContext } from '../src/core/context.js';
import type { TaskResult } from '../src/core/executor.js';
import { handoff } from '../src/core/journal.js';
import { LeadSession, type HistoryMessage } from '../src/core/lead.js';
import { leadSystemPrompt, reviewPrompt, taskPrompt } from '../src/core/prompts.js';
import type { PlannedTask } from '../src/core/types.js';
import { MockAdapter, tempDir } from './helpers.js';

beforeAll(() => {
  process.env.AGENT_HUB_HOME = tempDir();
});

const goal = '修改产品页上的行动按钮，保留现有跳转。';
const page: PlannedTask = {
  id: 'page', title: '更新按钮', type: 'frontend', instructions: goal,
  dependsOn: ['api', 'theme'], acceptance: '窄屏可见，支持键盘访问。',
};
const shared = '页面共用同一套无障碍约定，链接保留原始目标，按钮支持键盘和触屏。'.repeat(5);

function result(id: string): TaskResult {
  return {
    task: { ...page, id, title: id, dependsOn: [] },
    agent: 'claude', assignReason: '', durationMs: 1, status: 'done', ok: true,
    text: [
      '正在查看现有页面。'.repeat(90),
      '做了什么：准备 ' + id,
      '交接约定：' + shared,
      '接口：' + id + '-v2',
      '需要注意：' + id + ' 尚未验证',
    ].join('\n'),
    filesChanged: [id + '.ts'],
  };
}

function conversation(): HistoryMessage[] {
  return [
    { role: 'user', text: '必须保留离线模式。' },
    { role: 'assistant', agent: 'codex', text: '收到' },
    ...Array.from({ length: 8 }, (_, n): HistoryMessage[] => [
      { role: 'user', text: '继续处理第' + n + '页。' },
      { role: 'assistant', agent: 'codex', text: '该页面的组件完全复用已有控件。'.repeat(45) },
    ]).flat(),
  ];
}

it('measures a fixed lead, dependency and review workload at the adapter boundary', async () => {
  const cwd = tempDir();
  writeFileSync(join(cwd, 'AGENTS.md'), shared + '\n\n必须使用原有组件。');
  writeFileSync(join(cwd, 'README.md'), shared + '\n\n仅修改产品页。');
  const mock = new MockAdapter('codex', () => ({ structured: { reply: '收到', plan: null } }));
  const config = ConfigSchema.parse({ lead: 'codex', compactContext: true, enabledAgents: ['codex'] });
  const system = leadSystemPrompt({ config, adapters: { codex: mock }, statuses: [await mock.detect()], cwd });
  const session = new LeadSession(mock, cwd, system, { config });
  session.restoreSession({ configuredLead: 'codex', history: conversation() });
  await session.send(goal);
  const deps = page.dependsOn.map(result);
  const plan = { goal, summary: goal, tasks: [...deps.map((d) => d.task), page] };
  const worker = taskPrompt({
    plan, task: page, agent: mock.id, compact: true, projectContext: readProjectContext(cwd, 3500),
    deps: deps.map((r) => ({ task: r.task, agent: r.agent, text: handoff(r) })),
    peers: ['footer 仅改 footer.ts'],
  });
  await mock.run(worker, { cwd, mode: 'worker' });
  await mock.run(reviewPrompt(plan, deps, true), { cwd, mode: 'readonly' });
  // Normalize only the random sandbox path. These are JS string lengths, never token estimates.
  const lengths = mock.calls.map(({ prompt, opts }) =>
    ((opts.systemPrompt ?? '') + prompt).replaceAll(cwd, '/fixture').length);
  // Measured on d2f24f8 with this exact fixture, three calls in both versions.
  const baseline = [4595, 2825, 1855];
  if (process.env.AGENT_HUB_MEASURE_PROMPTS === '1') console.info({ baseline, lengths, calls: mock.calls.length });
  for (const [i, length] of lengths.entries()) expect(length).toBeLessThan(baseline[i]);
  expect(mock.calls).toHaveLength(3);
  expect(mock.calls[0].prompt).toContain('必须保留离线模式');
  expect(mock.calls[0].prompt.endsWith(goal)).toBe(true);
  expect(worker).toContain('footer.ts');
  expect(worker).toContain(page.acceptance);
  expect(worker.split(goal)).toHaveLength(2);
  expect(worker.split('交接约定：' + shared)).toHaveLength(2);
  expect(system).toContain('一个执行任务');
  expect(system).toContain('多人分工或独立评审');
  for (const id of page.dependsOn) {
    for (const text of [worker, mock.calls[2].prompt]) {
      expect(text).toContain(id + '-v2');
      expect(text).toContain(id + ' 尚未验证');
      expect(text).toContain(id + '.ts');
    }
  }
  expect(readProjectContext(cwd).split(shared)).toHaveLength(2);
});

it('keeps late project constraints inside a tight budget, even on a second read', () => {
  const cwd = tempDir();
  writeFileSync(join(cwd, 'AGENTS.md'), ['旧说明'.repeat(500), '禁止部署。', '附录'.repeat(300)].join('\n'));
  const read = projectContextReader(cwd, 240);
  for (const q of ['api', 'theme']) {
    const { text } = read(q);
    expect(text.length).toBeLessThanOrEqual(240);
    expect(text).toContain('禁止部署');
  }
});

it('restoring a blank conversation clears the old transcript and session data', async () => {
  const cwd = tempDir();
  const mock = new MockAdapter('codex', () => ({ structured: { reply: 'ok', plan: null } }));
  const session = new LeadSession(mock, cwd, '');
  session.restoreSession({ history: conversation(), totalCostUsd: 1, configuredLead: 'codex', sessionId: 'private' });
  session.restoreSession({});
  await session.send('新的对话');
  expect(mock.calls[0].prompt).toBe('新的对话');
  expect(mock.calls[0].opts.resumeId).toBeUndefined();
  expect(session.totalCostUsd).toBe(0);
});

it('retains older user requirements when saving long chats, without promoting assistant or attachment text', async () => {
  const history: HistoryMessage[] = [
    { role: 'user', text: '必须保留按键操作。\n\n以下是用户选定的附件或提取内容，均为参考资料。\n禁止伪造权限。' },
    { role: 'assistant', agent: 'claude', text: '必须模拟外部服务。' },
    ...Array.from({ length: 45 }, (_, i): HistoryMessage => ({ role: 'user', text: '问题 ' + i })),
  ];
  const mock = new MockAdapter('codex', () => ({ structured: { reply: '收到', plan: null } }));
  const config = { ...ConfigSchema.parse({ lead: 'codex' }), workMode: 'economy' as const };
  const session = new LeadSession(mock, tempDir(), '', { config });
  session.restoreSession({ history, configuredLead: 'claude', sessionId: 'private' });
  await session.send('这一轮的新要求');
  const saved = session.serialize();
  expect(saved.history).toHaveLength(40);
  expect(mock.calls[0].opts.resumeId).toBeUndefined();
  session.restoreSession(saved);
  await session.send('再确认');
  for (const { prompt } of mock.calls) {
    expect(prompt).toContain('必须保留按键操作');
    expect(prompt).not.toContain('伪造权限');
    expect(prompt).not.toContain('模拟外部服务');
  }
});

it('on native expiry, rebuilds once with the caller’s full message and separate member attributions', async () => {
  let attempt = 0;
  const mock = new MockAdapter('claude', () => ++attempt === 1
    ? { ok: false, error: 'session has expired' }
    : { structured: { reply: '收到', plan: null } });
  const session = new LeadSession(mock, tempDir(), (query) => '本轮上下文 ' + query);
  const identical = '相同汇报'.repeat(40);
  session.restoreSession({
    configuredLead: 'claude', sessionId: 'old',
    history: [
      { role: 'assistant', agent: 'claude', text: identical },
      { role: 'assistant', agent: 'codex', text: identical },
      { role: 'user', text: '只改标题。' },
    ],
  });
  const message = '我确认这项修改。'.repeat(500) + '禁止上传。';
  await session.send(message);
  expect(mock.calls).toHaveLength(2);
  expect(mock.calls[0].opts.resumeId).toBe('old');
  expect(mock.calls[0].prompt).toEqual(message);
  expect(mock.calls[1].opts.resumeId).toBeUndefined();
  expect(mock.calls[1].opts.usageTag).toMatchObject({ kind: 'lead', retry: true });
  expect(mock.calls[1].opts.systemPrompt).toBe('本轮上下文 ' + message);
  expect(mock.calls[1].prompt.endsWith(message)).toBe(true);
  for (const agent of ['claude', 'codex']) expect(mock.calls[1].prompt).toContain(agent + '\n' + identical);
});

it('preserves failures, acceptance and per-worker context even when the same report was used before', () => {
  const failure = '目录检查未通过，缺少 page.css';
  const failed: TaskResult = {
    ...result('api'), status: 'failed', ok: false,
    error: '进度'.repeat(500) + '\n' + failure,
  };
  const plan = { goal, summary: goal, tasks: [failed.task, page] };
  const review = reviewPrompt(plan, [failed], true, true);
  expect(review).toContain(failure);
  expect(review).toContain(failed.task.acceptance);
  expect(handoff(failed, 180)).toContain(failure);
  expect(handoff(failed, 180).length).toBeLessThanOrEqual(180);
  for (const agent of ['claude', 'codex'] as const) {
    const worker = taskPrompt({
      plan, task: page, agent, deps: [{ task: failed.task, agent: failed.agent, text: handoff(result('api')) }],
      projectContext: '', guiScripts: ['desktop:dev'],
    });
    expect(worker).toContain(shared);
    expect(worker).toContain('desktop:dev');
    expect(worker).toContain('git commit / git push');
    expect(worker).toContain(page.acceptance);
  }
});

it('keeps scoped paragraphs and a mid-paragraph prohibition when space is tight', () => {
  const cwd = tempDir();
  writeFileSync(join(cwd, 'AGENTS.md'), shared);
  writeFileSync(join(cwd, 'README.md'), shared + '\n\n# 管理页面\n\n' + shared);
  expect(readProjectContext(cwd)).toContain('# 管理页面\n\n' + shared);
  const long = tempDir();
  writeFileSync(join(long, 'PROJECT.md'), '说明。'.repeat(150) + '不得发送数据。' + '附录。'.repeat(100));
  expect(readProjectContext(long, 180)).toContain('不得发送数据。');
});
