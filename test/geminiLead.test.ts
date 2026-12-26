import { afterEach, expect, it } from 'vitest';
import { join } from 'node:path';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { parseAntigravity, planningHint } from '../src/core/adapters/antigravity.js';
import { GeminiAdapter } from '../src/core/adapters/gemini.js';
import { ConfigSchema } from '../src/core/config.js';
import { leadReplySchema } from '../src/core/plan.js';
import { LeadSession } from '../src/core/lead.js';
import { scoreSchema } from '../src/core/studio.js';
import type { AgentRunOptions } from '../src/core/types.js';
import { fakeBin, tempDir } from './helpers.js';

const json = JSON.stringify;
const opts: AgentRunOptions = { mode: 'readonly', cwd: '/tmp', schema: leadReplySchema(['gemini'], true) };
const usage = {
  input_tokens: 18397,
  output_tokens: 1161,
  thinking_tokens: 264,
  cache_read_tokens: 22235,
  total_tokens: 19558,
};
const task = {
  id: 'A',
  title: 'lookup',
  agent: null,
  instructions: 'return quantity',
  acceptance: 'test missing SKU',
  type: 'general',
  dependsOn: [],
};
const answer = { reply: 'I will add lookup', plan: { goal: 'lookup', summary: 'lookup', tasks: [task] } };
const packet = { status: 'SUCCESS', conversation_id: 'native-1', usage };
const final = { ...packet, structured_output: answer, response: json(answer) };
const parse = (input: unknown, changes: Partial<AgentRunOptions> = {}) =>
  parseAntigravity(typeof input === 'string' ? input : json(input), { ...opts, ...changes });

it.each([
  ['native structured object', { structured_output: answer }],
  ['encoded structured result', { structured_output: json(answer) }],
  ['JSON body', { response: json(answer) }],
  ['body as object', { response: answer }],
  ['a single fenced body', { response: '```json\r\n' + json(answer) + '\r\n```' }],
  ['usable body and invalid structured value', { response: json(answer), structured_output: '{' }],
  ['structured answer and plain summary', { response: 'summary', structured_output: answer }],
  ['terminal result event', { type: 'result', subtype: 'success', result: json(answer) }],
] as const)('validates %s against the caller schema', (_, response) => {
  const r = parse({ ...packet, ...response });
  expect(r.problem).toBeUndefined();
  expect(r.structured).toEqual(answer);
  expect(r.sessionId).toBe('native-1');
  expect(r.tokens).toBe(19558);
  expect(r.tokenUsage).toEqual({ scope: 'turn', input: 18397, output: 1161, cacheRead: 22235, reasoning: 264 });
});
it('preserves chat, assistance, worker text and original media schemas', () => {
  for (const reply of ['answer', 'AGENT_HUB_REQUEST {"kind":"input","question":"Which file?"}']) {
    const value = { reply, plan: null };
    expect(parse({ response: json(value) }).structured).toEqual(value);
  }
  const notes = { notes: [{ pitch: 44, start: 0, duration: 1, velocity: 1, voice: 'keys' }] };
  expect(parse({ structured_output: notes }, { schema: scoreSchema, isolatedMedia: true }).structured).toEqual(notes);
  expect(parse({ response: 'native tool result' }, { schema: undefined, mode: 'worker' }).text).toBe(
    'native tool result',
  );
});
it('reads the terminal record once after a tool and ignores JSON in tool messages', () => {
  const first = {
    type: 'tool_result',
    response: json({ ...answer, reply: 'ignore' }),
    conversation_id: 'tool',
    usage: { total_tokens: 99999 },
  };
  for (const output of [
    [json(first), json(final), json(final)].join('\n'),
    'Warning: test\n' + json(first) + '\n' + json(final, null, 2),
  ]) {
    const parsed = parse(output, { resumeId: 'native-1' });
    expect(parsed).toMatchObject({
      sessionId: 'native-1',
      tokens: 19558,
      structured: answer,
      tokenUsage: { scope: 'unknown' },
    });
  }
  expect(parse(first)).toMatchObject({ structured: undefined, sessionId: undefined });
  expect(parse(first).tokens).toBeUndefined();
});
it('allows 8 authorized tasks only where the supplied schema does', () => {
  const tasks = Array.from({ length: 8 }, (_, i) => ({ ...task, id: 'step-' + i }));
  const input = { ...packet, structured_output: { ...answer, plan: { ...answer.plan, tasks } } };
  expect(parse(input).structured).toBeUndefined();
  expect(parse(input, { schema: leadReplySchema(['gemini']) }).structured).toEqual(input.structured_output);
});
const badTasks = [
  { ...task, instructions: '  ' },
  { ...task, acceptance: undefined },
  { ...task, agent: 'other' },
  { ...task, dependsOn: ['missing'] },
  { ...task, dependsOn: [task.id] },
  { ...task, type: 'fake' },
  { ...task, extra: 'not in schema' },
];
it.each(badTasks.map((t, i) => [i, t] as const))('rejects an incomplete or inconsistent task (%s)', (_, t) => {
  const bad = { ...answer, plan: { ...answer.plan, tasks: [t] } };
  expect(parse({ ...packet, response: json(bad) })).toMatchObject({
    tokens: 19558,
    structured: undefined,
    sessionId: undefined,
  });
});
it.each([
  ['empty', packet],
  ['an opaque response', { ...packet, response: 'ok' }],
  ['mixed tool/answer text', { ...packet, response: 'tool result ' + json(answer) }],
  ['a truncated answer', { ...packet, response: json(answer).slice(0, -1) }],
  ['a nested object', { ...packet, output: { structured_output: answer } }],
  ['conflicting answers', { ...final, response: json({ reply: 'different', plan: null }) }],
  ['a failed completion', { ...final, status: 'ERROR' }],
  ['a cancelled call', { ...final, finished_reason: 'CANCELLED' }],
  ['length limit', { ...final, finish_reason: 'MAX_TOKENS' }],
  ['result subtype error', { ...final, type: 'result', subtype: 'error_during_execution' }],
  ['a trailing error', json(final) + '\n' + json({ type: 'error', error: { message: 'failed' } })],
  ['partial terminal JSON', json(final) + '\n{"usage":'],
  ['a second result', json(final) + '\n' + json({ ...packet, structured_output: { reply: 'other', plan: null } })],
  ['an invalid ID', { ...final, conversation_id: 'last' }],
] as const)('does not accept %s as a final plan', (_, value) => {
  const result = parse(value);
  expect(result.problem).toBeTruthy();
  expect(result.structured).toBeUndefined();
  expect(result.sessionId).toBeUndefined();
  expect(result.tokens).toBe(19558);
});
it('does not borrow a conversation ID from usage packets', () => {
  const id = { type: 'usage', conversation_id: 'native-1', usage };
  for (const value of [{ ...final, conversation_id: 'other' }, json(id) + '\n' + json({ response: json(answer) })]) {
    const result = parse(value, { resumeId: 'native-1' });
    expect(result).toMatchObject({
      structured: undefined,
      sessionId: undefined,
      tokens: 19558,
      tokenUsage: { scope: 'unknown' },
    });
  }
});
it('retains valid zero and metadata counters without inferring nonexistent totals', () => {
  expect(
    parse({ ...final, usage: { cache_read_tokens: 0, thinking_tokens: 0, output_tokens: '5' } }).tokenUsage,
  ).toEqual({ scope: 'turn', cacheRead: 0, reasoning: 0 });
  expect(parse({ ...final, usage: { thinking_tokens: -1, cache_read_tokens: '1' } }).tokenUsage).toBeUndefined();
  expect(
    parse({ ...final, usage: null, usageMetadata: { totalTokenCount: 7, promptTokenCount: 2, thoughtsTokenCount: 4 } }),
  ).toMatchObject({ tokens: 7, tokenUsage: { scope: 'request', input: 2, reasoning: 4 } });
});

const config = ConfigSchema.parse({}).agents.gemini;
it('adds the planning guidance only to read-only Lead requests without removing images or resume options', () => {
  const adapter = new GeminiAdapter({
    ...config,
    model: 'gemini-helium-medium',
    effort: 'xhigh',
    extraArgs: ['--unsafe-worker'],
  });
  const args = adapter.buildArgs('user', {
    ...opts,
    systemPrompt: 'project',
    resumeId: 'native-1',
    images: ['/tmp/images/one.png'],
  });
  expect(args).toEqual(
    expect.arrayContaining([
      '--conversation',
      'native-1',
      '--json-schema',
      '--mode',
      'plan',
      '--sandbox',
      '--disable-slash-commands',
      'gemini-helium-xhigh',
      '--add-dir',
      '/tmp/images',
    ]),
  );
  expect(args.join(' ')).not.toMatch(/--unsafe-worker|--dangerously-skip-permissions/);
  for (const value of ['project', planningHint, '/tmp/images/one.png', 'user']) expect(args[1]).toContain(value);
  for (const changes of [
    { mode: 'worker' as const, workerAccess: 'auto' as const },
    { schema: scoreSchema },
    { schema: undefined },
  ]) {
    expect(adapter.buildArgs('original', { ...opts, ...changes })[1]).toBe('original');
  }
});
let root: string | undefined;
afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  root = undefined;
});
function fixture(value: unknown, exit = 0, stderr = '') {
  root = tempDir();
  const trace = join(root, 'calls');
  const bin = fakeBin(
    root,
    'agy',
    `
   require('node:fs').appendFileSync(${json(trace)},'1');
   console.error(${json(stderr)});
   console.log(${json(json(value))});
   process.exitCode=${exit};
 `,
  );
  return { cli: new GeminiAdapter({ ...config, bin }), trace, cwd: root };
}
it('rejects unsafe aliases before dispatch', async () => {
  const cli = new GeminiAdapter({ ...config, bin: '/not-started' });
  expect(await cli.run('x', { ...opts, resumeId: 'latest' })).toMatchObject({
    ok: false,
    dispatched: false,
    exitCode: null,
  });
});
it('does not trigger transcript replay from stderr following an empty native response', async () => {
  const { cli, trace, cwd } = fixture(packet, 0, 'no conversation found');
  const session = new LeadSession(cli, cwd, 'plan');
  session.sessionId = 'native-1';
  await expect(session.send('add SKU')).rejects.toThrow(/Gemini 未能生成有效计划/);
  expect(readFileSync(trace, 'utf8')).toBe('1');
  expect(session.sessionId).toBe('native-1');
});
it('rejects a nonzero exit even with a complete plan and preserves only safe failure diagnostics', async () => {
  const { cli, trace, cwd } = fixture(final, 2, 'invalid schema api_key=my-private-secret');
  const r = await cli.run('user', { ...opts, cwd });
  expect(r).toMatchObject({ ok: false, text: '', errorKind: 'service', tokens: 19558, exitCode: 2 });
  expect(r.error).toContain('结构');
  expect(JSON.stringify(r)).not.toMatch(/private-secret|native-1|I will add lookup/);
  expect(readFileSync(trace, 'utf8')).toBe('1');
});
it('keeps explicit native rate-limit diagnostics but never mines an invalid answer for quota instructions', async () => {
  const { cli, cwd } = fixture({ ...packet, status: 'ERROR', error: { code: 429, message: 'private' } });
  expect(await cli.run('user', { ...opts, cwd })).toMatchObject({ ok: false, errorKind: 'rate-limit', tokens: 19558 });
});

it('accepts a single labelled JSON fence but not a second example or damaged JSON', () => {
  const wrapped = 'Plan:\n```json\n' + json(answer) + '\n```\nDone.';
  expect(parse({ ...packet, response: wrapped }).structured).toEqual(answer);
  for (const response of ['{"error":' + wrapped, wrapped + '\n' + wrapped, wrapped + '\n{}'])
    expect(parse({ ...packet, response }).structured).toBeUndefined();
});
it('does not turn quoted quota text from a malformed model reply into a handoff', async () => {
  const { cli, cwd, trace } = fixture({ ...packet, response: 'quota exceeded' });
  expect(await cli.run('user', { ...opts, cwd })).toMatchObject({ ok: false, errorKind: 'service', tokens: 19558 });
  expect(readFileSync(trace, 'utf8')).toBe('1');
});
it('never publishes a plan that arrived along with a tool denial', async () => {
  const { cli, cwd } = fixture({ ...final, denied_actions: [{ display_name: 'private-name' }] });
  const r = await cli.run('user', { ...opts, cwd });
  expect(r).toMatchObject({ ok: false, errorKind: 'denied', text: '', tokens: 19558 });
  expect(r.structured).toBeUndefined();
  expect(JSON.stringify(r)).not.toContain('private-name');
});
it('rejects a pre-cancelled command without opening a process', async () => {
  const { cli, cwd, trace } = fixture(final);
  const signal = AbortSignal.abort();
  const r = await cli.run('user', { ...opts, cwd, signal });
  expect(r).toMatchObject({ ok: false, text: '', error: '已取消', dispatched: false });
  expect(existsSync(trace)).toBe(false);
  expect(r.structured).toBeUndefined();
});
