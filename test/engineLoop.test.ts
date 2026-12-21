import { afterEach, expect, it, vi } from 'vitest';
import { runHubLoop } from '../src/core/engine/loop.js';
import type { ToolCall, Turn, TurnRequest, TurnResult } from '../src/core/engine/protocol.js';
import { toolActivity } from '../src/core/journal.js';
import type { AgentRunOptions } from '../src/core/types.js';
import { BudgetExceeded } from '../src/core/usageStore.js';

const tools = [
  'list_files', 'read_file', 'search_files', 'create_file', 'edit_file', 'git_status', 'git_diff', 'run_check',
].map(name => ({ name, description: name, parameters: {} }));
const opts: AgentRunOptions = {
  mode: 'worker', cwd: '/private-directory', usageTag: { kind: 'task', taskId: 'private-id' },
};
const call = (id: string, name = 'git_status', args: unknown = {}): ToolCall => ({ id, name, arguments: args });
const reply = (calls?: ToolCall[], override?: Partial<TurnResult>): TurnResult => ({
  ok: true, text: calls ? '' : '完成', stdout: '', stderr: '', durationMs: 0, exitCode: null, calls, ...override,
});
function sequence(...answers: TurnResult[]) {
  return vi.fn<Turn>(async () => answers.shift()!);
}
function setup(...answers: TurnResult[]) {
  const turn = sequence(...answers);
  const execute = vi.fn<Parameters<typeof runHubLoop>[2]['execute']>(async () => ({ ok: true, output: 'OK' }));
  return { turn, tools, execute };
}
afterEach(() => { vi.useRealTimers(); });

it('pairs calls and results across turns, aggregates usage and emits only fixed progress labels', async () => {
  const path = 'private-file';
  const read = call('read', 'read_file', { path, startLine: 1 });
  const edit = call('edit', 'edit_file', { path, oldText: 'private-old', newText: 'private-new' });
  const context = setup(
    reply([call('list', 'list_files', '{"offset":0}'), read], { tokens: 10, text: 'private-assistant' }),
    reply([edit, call('diff', 'git_diff', { staged: false })], { tokens: 8 }),
    reply(undefined, { tokens: 0, stdout: 'private-stdout', stderr: 'private-stderr', sessionId: 'private-id' }),
  );
  context.execute.mockResolvedValue({ ok: true, output: 'private-result' });
  const onOutput = vi.fn<NonNullable<AgentRunOptions['onOutput']>>();
  const final = await runHubLoop('task', { ...opts, systemPrompt: 'extra instructions', onOutput }, context);
  expect(final).toMatchObject({ ok: true, text: '完成', dispatched: true, tokens: 18, stdout: '', stderr: '' });
  expect(JSON.stringify([final, onOutput.mock.calls])).not.toContain('private');
  expect(onOutput.mock.calls.map(([chunk, stream, action]) => {
    expect(stream).toBe('stdout');
    return toolActivity(chunk, action);
  })).toEqual(['查找文件', '读取文件', '编辑文件', '查看文件差异']);
  expect(context.execute.mock.calls.map(([c]) => c)).toEqual([
    call('list', 'list_files', { offset: 0 }), read, edit, call('diff', 'git_diff', { staged: false }),
  ]);
  const [first, second, third] = context.turn.mock.calls.map(([request]) => request);
  expect(first.tools).toEqual(tools);
  expect(first.messages.map(m => m.role)).toEqual(['system', 'user']);
  expect(first.messages[0].content).toMatch(/oldText.*唯一.*行号/);
  expect(first.messages[0].content).toContain('extra instructions');
  expect(first.messages[1].content).toBe('task');
  expect(JSON.stringify(first.messages)).not.toContain('private');
  expect(second.messages.slice(2)).toEqual([
    { role: 'assistant', content: 'private-assistant', calls: [call('list', 'list_files', { offset: 0 }), read] },
    { role: 'tool', id: 'list', name: 'list_files', content: 'private-result' },
    { role: 'tool', id: 'read', name: 'read_file', content: 'private-result' },
  ]);
  expect(third.messages.slice(0, 5)).toEqual(second.messages);
  expect(third.messages.slice(-3).map(m => m.role)).toEqual(['assistant', 'tool', 'tool']);
});

it('refuses non-worker, privileged direct, media and native session requests before inference', async () => {
  const context = setup();
  const invalid: Partial<AgentRunOptions>[] = [
    { mode: 'readonly' }, { isolatedMedia: true }, { images: ['image'] }, { resumeId: 'session' },
    { schema: {} }, { usageTag: { kind: 'direct' } }, { usageTag: { kind: 'conflict' } },
    { usageTag: { kind: 'media' } }, { timeoutMs: 0 }, { timeoutMs: NaN }, { signal: AbortSignal.abort() },
  ];
  for (const option of invalid)
    expect(await runHubLoop('task', { ...opts, ...option }, context)).toMatchObject({ ok: false, dispatched: false });
  for (const prompt of [' ', '文'.repeat(30_000)])
    expect(await runHubLoop(prompt, opts, context)).toMatchObject({ ok: false, dispatched: false });
  for (const declarations of [[], [tools[0], tools[0]], [{ ...tools[0], name: 'shell' }]])
    expect(await runHubLoop('task', opts, { ...context, tools: declarations })).toMatchObject({ ok: false, dispatched: false });
  expect(context.turn).not.toHaveBeenCalled();
  expect(context.execute).not.toHaveBeenCalled();
});

it('rejects malformed batches without executing a valid first call or echoing arguments', async () => {
  const malformed = [
    call('bad id'), call('X'.repeat(129)), call('first'), call('id', 'shell'), call('id', '__proto__'),
    call('id', 'read_file', '{"path":"private"'), call('id', 'read_file', { path: '../private' }),
    call('id', 'read_file', { path: 'private', startLine: 4, endLine: 3 }),
    call('id', 'list_files', { path: undefined }), call('id', 'list_files', { path: '   ' }),
    call('id', 'read_file', { path: 'private', startLine: 0 }), call('id', 'git_diff', { staged: 'true' }),
    call('id', 'edit_file', { path: 'a', oldText: '', newText: 'private' }),
    call('id', 'create_file', { path: 'a', content: '文'.repeat(11_000) }),
    call('id', 'run_check', { task: 'test', command: 'private' }), call('id', 'run_check', { task: 'install' }),
    call('id', 'git_status', '[]'), call('id', 'git_status', null), call('id', 'git_status', '{"__proto__":{}}'),
    call('id', 'list_files', Object.create({ path: 'private' })),
  ];
  for (const item of malformed) {
    const context = setup(reply([call('first', 'create_file', { path: 'x', content: 'private' }), item]));
    const final = await runHubLoop('task', opts, context);
    expect(final.ok).toBe(false);
    expect(JSON.stringify(final)).not.toContain('private');
    expect(context.execute).not.toHaveBeenCalled();
  }
  const context = setup(reply([call('id')]));
  const final = await runHubLoop('task', opts, { ...context, tools: [tools[0]] });
  expect(final.ok).toBe(false);
  expect(context.execute).not.toHaveBeenCalled();
});

it('requires a successful operation and does not treat standalone help as a completed task', async () => {
  const help = 'AGENT_HUB_REQUEST {"kind":"manual","question":"确认？"}';
  const final = await runHubLoop('task', opts, setup(reply(undefined, { text: help })));
  expect(final).toMatchObject({ ok: false, text: help });
  expect(await runHubLoop('task', opts, setup(reply()))).toMatchObject({ ok: false, text: '' });
  const failed = setup(reply([call('first')]), reply());
  failed.execute.mockResolvedValue({ ok: false, output: 'not a repository' });
  expect((await runHubLoop('task', opts, failed)).ok).toBe(false);
  const noText = setup(reply([call('first')]), reply(undefined, { text: '   ' }));
  expect((await runHubLoop('task', opts, noText)).ok).toBe(false);
});

it('requires a read of the exact target and feeds back non-unique replacement failures for correction', async () => {
  const edit = { path: 'a', oldText: 'x', newText: 'y' };
  const context = setup(
    reply([call('1', 'read_file', { path: 'b' }), call('2', 'edit_file', edit)]),
    reply([call('3', 'read_file', { path: 'a' })]),
    reply([call('4', 'edit_file', edit)]),
    reply([call('5', 'edit_file', { ...edit, oldText: 'unique x' })]),
    reply(),
  );
  context.execute.mockImplementation(async ({ id }) =>
    id === '4' ? { ok: false, output: '匹配不唯一' } : { ok: true, output: 'OK' });
  const final = await runHubLoop('task', { ...opts, usageTag: { kind: 'repair' } }, context);
  expect(final.ok).toBe(true);
  expect(context.execute.mock.calls.map(([c]) => c.id)).toEqual(['1', '3', '4', '5']);
  expect(context.turn.mock.calls[1][0].messages.at(-1)?.content).toContain('read_file');
  expect(context.turn.mock.calls[3][0].messages.at(-1)?.content).toMatch(/失败[\s\S]*不唯一/);
});

it('cannot hide a failed write or failed check behind an unrelated successful operation', async () => {
  for (const failed of [
    call('a', 'create_file', { path: 'a', content: 'private' }), call('a', 'run_check', { task: 'build' }),
  ]) {
    const context = setup(reply([failed, call('b')]), reply());
    context.execute.mockResolvedValueOnce({ ok: false, output: 'private' });
    const final = await runHubLoop('task', opts, context);
    expect(final.ok).toBe(false);
    expect(JSON.stringify(final)).not.toContain('private');
  }
});

it('stops on denial inside a batch, even under full worker access, with no further inference', async () => {
  const context = setup(reply([call('test', 'run_check', { task: 'test' }), call('late')], { tokens: 7 }));
  context.execute.mockResolvedValue({ ok: false, denied: true, output: 'private' });
  const final = await runHubLoop('task', { ...opts, workerAccess: 'full' }, context);
  expect(final).toMatchObject({ ok: false, tokens: 7, dispatched: true });
  expect(final.error).toMatch(/未获批准/);
  expect(final.errorKind).toBe('denied');
  expect(JSON.stringify(final)).not.toContain('private');
  expect(context.turn).toHaveBeenCalledTimes(1);
  expect(context.execute).toHaveBeenCalledTimes(1);
});

it('preserves budget errors by identity and does not retry transport or tool exceptions', async () => {
  const blocked = setup(reply([call('a')]));
  const error = new BudgetExceeded(1, 0);
  blocked.turn.mockImplementationOnce(async () => reply([call('a')])).mockRejectedValueOnce(error);
  await expect(runHubLoop('task', opts, blocked)).rejects.toBe(error);
  expect(blocked.turn).toHaveBeenCalledTimes(2);
  expect(blocked.execute).toHaveBeenCalledTimes(1);

  for (const stage of ['turn', 'execute'] as const) {
    const context = setup(reply([call('a')]), reply());
    context[stage].mockRejectedValueOnce(new Error('private-credential'));
    const final = await runHubLoop('task', opts, context);
    expect(final).toMatchObject({ ok: false, dispatched: true });
    expect(JSON.stringify(final)).not.toContain('private');
    expect(context.turn).toHaveBeenCalledTimes(1);
  }
});

it('counts failed turns, preserves safe diagnostics, and distinguishes no dispatch from partial work', async () => {
  const failed = reply([call('late')], {
    ok: false, error: '接口限流', errorKind: 'rate-limit', tokens: 9, text: 'private', stderr: 'private',
  });
  const context = setup(reply([call('a')], { tokens: 5 }), failed);
  const final = await runHubLoop('task', opts, context);
  expect(final).toMatchObject({ dispatched: true, ok: false, tokens: 14, errorKind: 'rate-limit', error: '接口限流' });
  expect(JSON.stringify(final)).not.toContain('private');
  expect(context.execute).toHaveBeenCalledTimes(1);
  const rejected = { ...failed, tokens: undefined, dispatched: false };
  const before = await runHubLoop('task', opts, setup(rejected));
  expect(before.dispatched).toBe(false);
  expect(before.tokens).toBeUndefined();
  const after = await runHubLoop('task', opts, setup(reply([call('a')], { tokens: 0 }), rejected));
  expect(after).toMatchObject({ dispatched: true, tokens: 0 });
  const unknown = await runHubLoop('task', opts, setup(reply([call('a')], { tokens: NaN }), reply()));
  expect(unknown.tokens).toBeUndefined();
  const overflow = setup(reply([call('a')], { tokens: Number.MAX_SAFE_INTEGER }), reply(undefined, { tokens: 1 }));
  expect((await runHubLoop('task', opts, overflow)).tokens).toBeUndefined();
});

it('cancels blocked inference and running tools promptly, even with late results', async () => {
  for (const stage of ['turn', 'execute'] as const) {
    const controller = new AbortController();
    let notify!: () => void;
    const entered = new Promise<void>(resolve => { notify = resolve; });
    let release!: () => void;
    const paused = new Promise<void>(resolve => { release = resolve; });
    const context = setup(reply([call('a'), call('b')], { tokens: 3 }), reply());
    let child!: AbortSignal;
    context[stage].mockImplementationOnce(async (_value: ToolCall | TurnRequest, signal?: AbortSignal) => {
      child = signal ?? (_value as TurnRequest).signal;
      notify();
      await paused;
      return { ...reply([call('late')]), output: 'private' };
    });
    const job = runHubLoop('task', { ...opts, signal: controller.signal }, context);
    await entered;
    controller.abort(new Error('private'));
    const final = await job;
    expect(child.aborted).toBe(true);
    expect(final.error).toMatch(/取消/);
    expect(final.tokens).toBe(stage === 'turn' ? undefined : 3);
    release();
    await paused;
    expect(context.turn).toHaveBeenCalledTimes(1);
    expect(context.execute).toHaveBeenCalledTimes(stage === 'turn' ? 0 : 1);
  }
});

it('checks cancellation between reporting an activity and invoking the tool', async () => {
  const controller = new AbortController();
  const context = setup(reply([call('a')]));
  const final = await runHubLoop('task', { ...opts, signal: controller.signal, onOutput: () => controller.abort() }, context);
  expect(final.ok).toBe(false);
  expect(context.execute).not.toHaveBeenCalled();
});

it('enforces one deadline across calls, tools and approvals and unwinds the timer', async () => {
  vi.useFakeTimers();
  const context = setup();
  context.turn.mockImplementationOnce(async () => {
    await new Promise(resolve => setTimeout(resolve, 30));
    return reply([call('a')], { tokens: 3 });
  }).mockImplementationOnce(async () => new Promise(() => {}));
  context.execute.mockImplementationOnce(async () => {
    await new Promise(resolve => setTimeout(resolve, 20));
    return { ok: true, output: 'OK' };
  });
  const job = runHubLoop('task', { ...opts, timeoutMs: 100 }, context);
  await vi.advanceTimersByTimeAsync(100);
  const final = await job;
  expect(final).toMatchObject({ ok: false, durationMs: 100, tokens: 3 });
  expect(final.error).toContain('超时');
  expect(context.turn.mock.calls.map(([r]) => r.timeoutMs)).toEqual([100, 50]);
  const waiting = setup(reply([call('check', 'run_check', { task: 'typecheck' }), call('late')]));
  waiting.execute.mockImplementationOnce(async () => new Promise(() => {}));
  const approval = runHubLoop('task', { ...opts, timeoutMs: 50 }, waiting);
  await vi.advanceTimersByTimeAsync(50);
  expect((await approval).error).toContain('超时');
  expect(waiting.execute.mock.calls[0][1].aborted).toBe(true);
  expect(waiting.execute).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

it('caps rounds, total calls, and the size of a single batch before any excess operations', async () => {
  for (const [width, accepted, turns] of [[1, 11, 12], [8, 32, 5], [9, 0, 1]]) {
    const context = setup();
    let i = 0;
    context.turn.mockImplementation(async () => reply(
      Array.from({ length: width }, () => call(String(++i), 'read_file', { path: String(i) })),
      { tokens: 1 },
    ));
    const final = await runHubLoop('task', opts, context);
    expect(final.ok).toBe(false);
    expect(final.error).toContain('上限');
    expect(context.turn).toHaveBeenCalledTimes(turns);
    expect(context.execute).toHaveBeenCalledTimes(accepted);
    expect(final.tokens).toBe(turns);
  }
});

it('blocks duplicate IDs and repeated calls despite new IDs and reordered arguments', async () => {
  const repeatedId = setup(reply([call('a')]), reply([call('a', 'git_diff')]));
  expect((await runHubLoop('task', opts, repeatedId)).ok).toBe(false);
  expect(repeatedId.execute).toHaveBeenCalledTimes(1);
  for (const [name, args] of [
    ['search_files', { path: 'a', query: 'b' }], ['create_file', { path: 'a', content: 'b' }],
  ] as const) {
    const reversed = Object.fromEntries(Object.entries(args).reverse());
    const context = setup(
      reply([call('a', name, args)]), reply([call('b', name, JSON.stringify(reversed))]),
      reply([call('c', name, args)]), reply(),
    );
    const final = await runHubLoop('task', opts, context);
    expect(final.error).toContain('重复');
    expect(context.execute).toHaveBeenCalledTimes(2);
  }
});

it('bounds context, preserving original instructions and complete pairs when old groups expire', async () => {
  const context = setup();
  let i = 0;
  context.turn.mockImplementation(async () => {
    if (i === 10) return reply(undefined, { text: 'x'.repeat(40_000) });
    return reply([call(String(++i), 'read_file', { path: String(i) }), call('diff' + i, 'git_diff', { path: String(i) })],
      { text: 'y'.repeat(20_000) });
  });
  context.execute.mockResolvedValue({ ok: true, output: '\u0001'.repeat(100_000) });
  const final = await runHubLoop('task', opts, context);
  expect(final.ok).toBe(true);
  expect(final.text.length).toBeLessThanOrEqual(16_000);
  expect(final.text).toContain('截断');
  for (const [{ messages }] of context.turn.mock.calls) {
    expect(Buffer.byteLength(JSON.stringify(messages))).toBeLessThanOrEqual(128 * 1024);
    expect(messages.slice(0, 2)).toEqual(context.turn.mock.calls[0][0].messages);
    for (let j = 2; j < messages.length; j += 3) {
      const assistant = messages[j];
      if (assistant.role !== 'assistant') throw Error('lost call');
      for (const [k, { id, name }] of assistant.calls.entries()) {
        const answer = messages[j + 1 + k];
        expect(answer).toMatchObject({ role: 'tool', id, name });
        expect(answer.content.length).toBeLessThanOrEqual(8_000);
        expect(answer.content).toContain('截断');
      }
    }
  }
  const last = context.turn.mock.calls.at(-1)![0].messages;
  expect(last.length).toBeLessThan(2 + 10 * 3);
  expect(last.at(-1)).toMatchObject({ role: 'tool', id: 'diff10' });
});

it('accepts the exact byte and ID limits but refuses a batch that cannot fit before any write', async () => {
  const path = '文件';
  const remaining = 32 * 1024 - Buffer.byteLength(JSON.stringify({ path, content: '' }));
  const content = 'x'.repeat(remaining);
  const exact = call('i'.repeat(128), 'create_file', { path, content });
  const context = setup(reply([exact]), reply());
  expect((await runHubLoop('task', opts, context)).ok).toBe(true);
  expect(context.execute.mock.calls[0][0]).toEqual(exact);
  const tooBig = setup(reply([call('a', 'create_file', { path, content: content + 'x' })]));
  expect((await runHubLoop('task', opts, tooBig)).ok).toBe(false);
  expect(tooBig.execute).not.toHaveBeenCalled();
  const oversizedBatch = setup(reply(
    ['a', 'b', 'c', 'd'].map(id => call(id, 'create_file', { path: id, content })),
  ));
  expect((await runHubLoop('task', opts, oversizedBatch)).error).toContain('上下文');
  expect(oversizedBatch.execute).not.toHaveBeenCalled();
});

it('allows fresh reads and approved checks after edits and requires a new read before another edit', async () => {
  const read = (id: string) => call(id, 'read_file', { path: 'file' });
  const edit = (id: string, oldText: string, newText: string) => call(id, 'edit_file', { path: 'file', oldText, newText });
  const check = (id: string) => call(id, 'run_check', { task: 'test' });
  const context = setup(
    reply([read('r1'), check('c1')]), reply([edit('e1', 'a', 'b'), check('c2')]),
    reply([edit('skip', 'b', 'c')]), reply([read('r2')]), reply([edit('e2', 'b', 'c')]),
    reply([read('r3'), check('c3')]), reply(),
  );
  context.execute.mockImplementation(async ({ id }) => ({ ok: id !== 'c2', output: id === 'c2' ? 'one failure' : 'OK' }));
  expect((await runHubLoop('task', opts, context)).ok).toBe(true);
  expect(context.execute.mock.calls.map(([c]) => c.id)).toEqual(['r1', 'c1', 'e1', 'c2', 'r2', 'e2', 'r3', 'c3']);
});
