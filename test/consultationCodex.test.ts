import { mkdirSync, existsSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createAdapters } from '../src/core/adapters/index.js';
import { CodexAdapter } from '../src/core/adapters/codex.js';
import { ConfigSchema } from '../src/core/config.js';
import type { ConsultationTurn } from '../src/core/consultation.js';
import { runConsultation, supportsConsultationResume } from '../src/core/consultations/index.js';
import { meteredAdapters, usageReport } from '../src/core/usageStore.js';
import type { CodexMeter } from '../src/core/workSessions/native/codexUsage.js';
import { fakeBin, MockAdapter, tempDir } from './helpers.js';

const version = 'codex-cli 0.179.0';
const thread = '027fb62c-9cc0-4c69-b9b1-cda765f887fd';
const other = '0388dddf-e83c-451f-b7cd-2711189d9365';
const supported = it.runIf(process.platform === 'darwin');
let root: string, cwd: string;

beforeEach(() => {
  root = realpathSync(tempDir('hub-consult-codex-'));
  cwd = join(root, 'project');
  mkdirSync(cwd);
  vi.stubEnv('AGENT_HUB_HOME', join(root, 'hub'));
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true, maxRetries: 2 });
});

function fixture(named = false) {
  // Only this fixture process is executed, never a real provider.
  const bin = fakeBin(
    root,
    'mock-codex',
    String.raw`
const fs = require('node:fs'), args = process.argv.slice(2);
const flag = f => args[args.indexOf(f)+1];
const prompt = args.at(-1)==='-' ? fs.readFileSync(0,'utf8') : args.at(-1);
fs.appendFileSync(__TRACE__,JSON.stringify({args, prompt, cwd:process.cwd()})+'\n');
const mode = prompt.split('\n').at(-1);
const event = (type,fields) => console.log(JSON.stringify({type,...fields}));
const start = () => event('thread.started',{thread_id:mode==='wrong'?'__OTHER__':'__THREAD__'});
if (mode==='expired') {
  console.error('no rollout found for thread id '+args[args.indexOf('resume')+1]+' in '+process.cwd());
  process.exit(1);
}
if(mode==='auth') { console.error('401 login required Authorization: Bearer private-marker'); process.exit(1); }
if (mode==='late') event('item.completed',{item:{type:'agent_message',text:'other turn'}});
if (mode!=='no-id') start();
if (mode==='duplicate') start();
event('turn.started');
const input = mode==='reset'?20:mode==='first'?100:300;
const usage = {input_tokens:input,output_tokens:input/10,cached_input_tokens:input/2,reasoning_output_tokens:input/20};
fs.writeFileSync(flag('-o'),'reply');
if(mode==='bad-total') usage.total_tokens=2;
if(mode==='reset-cache') usage.cached_input_tokens=1;
if(mode==='hold') { event('turn.completed',{usage}); setInterval(()=>{},1000); }
else if (mode==='failed') event('turn.failed',{usage,error:{message:'failed'}});
else if (mode==='conflict') event('turn.completed',{thread_id:'0388dddf-e83c-451f-b7cd-2711189d9365',usage});
else if (mode!=='no-end') event('turn.completed',{usage:mode==='missing'?undefined:usage});
`
      .replace('__TRACE__', JSON.stringify(join(root, 'events')))
      .replace('__THREAD__', thread)
      .replace('__OTHER__', other),
  );
  if (named) {
    const name = 'codex@复核';
    const config = ConfigSchema.parse({
      enabledAgents: [name],
      agents: {
        codex: { bin, workerSandbox: 'danger-full-access', extraArgs: ['--last'] },
        [name]: { model: 'review-model', effort: 'high' },
      },
    });
    return meteredAdapters(cwd, { [name]: createAdapters(config)[name] }, config)[name]!;
  }
  return meteredAdapters(cwd, {
    codex: new CodexAdapter({
      ...ConfigSchema.parse({}).agents.codex,
      bin,
      model: 'fixture',
      effort: 'medium',
      workerSandbox: 'danger-full-access',
      extraArgs: ['--unsafe-worker'],
    }),
  }).codex!;
}
const trace = () =>
  readFileSync(join(root, 'events'), 'utf8')
    .trim()
    .split('\n')
    .map((s) => JSON.parse(s));
function request(adapter: ConsultationTurn['adapter'], codexMeter?: CodexMeter, resumeId?: string): ConsultationTurn {
  return {
    adapter,
    agent: adapter.id,
    cwd,
    codexMeter,
    resumeId,
    signal: new AbortController().signal,
    timeoutMs: 6000,
    topicId: 'topic-only',
    text: resumeId ? 'second' : 'first',
    history: [{ role: 'user', text: 'prior prompt' }],
  };
}

supported(
  'continues only a pinned read-only consultation and accounts for the incremental turn before storage',
  async () => {
    const adapter = fixture();
    const meter: CodexMeter = { version };
    const result = await runConsultation(request(adapter, meter));
    expect(result).toMatchObject({ ok: true, sessionId: thread, tokens: 110, stdout: '', stderr: '' });
    expect(meter).toEqual({
      version,
      thread,
      total: { tokens: 110, input: 100, output: 10, cacheRead: 50, reasoning: 5 },
    });
    const saved: CodexMeter = JSON.parse(JSON.stringify(meter));
    const image = join(root, 'image.png');
    const answer = await runConsultation({ ...request(adapter, saved, thread), images: [image] });
    expect(answer).toMatchObject({
      ok: true,
      sessionId: thread,
      tokens: 220,
      tokenUsage: {
        scope: 'delta',
        input: 200,
        output: 20,
        cacheRead: 100,
        reasoning: 10,
        cacheInInput: true,
        reasoningInOutput: true,
      },
    });
    expect(saved.total?.tokens).toBe(330);
    const [first, next] = trace();
    expect(first.prompt).toContain('prior prompt');
    expect(first.args).not.toContain('resume');
    expect(next.prompt).not.toMatch(/prior prompt|topic-only/);
    expect(next.args.slice(next.args.indexOf('resume'))).toEqual([
      'resume',
      thread,
      '--image',
      image,
      '--',
      next.prompt,
    ]);
    for (const call of [first, next]) {
      expect(call.cwd).toBe(cwd);
      expect(call.args).toEqual(
        expect.arrayContaining([
          'exec',
          '--sandbox',
          'read-only',
          '--json',
          '--model',
          'fixture',
          'model_reasoning_effort="medium"',
        ]),
      );
      expect(call.args.join(' ')).not.toMatch(/danger-full-access|unsafe-worker|app-server/);
    }
    const report = await usageReport(cwd);
    expect(report.today).toBe(2);
    expect(report.records.map((r) => r.tokens)).toEqual([110, 220]);
    expect(report.records[1]).toMatchObject({
      kind: 'consultation',
      taskId: 'topic-only',
      continuation: 'native',
      contextChars: { summary: 0, attachments: 1 },
    });
    expect(JSON.stringify(report)).not.toContain(thread);
  },
);

it('keeps the original provider matrix and gates Codex by platform and exact version', () => {
  for (const v of [undefined, '', 'codex-cli 0.179.0-beta', '0.179.1', '0.179.0 extra'])
    expect(supportsConsultationResume('codex', v)).toBe(false);
  for (const v of ['0.179.0', version])
    expect(supportsConsultationResume('codex@后端', v)).toBe(process.platform === 'darwin');
  for (const m of ['claude', 'gemini', 'dsh'] as const) expect(supportsConsultationResume(m)).toBe(true);
  for (const m of ['kimi', 'compatible', 'ollama'] as const) expect(supportsConsultationResume(m, version)).toBe(false);
});

it('refuses ambiguous input before any call, leaving the previous meter intact', async () => {
  const adapter = new MockAdapter('codex', () => ({ text: 'unexpected' }));
  for (const [meter, id] of [
    [undefined, thread],
    [{ version: '0.180.0' }, undefined],
    [{ version }, thread],
    [{ version, thread }, other],
    [{ version, thread }, undefined],
    [{ version, total: { tokens: 300 } }, undefined],
    [{ version, thread, total: { tokens: 5, input: 8 } }, thread],
    [{ version, thread, total: { tokens: NaN } }, thread],
    ...['--last', 'last', 'thread', '00000000-0000-0000-0000-000000000000'].map((id) => [{ version, thread: id }, id]),
  ] as [CodexMeter | undefined, string | undefined][]) {
    const before = structuredClone(meter);
    expect(await runConsultation(request(adapter, meter, id))).toMatchObject({ ok: false, dispatched: false });
    expect(meter).toEqual(before);
  }
  expect(adapter.calls).toHaveLength(0);
});

const prior = (): CodexMeter => ({
  version,
  thread,
  total: { tokens: 110, input: 100, output: 10, cacheRead: 50, reasoning: 5 },
});

supported(
  'preserves a first answer without claiming a missing receipt, and keeps transcript mode independent',
  async () => {
    const adapter = fixture();
    const meter = { version };
    const first = await runConsultation({ ...request(adapter, meter), history: [], text: 'no-id' });
    expect(first).toMatchObject({ ok: true, text: 'reply' });
    expect(first.sessionId).toBeUndefined();
    expect(meter).toEqual({ version });
    const plain = await runConsultation(request(adapter));
    expect(plain.sessionId).toBeUndefined();
    const [a, b] = trace();
    expect(a.prompt).not.toContain('prior prompt');
    expect(b.prompt).toContain('prior prompt');
    expect(b.args).not.toContain('resume');
  },
);

supported(
  'never adopts another ID or counts resumed totals after missing, late or contradictory receipts',
  async () => {
    const adapter = fixture();
    const modes = ['wrong', 'duplicate', 'no-id', 'no-end', 'failed', 'late', 'conflict', 'expired', 'auth'];
    for (const text of modes) {
      const meter = prior();
      const result = await runConsultation({ ...request(adapter, meter, thread), text });
      expect(result, text).toMatchObject({ ok: false, text: '', stdout: '', stderr: '' });
      expect(result.sessionId).toBeUndefined();
      expect(result.tokens).toBeUndefined();
      expect(meter).toEqual(prior());
      expect(JSON.stringify(result)).not.toContain(thread);
      expect(JSON.stringify(result)).not.toContain('private-marker');
      if (text === 'auth') expect(result.errorKind).toBe('auth');
    }
    const report = await usageReport(cwd);
    expect(report.today).toBe(modes.length);
    expect(trace()).toHaveLength(modes.length);
    for (const row of report.records) {
      expect(row.result).toBe('failed');
      expect(row.tokens).toBeUndefined();
      expect(row.tokenUsage?.input).toBeUndefined();
    }
  },
  30000,
);

supported(
  'withholds unverified totals, distinguishes a true zero and rebuilds a missing baseline',
  async () => {
    const adapter = fixture();
    for (const text of ['reset', 'reset-cache', 'missing', 'bad-total']) {
      const meter = prior();
      const answer = await runConsultation({ ...request(adapter, meter, thread), text });
      expect(answer).toMatchObject({ ok: true, sessionId: thread });
      expect(answer.tokens).toBeUndefined();
      expect(meter.total).toBeUndefined();
    }
    const meter: CodexMeter = { version, thread };
    const next = await runConsultation(request(adapter, meter, thread));
    expect(next.tokens).toBeUndefined();
    expect(meter.total?.tokens).toBe(330);
    const zero = await runConsultation(request(adapter, meter, thread));
    expect(zero).toMatchObject({ tokens: 0, tokenUsage: { scope: 'delta', input: 0, cacheRead: 0 } });
    const report = await usageReport(cwd);
    expect(report.records.map((r) => r.tokens)).toEqual([undefined, undefined, undefined, undefined, undefined, 0]);
  },
  20000,
);

supported(
  'cancels an individual running process without refunding or publishing its late totals',
  async () => {
    const adapter = fixture(),
      meter = prior(),
      control = new AbortController();
    const running = runConsultation({ ...request(adapter, meter, thread), text: 'hold', signal: control.signal });
    const rejected = expect(running).rejects.toMatchObject({ name: 'AbortError' });
    try {
      await vi.waitFor(() => expect(existsSync(join(root, 'events'))).toBe(true), { timeout: 5000 });
    } finally {
      control.abort();
      await rejected;
    }
    expect(meter).toEqual(prior());
    expect(trace()).toHaveLength(1);
    const report = await usageReport(cwd);
    expect(report.records[0].result).toBe('cancelled');
    expect(report.records[0].tokens).toBeUndefined();
  },
  10000,
);

supported('keeps a named member’s model, effort and read-only CLI even for a flag-like user question', async () => {
  const adapter = fixture(true);
  const result = await runConsultation({ ...request(adapter, prior(), thread), text: '--last' });
  expect(result).toMatchObject({ ok: true, sessionId: thread, tokens: 220 });
  const [{ args, prompt }] = trace();
  expect(args).toEqual(
    expect.arrayContaining(['--model', 'review-model', 'model_reasoning_effort="high"', 'read-only']),
  );
  expect(args).not.toContain('--last');
  expect(prompt.endsWith('--last')).toBe(true);
  const report = await usageReport(cwd);
  expect(report.records[0].agent).toBe('codex@复核');
});

supported('refuses to silently open a thread when a wrapper loses the private marker', async () => {
  const adapter = fixture();
  const result = await runConsultation(
    request(
      {
        ...adapter,
        run: (text, options) => adapter.run(text, { ...JSON.parse(JSON.stringify(options)), signal: options.signal }),
      },
      prior(),
      thread,
    ),
  );
  expect(result).toMatchObject({ ok: false, dispatched: false });
  expect(existsSync(join(root, 'events'))).toBe(false);
  expect((await usageReport(cwd)).today).toBe(0);
});
