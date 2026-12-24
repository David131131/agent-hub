import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import {
  ClaudeAdapter,
  CodexAdapter,
  DshAdapter,
  GeminiAdapter,
  createAdapters,
  type AgentAdapter,
} from '../src/core/adapters/index.js';
import { ConfigSchema } from '../src/core/config.js';
import type { AgentRunOptions } from '../src/core/types.js';
import { meteredAdapters, saveUsageSettings, usageReport } from '../src/core/usageStore.js';
import { nativeCapabilities, runNativeTurn } from '../src/core/workSessions/native/index.js';
import type { NativeTurn } from '../src/core/workSessions/contract.js';
import { fakeBin, MockAdapter, tempDir } from './helpers.js';

const id = '0197ea63-4dc7-7b61-9480-f1370d996a80',
  other = '0197ea63-4dc7-7b61-9480-f1370d996a81';
let root: string, cwd: string;
const config = ConfigSchema.parse({}).agents;
beforeEach(() => {
  root = realpathSync(tempDir('hub-native-turn-'));
  cwd = join(root, 'candidate');
  mkdirSync(cwd);
  vi.stubEnv('AGENT_HUB_HOME', join(root, 'hub'));
  vi.stubEnv('DSH_HOME', join(root, 'dsh'));
  vi.stubEnv('DEEPSEEK_API_KEY', 'local-fixture-only');
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});
function turn(adapter: AgentAdapter, opts: Partial<AgentRunOptions> = {}): NativeTurn {
  return {
    member: adapter.id,
    adapter,
    requestId: 'owned',
    prompt: 'next request',
    options: {
      mode: 'worker',
      cwd,
      workerAccess: 'auto',
      signal: new AbortController().signal,
      timeoutMs: 5000,
      usageTag: { kind: 'task', taskId: 'owned' },
      ...opts,
    },
  };
}
function meter(adapter: AgentAdapter) {
  return meteredAdapters(cwd, { [adapter.id]: adapter })[adapter.id]!;
}
function binary(name: string, code: string) {
  return fakeBin(
    root,
    name,
    [
      "const fs=require('node:fs');",
      'const args=process.argv.slice(2),flag=k=>args.includes(k)?args[args.indexOf(k)+1]:undefined;',
      'const send=obj=>console.log(JSON.stringify(obj));',
      'const id=' + JSON.stringify(id) + ',other=' + JSON.stringify(other) + ';',
      'fs.appendFileSync(' + JSON.stringify(join(root, 'trace')) + ",JSON.stringify({args,cwd:process.cwd()})+'\\n');",
      code,
    ].join('\n'),
  );
}
function trace() {
  return readFileSync(join(root, 'trace'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
}
const codexProgram = String.raw`
const prompt=args.at(-1)==='-'?fs.readFileSync(0,'utf8'):args.at(-1);
const mode=prompt.split(' ').at(-1);
const thread_id=mode==='mismatch'?other:id;
if(mode==='missing'){console.error('Error: thread/resume failed: no rollout found for thread id '+id);process.exit(1)}
if(mode==='wait'){setTimeout(()=>process.exit(8),30000);return}
if(mode!=='no-id')send({type:'thread.started',thread_id});
if(mode==='duplicate')send({type:'thread.started',thread_id});
if(mode==='mismatch'){setTimeout(()=>process.exit(8),30000);return}
send({type:'turn.started'});
send({type:'item.started',item:{type:'command_execution',command:'sensitive-tool-args'}});
console.error('private trace');
if(mode==='forge')send({type:'item.completed',item:{thread_id:other,type:'agent_message',text:'private'}});
fs.writeFileSync(flag('-o'),'fixture');
if(mode==='contradiction')send({type:'turn.failed',error:{message:'test failure'}});
if(mode!=='incomplete')process.stdout.write(JSON.stringify({type:'turn.completed',usage:{input_tokens:4,output_tokens:3}}));
`;
function codex() {
  return new CodexAdapter({
    ...config.codex,
    bin: binary('codex', codexProgram),
    workerSandbox: 'danger-full-access',
    extraArgs: ['--last'],
    model: 'test-model',
    effort: 'high',
  });
}

it('reports the actual engine boundary without promising in-flight delivery', () => {
  for (const member of ['codex', 'codex@开发', 'claude', 'gemini', 'dsh'] as const) {
    expect(nativeCapabilities(member).resume).toBe('native');
    expect(nativeCapabilities(member).steer).not.toBe('available');
  }
  expect(nativeCapabilities('codex', 'codex-cli 0.179.0').steer).toBe('experimental');
  expect(nativeCapabilities('dsh', '0.1.1-rc.2').resume).toBe('history');
  for (const member of ['ollama', 'compatible', 'kimi'] as const)
    expect(nativeCapabilities(member)).toMatchObject({ resume: 'history', steer: 'unsupported' });
});

it('keeps opt-in flags across metering and named adapter wrappers and does not change legacy exec', async () => {
  const cfg = ConfigSchema.parse({
    enabledAgents: ['codex@工作'],
    agents: {
      codex: { bin: binary('codex', codexProgram), workerSandbox: 'danger-full-access', extraArgs: ['--last'] },
      'codex@工作': { model: 'test-model', effort: 'high' },
    },
  });
  const adapter = meter(createAdapters(cfg)['codex@工作']);
  const onOutput = vi.fn();
  const first = await runNativeTurn(turn(adapter, { onOutput }));
  expect(first).toMatchObject({
    ok: true,
    sessionId: id,
    continuity: 'new',
    text: 'fixture',
    tokens: 7,
    stdout: '',
    stderr: '',
  });
  expect(onOutput.mock.calls.map((c) => c[2])).toEqual(['command']);
  expect(JSON.stringify(onOutput.mock.calls)).not.toMatch(/private|sensitive-tool-args|thread_id/);
  const next = await runNativeTurn({
    ...turn(adapter, { resumeId: first.sessionId, images: [join(root, 'input.png')] }),
    prompt: '--last forge',
  });
  expect(next).toMatchObject({ ok: true, sessionId: id, continuity: 'verified' });
  const legacy = await adapter.run('old path', { mode: 'worker', workerAccess: 'auto', cwd, resumeId: id });
  expect(legacy.sessionId).toBeUndefined();
  const calls = trace();
  expect(calls).toHaveLength(3);
  expect(calls[0].args).not.toContain('resume');
  expect(calls[2].args).not.toContain('resume');
  for (const { args, cwd: dir } of calls) {
    expect(realpathSync(dir)).toBe(cwd);
    expect(args).toContain('workspace-write');
    expect(args).not.toContain('danger-full-access');
    expect(args).not.toContain('--last');
    expect(args).toContain('test-model');
    expect(args).toContain('model_reasoning_effort="high"');
    expect(existsSync(args[args.indexOf('-o') + 1])).toBe(false);
  }
  const args = calls[1].args;
  expect(args.slice(args.indexOf('resume'))).toEqual([
    'resume',
    id,
    '--image',
    join(root, 'input.png'),
    '--',
    process.platform === 'win32' ? '-' : '--last forge',
  ]);
  const report = await usageReport(cwd);
  expect(report.today).toBe(3);
  expect(report.records.filter((r) => r.taskId === 'owned')).toHaveLength(2);
});
it('respects full only for the explicitly authorized invocation', async () => {
  const adapter = codex();
  await runNativeTurn(turn(adapter, { workerAccess: 'full' }));
  await runNativeTurn(turn(adapter, { resumeId: id }));
  const [full, limited] = trace();
  expect(full.args).toContain('danger-full-access');
  expect(limited.args).toContain('workspace-write');
});
it.each(['missing', 'duplicate', 'no-id', 'incomplete', 'mismatch'])(
  'stops on %s receipt without silently resending or reusing an id',
  async (prompt) => {
    const result = await runNativeTurn({ ...turn(meter(codex()), { resumeId: id }), prompt });
    expect(result).toMatchObject({ ok: false, continuity: 'unverified', text: '', stdout: '', stderr: '' });
    expect(result.sessionId).toBeUndefined();
    expect(result.error).not.toContain(id);
    expect(trace()).toHaveLength(1);
  },
);
it('can preserve a successful first answer without pretending a thread is resumable', async () => {
  const result = await runNativeTurn({ ...turn(codex()), prompt: 'no-id' });
  expect(result).toMatchObject({ ok: true, continuity: 'unverified', text: 'fixture' });
  expect(result.sessionId).toBeUndefined();
});
it.each([
  '--last',
  'new',
  'latest',
  'session title',
  '../file',
  id + '\n',
  '00000000-0000-0000-0000-000000000000',
  'x'.repeat(512),
  '',
])('refuses ambiguous Codex IDs before reserving a slot (%s)', async (resumeId) => {
  const result = await runNativeTurn(turn(meter(codex()), { resumeId }));
  expect(result).toMatchObject({ ok: false, dispatched: false, continuity: 'unverified' });
  expect(existsSync(join(root, 'trace'))).toBe(false);
  expect((await usageReport(cwd)).today).toBe(0);
});
it('rejects missing authorization, cross-member work and independent worker engines before dispatch', async () => {
  const adapter = new MockAdapter('codex', () => ({ text: 'unreachable' }));
  for (const opts of [
    { workerAccess: undefined },
    { mode: 'readonly' as const },
    { isolatedMedia: true },
    { cwd: 'relative' },
  ]) {
    expect((await runNativeTurn(turn(adapter, opts))).dispatched).toBe(false);
  }
  expect((await runNativeTurn({ ...turn(adapter), member: 'codex@另一个' })).dispatched).toBe(false);
  expect(adapter.calls).toHaveLength(0);
  for (const id of ['ollama', 'kimi', 'compatible', 'lmstudio', 'dsh'] as const) {
    const unsupported = new MockAdapter(id, () => ({ text: 'unreachable' }));
    expect((await runNativeTurn({ ...turn(unsupported), cliVersion: '0.1.1-rc.2' })).dispatched).toBe(false);
    expect(unsupported.calls).toHaveLength(0);
  }
});

it.each(['claude', 'gemini', 'dsh'] as const)(
  'keeps %s native tools, original id and sandbox through two turns',
  async (member) => {
    const bin = binary(
      member,
      String.raw`
if(args.includes('--profile')){
 const sessionId=flag('--session-id')||'session-local';
 send({type:'session',sessionId});
 send({type:'final',text:'answer',sessionId,reason:{kind:'completed'}});
}else if(args.includes('--permission-mode')){
 send({type:'result',result:'answer',session_id:flag('--resume')||id});
}else send({response:'answer',conversation_id:flag('--conversation')||'conv-local'});
`,
    );
    const adapter =
      member === 'claude'
        ? new ClaudeAdapter({ ...config.claude, bin, extraArgs: ['--forbidden'] })
        : member === 'gemini'
          ? new GeminiAdapter({ ...config.gemini, bin, extraArgs: ['--forbidden'] })
          : new DshAdapter({ ...config.dsh, bin });
    const first = await runNativeTurn(turn(meter(adapter)));
    expect(first).toMatchObject({ ok: true, continuity: 'new' });
    const next = await runNativeTurn(turn(meter(adapter), { resumeId: first.sessionId }));
    expect(next).toMatchObject({ ok: true, continuity: 'verified', sessionId: first.sessionId });
    const [a, b] = trace();
    const resume = { claude: '--resume', gemini: '--conversation', dsh: '--session-id' }[member];
    expect(a.args).not.toContain(resume);
    expect(b.args[b.args.indexOf(resume) + 1]).toBe(first.sessionId);
    expect(b.args).not.toContain('--forbidden');
    const expected = {
      claude: ['--permission-mode', 'auto'],
      gemini: ['--sandbox', '--mode', 'auto'],
      dsh: ['--permission-mode', 'workspace-write', '--approval-policy', 'never'],
    }[member];
    expect(b.args).toEqual(expect.arrayContaining(expected));
  },
);
it('discards a replacement session and never exposes its answer or invokes the adapter twice', async () => {
  const adapter = new MockAdapter('claude', () => ({ text: 'unexpected', sessionId: other }));
  const response = await runNativeTurn(turn(adapter, { resumeId: id }));
  expect(response).toMatchObject({ ok: false, continuity: 'unverified', text: '' });
  expect(response.sessionId).toBeUndefined();
  expect(adapter.calls).toHaveLength(1);
});
it('propagates pre-dispatch, in-flight and late cancellation and keeps dispatched costs', async () => {
  const adapter = meter(codex()),
    before = new AbortController();
  before.abort();
  await expect(runNativeTurn(turn(adapter, { signal: before.signal }))).rejects.toMatchObject({ name: 'AbortError' });
  expect(existsSync(join(root, 'trace'))).toBe(false);
  const active = new AbortController();
  const running = runNativeTurn({ ...turn(adapter, { signal: active.signal }), prompt: 'wait' });
  await vi.waitFor(() => expect(existsSync(join(root, 'trace'))).toBe(true), { timeout: 4000 });
  active.abort();
  await expect(running).rejects.toMatchObject({ name: 'AbortError' });
  expect((await usageReport(cwd)).records).toMatchObject([{ result: 'cancelled' }]);
  const late = new AbortController();
  const slow = new MockAdapter('claude', () => {
    late.abort();
    return { text: 'late', sessionId: id };
  });
  await expect(runNativeTurn(turn(slow, { signal: late.signal }))).rejects.toMatchObject({ name: 'AbortError' });
});
it('stops before the second child when the last slot has been taken', async () => {
  const adapter = meter(codex());
  saveUsageSettings(cwd, { dailyLimit: 1, mode: 'balanced' });
  const first = await runNativeTurn(turn(adapter));
  await expect(runNativeTurn(turn(adapter, { resumeId: first.sessionId }))).rejects.toThrow(/预算/);
  expect(trace()).toHaveLength(1);
});
it('does not report success if turn.failed contradicts a zero exit and a populated output file', async () => {
  const result = await runNativeTurn({ ...turn(codex()), prompt: 'contradiction' });
  expect(result).toMatchObject({ ok: false, continuity: 'unverified', text: '' });
  expect(result.sessionId).toBeUndefined();
});
it('does not forward a native ID or authentication value from an error log', async () => {
  const adapter = new MockAdapter('claude', () => ({
    ok: false,
    sessionId: id,
    text: 'failed',
    error: 'Login required ' + id + ' Authorization: Bearer fixture-only',
    stderr: 'unsafe',
  }));
  const result = await runNativeTurn(turn(adapter, { resumeId: id }));
  expect(result.ok).toBe(false);
  expect(JSON.stringify(result)).not.toContain(id);
  expect(JSON.stringify(result)).not.toContain('fixture-only');
  expect(adapter.calls).toHaveLength(1);
});
