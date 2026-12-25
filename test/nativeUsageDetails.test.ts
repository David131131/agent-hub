import { it, expect, vi } from 'vitest';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync, rmSync } from 'node:fs';
import { codexEvents, usageReportFor, reportedTokens } from '../src/core/adapters/usage.js';
import { execUsage, trackCodex, codexTurnUsage, type CodexMeter } from '../src/core/workSessions/native/codexUsage.js';
import { GeminiAdapter, ClaudeAdapter, CodexAdapter, ConfigSchema, Hub } from '../src/core/index.js';
import { usageReport } from '../src/core/usageStore.js';
import { WorkCenter } from '../desktop/electron/workSessions/center.js';
import { ProjectSessions } from '../desktop/electron/sessions.js';
import { workspacePaths } from '../desktop/electron/workspaces.js';
import { fakeBin, makeRepo, MockAdapter, tempDir, git } from './helpers.js';

const version = 'codex-cli 0.179.0';
const thread = randomUUID();
const full = (m: number) => ({
  totalTokens: 108 * m,
  inputTokens: 100 * m,
  outputTokens: 8 * m,
  cachedInputTokens: 30 * m,
  reasoningOutputTokens: m,
});
const turn = (m: number) => usageReportFor(full(m), 'codex', 'turn');
const bound = (state: CodexMeter, resumeId?: string) => trackCodex({ mode: 'worker', cwd: '/fake', resumeId }, state);

it('projects cache overlap, separate writes and reasoning without charging subsets twice', () => {
  expect(turn(1)).toEqual({
    tokens: 108,
    tokenUsage: {
      scope: 'turn',
      input: 100,
      output: 8,
      cacheRead: 30,
      reasoning: 1,
      cacheInInput: true,
      reasoningInOutput: true,
    },
  });
  expect(
    usageReportFor(
      { input_tokens: 1, output_tokens: 5, cache_read_input_tokens: 23, cache_creation_input_tokens: 11 },
      'claude',
      'turn',
    ),
  ).toEqual({
    tokens: 40,
    tokenUsage: { scope: 'turn', input: 1, output: 5, cacheRead: 23, cacheWrite: 11, cacheInInput: false },
  });
  expect(
    usageReportFor(
      {
        prompt_tokens: 21,
        prompt_tokens_details: { cached_tokens: 9 },
        completion_tokens: 12,
        completion_tokens_details: { reasoning_tokens: 3 },
      },
      'compatible',
      'request',
    ),
  ).toEqual({
    tokens: 33,
    tokenUsage: {
      scope: 'request',
      input: 21,
      output: 12,
      cacheRead: 9,
      reasoning: 3,
      cacheInInput: true,
      reasoningInOutput: true,
    },
  });
  expect(
    usageReportFor(
      {
        promptTokenCount: 11,
        cachedContentTokenCount: 5,
        candidatesTokenCount: 10,
        thoughtsTokenCount: 4,
        toolUsePromptTokenCount: 2,
      },
      'gemini',
      'request',
    ),
  ).toEqual({
    tokens: 27,
    tokenUsage: {
      scope: 'request',
      input: 11,
      output: 10,
      cacheRead: 5,
      reasoning: 4,
      cacheInInput: true,
      reasoningInOutput: false,
    },
  });
});
it('leaves invalid, missing and overflow counters absent, keeps actual zero and trusts explicit totals', () => {
  expect(usageReportFor({ output_tokens: 0, private: 'secret' }, 'other', 'turn')).toEqual({
    tokenUsage: { scope: 'turn', output: 0 },
  });
  expect(reportedTokens({ input_tokens: Number.MAX_SAFE_INTEGER, output_tokens: 1 })).toBeUndefined();
  expect(usageReportFor({ total_tokens: 300, input_tokens: 9, output_tokens: 5 }, 'other', 'turn').tokens).toBe(300);
  for (const bogus of [
    null,
    [],
    {},
    true,
    -1,
    1.1,
    Infinity,
    '42',
    { input_tokens: -3, output_tokens: '5' },
    { total_tokens: 1.3, completion_tokens: NaN },
  ]) {
    expect(usageReportFor(bogus, 'compatible', 'request')).toEqual({});
  }
});
it('only consumes terminal CLI counters, preserving partial UTF-8 lines and failed reports without summing replays', () => {
  const stream = codexEvents();
  stream.push(
    '{"type":"item.completed","item":{"type":"reasoning","text":"secret"},"usage":{"total_tokens":999}}\n',
    'stdout',
  );
  const event = JSON.stringify({
    type: 'turn.failed',
    usage: { input_tokens: 40, cached_input_tokens: 4, output_tokens: 1 },
    error: { message: 'failed' },
  });
  stream.push(event.slice(0, 6), 'stdout');
  stream.push(event.slice(6) + '\n' + event, 'stdout');
  const result = stream.finish();
  expect(result).toMatchObject({ tokens: 41, tokenUsage: { input: 40, cacheRead: 4, output: 1 }, error: 'failed' });
  expect(JSON.stringify(result)).not.toContain('secret');
});
it('binds cumulative exec usage only to the exact recognized version and thread, including a persisted resume', () => {
  const fresh: CodexMeter = { version };
  expect(execUsage(bound(fresh), thread, turn(1))).toEqual(turn(1));
  const state = JSON.parse(JSON.stringify(fresh)) as CodexMeter;
  expect(execUsage(bound(state, thread), thread, turn(3))).toEqual({
    tokens: 216,
    tokenUsage: { ...turn(2).tokenUsage, scope: 'delta' },
  });
  expect(execUsage(bound(state, thread), thread, turn(3))).toMatchObject({
    tokens: 0,
    tokenUsage: { scope: 'delta', input: 0, cacheRead: 0 },
  });
  expect(execUsage(bound(state, thread), thread, turn(1))).toMatchObject({
    tokens: 108,
    tokenUsage: { scope: 'unknown' },
  });
  expect(state.total).toBeUndefined();
  expect(execUsage(bound(state, thread), thread, turn(2))).toMatchObject({
    tokens: 216,
    tokenUsage: { scope: 'unknown' },
  });
  expect(execUsage(bound(fresh), randomUUID(), turn(2))).toMatchObject({ tokens: 216, tokenUsage: { scope: 'turn' } });
});
it('never subtracts across a missing, inconsistent or unverified baseline', () => {
  for (const sample of [
    { version: '0.180.0', thread },
    { version, thread: randomUUID() },
    { version: undefined, thread },
  ]) {
    const state = { ...sample, total: { tokens: 108 } };
    expect(execUsage(bound(state, thread), thread, turn(2))).toMatchObject({
      tokens: 216,
      tokenUsage: { scope: 'unknown' },
    });
  }
  const state = { version, thread, total: { tokens: 108, cacheRead: 40 } };
  for (const receipt of [undefined, randomUUID()]) {
    expect(execUsage(bound(state, thread), receipt, turn(3))).toMatchObject({
      tokens: 324,
      tokenUsage: { scope: 'unknown' },
    });
  }
  const reset = usageReportFor({ ...full(3), cachedInputTokens: 1 }, 'codex', 'turn');
  expect(execUsage(bound(state, thread), thread, reset)).toMatchObject({
    tokens: 324,
    tokenUsage: { scope: 'unknown' },
  });
});
it('projects one app-server turn, handling duplicate, missing, malformed and out-of-order updates', () => {
  const feed = codexTurnUsage();
  for (const raw of [null, {}, { last: full(2) }, { total: full(1), last: full(2) }]) feed.update(raw);
  expect(feed.result()).toEqual({});
  for (const n of [9, 9, 8, 10, 12]) feed.update({ total: full(n), last: full(1) });
  expect(feed.result()).toEqual({ tokens: 432, tokenUsage: { ...turn(4).tokenUsage, scope: 'delta' } });
  const sparse = codexTurnUsage();
  sparse.update({ total: { totalTokens: 15 }, last: { totalTokens: 4 } });
  sparse.update({ total: full(2), last: full(1) });
  expect(sparse.result()).toEqual({ tokens: 205, tokenUsage: { scope: 'delta' } });
});
it('uses only official Gemini and Claude result envelopes, keeps unknown resumed scope, and retains usage on errors', async () => {
  const root = tempDir(),
    config = ConfigSchema.parse({}).agents;
  try {
    const bin = fakeBin(
      root,
      'billing',
      `
 const args=process.argv.slice(2);
 const answer={result:'ok',response:'ok',usage:{input_tokens:12,output_tokens:4,cache_read_input_tokens:5},usageMetadata:{totalTokenCount:99999}};
 if(args.includes('metadata')){delete answer.usage;answer.usageMetadata={promptTokenCount:24,candidatesTokenCount:5,cachedContentTokenCount:12,thoughtsTokenCount:3,totalTokenCount:32}}
 if(args.includes('failed')){answer.status='failed';answer.error='failed';process.exitCode=1}
 console.log(JSON.stringify(answer));
 `,
    );
    const gemini = new GeminiAdapter({ ...config.gemini, bin });
    const claude = new ClaudeAdapter({ ...config.claude, bin });
    const opts = { mode: 'readonly' as const, cwd: root };
    expect(await gemini.run('metadata', opts)).toMatchObject({
      tokens: 32,
      tokenUsage: { scope: 'request', cacheRead: 12, reasoning: 3 },
    });
    expect(await gemini.run('failed', { ...opts, resumeId: 'conv-1' })).toMatchObject({
      ok: false,
      tokens: 16,
      tokenUsage: { scope: 'unknown' },
    });
    expect(await claude.run('ok', opts)).toMatchObject({
      ok: true,
      tokens: 21,
      tokenUsage: { scope: 'turn', cacheRead: 5 },
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
it('persists the verified exec baseline over a new WorkCenter without exposing it or a transcript to IPC and usage', async () => {
  const home = tempDir(),
    dir = makeRepo();
  vi.stubEnv('AGENT_HUB_HOME', home);
  let projects: ProjectSessions | undefined;
  try {
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({ lead: 'codex', enabledAgents: ['codex'], review: false }),
    );
    const bin = fakeBin(
      home,
      'exec-fixture',
      `
 const fs=require('node:fs'),args=process.argv.slice(2),resume=args.includes('resume');
 if(!args.includes('--sandbox')||!args.includes('workspace-write')||!args.includes('gpt-5')||!args.includes('model_reasoning_effort="high"'))process.exit(3);
 if(resume&&args.at(-1).includes('REQ_ONE'))process.exit(4);
 const id='${thread}';
 const event=data=>console.log(JSON.stringify(data));
 event({type:'thread.started',thread_id:id});event({type:'turn.started'});
 fs.writeFileSync('foo.txt',resume?'two':'one');
 const reply='a'.repeat(760)+'\\npassword=private-value\\nEND_MARKER';
 event({type:'item.completed',item:{type:'agent_message',text:reply}});
 event({type:'turn.completed',usage:{input_tokens:resume?300:100,cached_input_tokens:resume?90:30,output_tokens:resume?24:8}});
 `,
    );
    const cli = new CodexAdapter({
      ...ConfigSchema.parse({}).agents.codex,
      bin,
      model: 'gpt-5',
      effort: 'high',
      workerSandbox: 'workspace-write',
    });
    const mock = new MockAdapter('codex', (p, o) => cli.run(p, o), { version });
    const open = async () => {
      const owner = new ProjectSessions(
        () => {},
        async (path) => Hub.open(path, { adapters: { codex: mock } }),
        async () => true,
      );
      projects = owner;
      await owner.open(dir);
      return new WorkCenter(owner, async () => true);
    };
    const center = await open();
    const { projectKey, members } = center.command(dir, { type: 'list' });
    const fingerprint = members.find((m) => m.id === 'codex')!.fingerprint;
    const { id } = center.command(dir, { type: 'create', member: 'codex', fingerprint, projectKey }).sessions[0];
    const run = async (c: WorkCenter, text: string) => {
      const s = c.command(dir, { type: 'list' }).sessions[0];
      c.command(dir, {
        type: 'run',
        text,
        projectKey,
        id,
        fingerprint,
        lastId: s.rounds.at(-1)?.id,
        candidateId: s.candidateId,
      });
      await vi.waitFor(() => expect(projects?.hasWorkSession(dir)).toBe(false), { timeout: 32000, interval: 50 });
      const view = c.command(dir, { type: 'list' });
      expect(JSON.stringify(view)).not.toContain(thread);
      expect(JSON.stringify(view)).not.toContain('codexUsage');
      const round = view.sessions[0].rounds.at(-1)!;
      expect(round, round.message).toMatchObject({ phase: 'pending', calls: 1, answerTruncated: false });
      expect(round.answer).toContain('END_MARKER');
      expect(round.answer).not.toContain('private-value');
      return round;
    };
    const file = join(workspacePaths(dir).workSessions, id + '.json');
    const first = await run(center, 'REQ_ONE');
    expect(first).toMatchObject({tokens:108,inputTokens:100,includedCacheRead:30});
    expect(JSON.parse(readFileSync(file, 'utf8')).checkout.codexUsage).toMatchObject({
      tokens: 108,
      input: 100,
      cacheRead: 30,
      output: 8,
    });
    // A limit or an approval can still reject after source preparation but
    // before the first reservation. It must not burn the previous CLI binding.
    const pending = randomUUID();
    await center.startCoordination(
      dir,
      {
        id: pending,
        conversationId: projects!.states[0].conversationId,
        messageId: randomUUID(),
        projectKey,
        revision: 'a'.repeat(64),
        goal: 'rejected continuation',
        base: git(dir, 'rev-parse', 'HEAD'),
        ref: 'refs/heads/main',
        callLimit: 1,
        minutes: 5,
        expiresAt: Date.now() + 300000,
        combine: false,
        afterFirst: false,
        tasks: [
          {
            taskId: 'R',
            member: 'codex',
            fingerprint,
            title: 'continuation',
            sessionId: id,
            lastId: first.id,
            candidateId: first.id,
            candidateHead: first.head,
            label: 'Codex',
            prompt: 'REQ_DENIED',
            reason: 'test',
          },
        ],
      },
      {
        claim: () => {},
        validate: async () => {
          const latest = center.command(dir, { type: 'list' }).sessions[0].rounds.at(-1)!;
          if (latest.id !== first.id && latest.approvedAt) throw Error('已取消后续调用。');
        },
      },
    );
    await vi.waitFor(() => expect(center.isCoordinating(dir)).toBe(false), { timeout: 25000 });
    expect(await center.coordinationStatus(dir, pending)).toMatchObject({ calls: 0, phase: 'stopped' });
    expect(mock.calls).toHaveLength(1);
    expect(JSON.parse(readFileSync(file, 'utf8')).checkout).toMatchObject({
      nativeId: thread,
      codexUsage: { tokens: 108 },
    });
    expect(await run(await open(), 'REQ_TWO')).toMatchObject({ tokens: 216, inputTokens: 200, includedCacheRead: 60, continuity: 'verified' });
    expect(JSON.parse(readFileSync(file, 'utf8')).checkout.codexUsage.tokens).toBe(324);
    expect(mock.calls.map((c) => c.opts.usageTag?.continuation)).toEqual(['fresh', 'native']);
    expect(mock.calls[1].opts.usageTag?.contextChars?.summary).toBe(0);
    const { records } = await usageReport(dir);
    expect(records.map((r) => r.tokens).sort((a, b) => a! - b!)).toEqual([108, 216]);
    expect(JSON.stringify(records)).not.toMatch(/private-value|REQ_ONE|REQ_TWO|END_MARKER/);
  } finally {
    projects?.stopAll();
    vi.unstubAllEnvs();
    for (const p of [home, dir]) rmSync(p, { force: true, recursive: true, maxRetries: 3 });
  }
}, 60000);
