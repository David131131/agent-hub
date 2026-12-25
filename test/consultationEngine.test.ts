import { expect, it, vi } from 'vitest';
import { join } from 'node:path';
import { runConsultation } from '../src/core/consultations/index.js';
import type { ConsultationTurn } from '../src/core/consultation.js';
import type { AgentId, AgentRunResult } from '../src/core/types.js';
import { MockAdapter } from './helpers.js';

function turn(agent: AgentId = 'claude', result: Partial<AgentRunResult> = { text: '是的' }) {
  const adapter = new MockAdapter(agent, () => result);
  const ac = new AbortController();
  const request: ConsultationTurn = {
    adapter,
    agent,
    cwd: process.cwd(),
    topicId: 'topic-private-id',
    text: '请独立说明优缺点。',
    history: [
      { role: 'user', text: '话题上一问' },
      { role: 'assistant', text: '话题上一答' },
    ],
    timeoutMs: 9300,
    signal: ac.signal,
  };
  return {
    adapter,
    ac,
    request,
    send: (changes: Partial<ConsultationTurn> = {}) => runConsultation({ ...request, ...changes }),
  };
}

it.each([
  ['claude@设计', 'abc-123'],
  ['gemini', 'conv-42'],
  ['dsh', 'session-gamma'],
] as const)('resumes only %s with its own native id and no transcript', async (agent, resumeId) => {
  const { send, request, adapter } = turn(agent, { sessionId: resumeId, text: '答复', tokens: 12 });
  const response = await send({ resumeId });
  expect(response).toMatchObject({ ok: true, text: '答复', sessionId: resumeId, tokens: 12 });
  expect(adapter.calls).toHaveLength(1);
  const { prompt, opts } = adapter.calls[0];
  expect(prompt).toContain(request.text);
  expect(prompt).not.toMatch(/话题上一|topic-private-id/);
  expect(opts).toMatchObject({
    cwd: request.cwd,
    mode: 'readonly',
    timeoutMs: 9300,
    resumeId,
    usageTag: { kind: 'consultation', taskId: request.topicId },
  });
  expect(opts.signal).toBe(request.signal);
  expect(opts.workerAccess).toBeUndefined();
  expect(opts.schema).toBeUndefined();
  expect(opts.isolatedMedia).toBeUndefined();
});
it.each(['codex', 'codex@后端', 'kimi', 'compatible', 'ollama', 'lmstudio', 'qwen'] as const)(
  'uses a bounded transcript without native sessions for %s',
  async (agent) => {
    const { send, adapter, request } = turn(agent, { text: '答复', sessionId: 'fake' });
    const result = await send({
      history: [
        { role: 'user', text: '遥远话题' },
        ...Array.from({ length: 40 }, () => ({ role: 'assistant' as const, text: '旧'.repeat(5000) })),
        ...request.history,
      ],
    });
    expect(result.sessionId).toBeUndefined();
    const { prompt, opts } = adapter.calls[0];
    expect(opts.resumeId).toBeUndefined();
    expect(prompt).toContain('话题上一问');
    expect(prompt).toContain('话题上一答');
    expect(prompt).toContain(request.text);
    expect(prompt).not.toContain('遥远话题');
    expect(prompt.length).toBeLessThan(17000);
  },
);
it('projects only history role and text, and does not pass through unexpected options', async () => {
  const { send, request, adapter } = turn();
  const malicious = {
    ...request,
    history: [{ role: 'user' as const, text: '普通历史', files: ['private-path'], token: 'private-key' }],
    mode: 'worker',
    workerAccess: 'full',
    schema: {},
    systemPrompt: 'unsafe instructions',
    usageTag: { kind: 'task' },
  };
  await send(malicious);
  const { prompt, opts } = adapter.calls[0];
  expect(prompt).toContain('普通历史');
  expect(JSON.stringify([prompt, opts])).not.toMatch(/private-path|private-key|unsafe instructions/);
  expect(opts.mode).toBe('readonly');
  expect(opts.workerAccess).toBeUndefined();
  expect(opts.schema).toBeUndefined();
  expect(opts.usageTag?.kind).toBe('consultation');
});
it('forwards only the current selected image list and only to members with image support', async () => {
  const images = [join(process.cwd(), 'input-1.png')];
  const { send, adapter } = turn('gemini');
  await send({ images });
  expect(adapter.calls[0].opts.images).toEqual(images);
  expect(adapter.calls[0].prompt).not.toContain(images[0]);
  const other = turn('dsh');
  expect(await other.send({ images })).toMatchObject({ ok: false, dispatched: false });
  expect(other.adapter.calls).toHaveLength(0);
});
it.each(['--last', 'latest', '../other', 'x\ny', 'a'.repeat(1024), 'a b', ''])(
  'rejects ambiguous resume identifiers before dispatch (%s)',
  async (resumeId) => {
    const { send, adapter } = turn();
    expect(await send({ resumeId })).toMatchObject({ ok: false, dispatched: false });
    expect(adapter.calls).toHaveLength(0);
  },
);
it('blocks invalid inputs and a different member before calling an adapter', async () => {
  const { send, adapter } = turn('claude@写作');
  for (const change of [
    { agent: 'claude' as const },
    { topicId: '' },
    { text: ' ' },
    { timeoutMs: 0 },
    { images: ['../private.png'] },
    { images: [join(process.cwd(), 'input.txt')] },
  ]) {
    expect(await send(change)).toMatchObject({ ok: false, dispatched: false });
  }
  expect(adapter.calls).toHaveLength(0);
});
it('does not retry expired native sessions or forward raw traces', async () => {
  const { send, adapter } = turn('claude', {
    ok: false,
    error: 'session not found',
    errorKind: 'auth',
    tokens: 5,
    text: 'sensitive output',
    stdout: 'private stdout',
    stderr: 'private stderr',
    sessionId: 'other',
  });
  const result = await send({ resumeId: 'session-a' });
  expect(result).toMatchObject({
    ok: false,
    error: 'session not found',
    errorKind: 'auth',
    tokens: 5,
    text: '',
    stdout: '',
    stderr: '',
  });
  expect(result.sessionId).toBeUndefined();
  expect(adapter.calls).toHaveLength(1);
});
it('rejects unsolicited session switches and blank replies without another call', async () => {
  for (const result of [
    { sessionId: 'session-b', text: 'wrong reply' },
    { sessionId: 'session-a', text: '  ' },
  ]) {
    const { send, adapter } = turn('claude', result);
    const response = await send({ resumeId: 'session-a' });
    expect(response.ok).toBe(false);
    expect(response.sessionId).toBeUndefined();
    expect(response.text).toBe('');
    expect(adapter.calls).toHaveLength(1);
  }
});
it('keeps explicit pre-dispatch refusal, reported zero and unknown usage distinct', async () => {
  const early = turn('ollama', { ok: false, dispatched: false, error: '不可用' });
  expect(await early.send()).toMatchObject({ ok: false, dispatched: false });
  const counted = turn('ollama', { ok: false, error: '超时', tokens: 0 });
  const value = await counted.send();
  expect(value.dispatched).not.toBe(false);
  expect(value.tokens).toBe(0);
  expect((await turn().send()).tokens).toBeUndefined();
});
it('checks cancellation on entry and after a late result', async () => {
  const first = turn();
  first.ac.abort();
  await expect(first.send()).rejects.toMatchObject({ name: 'AbortError' });
  expect(first.adapter.calls).toHaveLength(0);
  const late = turn();
  const pending = late.send();
  late.ac.abort();
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  expect(late.adapter.calls).toHaveLength(1);
});
it('propagates budget errors without fallback or re-dispatch', async () => {
  const { adapter, send } = turn('gemini');
  const err = Error('预算不足');
  const run = vi.spyOn(adapter, 'run').mockRejectedValue(err);
  await expect(send()).rejects.toBe(err);
  expect(run).toHaveBeenCalledTimes(1);
});

it('retains questions and the latest exact reply once without an extra model request',async()=>{
  const {send,adapter}=turn('codex');
  const long='Distinctive long answer. '.repeat(120);
  const similar=long+'Correction at end.';
  await send({history:[{role:'user',text:long},{role:'assistant',text:long},
    {role:'user',text:'Question 2'},{role:'assistant',text:similar},
    {role:'user',text:'Question 3'},{role:'assistant',text:long}],text:'Keep current text in full.'});
  expect(adapter.calls).toHaveLength(1);
  const {prompt,opts}=adapter.calls[0];
  expect(prompt.split(long)).toHaveLength(4);
  expect(prompt).toContain(similar);
  expect(prompt).toContain('Question 2');
  expect(prompt).toContain('Question 3');
  expect(prompt.endsWith('Keep current text in full.')).toBe(true);
  expect(opts.usageTag?.continuation).toBe('history');
  expect(opts.usageTag?.contextChars?.summary).toBe(prompt.indexOf('当前问题'));
});
