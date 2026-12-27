import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { mkdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { fakeBin, MockAdapter, tempDir } from './helpers.js';
import { ConfigSchema } from '../src/core/config.js';
import {
  ClaudeAdapter,
  CodexAdapter,
  GeminiAdapter,
  DshAdapter,
  type AgentAdapter,
} from '../src/core/adapters/index.js';
import { KimiAdapter } from '../src/core/adapters/kimi.js';
import { runNativeTurn } from '../src/core/workSessions/native/index.js';
import { trackCodex } from '../src/core/workSessions/native/codexUsage.js';
import { meteredAdapters, usageReport } from '../src/core/usageStore.js';
import type { AgentRunOptions } from '../src/core/types.js';
import type { NativeCheckEvent } from '../src/core/validationPolicy.js';

let home: string, cwd: string;
const thread = randomUUID();
const config = ConfigSchema.parse({}).agents;
beforeEach(() => {
  home = realpathSync(tempDir('hub-915-offline-'));
  cwd = join(home, 'candidate');
  mkdirSync(cwd);
  vi.stubEnv('AGENT_HUB_HOME', join(home, 'hub'));
  vi.stubEnv('HOME', home);
  vi.stubEnv('DSH_HOME', join(home, 'dsh'));
  vi.stubEnv('DEEPSEEK_API_KEY', 'offline-fake-only');
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true, maxRetries: 3 });
});

function fixture(name: string, program: string) {
  return fakeBin(
    home,
    name,
    [
      "const fs=require('node:fs'),args=process.argv.slice(2);",
      'const flag=name=>args.includes(name)?args[args.indexOf(name)+1]:undefined;',
      'const send=obj=>console.log(JSON.stringify(obj));',
      'const thread=' + JSON.stringify(thread) + ';',
      'const trace=' + JSON.stringify(join(home, 'calls')) + ';',
      "fs.appendFileSync(trace,JSON.stringify(args)+'\\n');",
      program,
    ].join('\n'),
  );
}
function calls(): string[][] {
  return readFileSync(join(home, 'calls'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
}
function run(adapter: AgentAdapter, extra: Partial<AgentRunOptions> = {}) {
  const options: AgentRunOptions = {
    mode: 'worker',
    cwd,
    workerAccess: 'auto',
    timeoutMs: 6000,
    signal: new AbortController().signal,
    ...extra,
  };
  return runNativeTurn({ adapter, member: adapter.id, requestId: 'local', prompt: 'test request', options });
}

const script = String.raw`
send({type:'thread.started',thread_id:thread});
send({type:'turn.started'});
for(let i=0;i<2;i++){
  const item={type:'command_execution',command:"/bin/zsh -lc 'npm test -- test/confidential.ts'",id:'item_'+i};
  send({type:'item.started',item:{...item,status:'in_progress',exit_code:null}});
  const finished={type:'item.completed',item:{...item,status:'completed',exit_code:0,aggregated_output:'private command response'}};
  send(finished);send(finished);
}
fs.writeFileSync(flag('-o'),'checked');
const factor=args.includes('resume')?2:1;
send({type:'turn.completed',usage:{input_tokens:factor*38,output_tokens:factor*4,cached_input_tokens:factor*9}});
`;

it('keeps exactly one dispatch per Codex turn and no private data in the observer, logs or ledger', async () => {
  const bin = fixture('codex', script);
  const raw = new CodexAdapter({ ...config.codex, bin, model: 'fixture', effort: 'high' });
  const adapter = meteredAdapters(cwd, { codex: raw }).codex!;
  const collected: NativeCheckEvent[] = [];
  const order: string[] = [];
  const meter = { version: 'codex-cli 0.179.0' };
  const options = (resumeId?: string) =>
    trackCodex(
      {
        mode: 'worker',
        cwd,
        resumeId,
        usageTag: { kind: 'task', taskId: 'local' },
        onOutput: (chunk, _stream, tool) => order.push(tool + ':' + chunk.trim()),
        onNativeCheck: (event) => {
          order.push(event.result);
          collected.push(event);
        },
      },
      meter,
    );
  const first = await run(adapter, options());
  const next = await run(adapter, options(first.sessionId));
  expect(first).toMatchObject({ ok: true, sessionId: thread, continuity: 'new', tokens: 42 });
  expect(next).toMatchObject({
    ok: true,
    sessionId: thread,
    continuity: 'verified',
    tokens: 42,
    tokenUsage: { scope: 'delta' },
  });
  expect(collected).toHaveLength(4);
  expect(order).toEqual(Array.from({ length: 4 }, () => ['command:Codex · 执行命令', 'passed']).flat());
  expect(collected[0].key).toBe(collected[1].key);
  expect(collected[0].key).not.toBe(collected[2].key);
  const args = calls();
  expect(args).toHaveLength(2);
  expect(args[1]).toEqual(
    expect.arrayContaining([
      'exec',
      'resume',
      thread,
      '--sandbox',
      'workspace-write',
      '--model',
      'fixture',
      'model_reasoning_effort="high"',
    ]),
  );
  const report = await usageReport(cwd);
  expect(report.today).toBe(2);
  expect(JSON.stringify([order, first, next, report])).not.toContain(collected[0].key);
  expect(JSON.stringify([collected, order, first, next, report])).not.toMatch(
    /confidential|private command response|npm test/,
  );
});

it('keeps callbacks optional and isolates observer failures and non-worker calls', async () => {
  const raw = new CodexAdapter({ ...config.codex, bin: fixture('codex', script) });
  const onNativeCheck = vi.fn(() => {
    throw Error('observer failure');
  });
  expect((await run(raw, { onNativeCheck })).ok).toBe(true);
  expect(onNativeCheck).toHaveBeenCalledTimes(2);
  expect((await raw.run('readonly', { mode: 'readonly', cwd, onNativeCheck })).ok).toBe(true);
  expect((await run(raw)).ok).toBe(true);
  expect(onNativeCheck).toHaveBeenCalledTimes(2);
  expect(calls()).toHaveLength(3);
});

it.each(['claude', 'gemini', 'dsh'] as const)(
  'keeps %s in its own CLI and never infers checks from summaries or tool starts',
  async (member) => {
    const bin = fixture(
      member,
      String.raw`
const answer='npm test passed';
if(args.includes('--profile')){
  const sessionId=flag('--session-id')||'session-local';
  send({type:'session',sessionId});
  send({type:'final',text:answer,sessionId,reason:{kind:'completed'}});
}else if(args.includes('--permission-mode')){
  send({type:'assistant',message:{content:[{type:'tool_use',name:'Bash',input:{command:'npm test'}}]}});
  send({type:'result',result:answer,session_id:flag('--resume')||thread});
}else send({response:answer,conversation_id:flag('--conversation')||'conv-local'});
`,
    );
    const adapter =
      member === 'claude'
        ? new ClaudeAdapter({ ...config.claude, bin })
        : member === 'gemini'
          ? new GeminiAdapter({ ...config.gemini, bin })
          : new DshAdapter({ ...config.dsh, bin });
    const onNativeCheck = vi.fn();
    const onOutput = vi.fn();
    const first = await run(adapter, { onNativeCheck, onOutput });
    expect(first).toMatchObject({ ok: true, continuity: 'new', text: 'npm test passed' });
    const next = await run(adapter, { onNativeCheck, onOutput, resumeId: first.sessionId });
    expect(next).toMatchObject({ ok: true, continuity: 'verified', sessionId: first.sessionId });
    expect(onNativeCheck).not.toHaveBeenCalled();
    const args = calls();
    expect(args).toHaveLength(2);
    expect(args[1]).toEqual(
      expect.arrayContaining(
        {
          claude: ['--resume', '--permission-mode', 'auto'],
          gemini: ['--conversation', '--sandbox', '--mode', 'auto'],
          dsh: ['--session-id', '--permission-mode', 'workspace-write', '--approval-policy', 'never'],
        }[member],
      ),
    );
  },
);

it('keeps Kimi text-only with no tools even for claims of test success', async () => {
  const bin = fixture(
    'kimi',
    String.raw`
if(args.includes('--version')){console.log('2.10.1');process.exit(0)}
const profile=fs.readFileSync(flag('--agent-file'),'utf8');
if(!profile.includes('tools: []')||!profile.includes('subagents: []'))process.exit(3);
send({role:'assistant',content:'npm test passed'});
`,
  );
  const kimi = new KimiAdapter({ bin });
  const onNativeCheck = vi.fn();
  const review = await kimi.run('review', { mode: 'readonly', cwd, onNativeCheck });
  expect(review).toMatchObject({ ok: true, text: 'npm test passed' });
  expect((await kimi.run('work', { mode: 'worker', cwd, onNativeCheck })).ok).toBe(false);
  expect(onNativeCheck).not.toHaveBeenCalled();
  expect(calls()).toHaveLength(2);
});

it('does not accept checks after the authorized work has returned', async () => {
  const onNativeCheck = vi.fn();
  const adapter = new MockAdapter('codex', () => ({ text: 'ok', sessionId: thread }));
  await run(adapter, { onNativeCheck });
  adapter.calls[0].opts.onNativeCheck?.({ kind: 'test', key: 'f'.repeat(64), result: 'passed' });
  expect(onNativeCheck).not.toHaveBeenCalled();
});

it('rejects aborted observations before adapter return and does not transfer callbacks to a later turn', async () => {
  const controller = new AbortController();
  const onNativeCheck = vi.fn();
  const event = { kind: 'lint', result: 'passed', key: 'a'.repeat(64) } as const;
  const adapter = new MockAdapter('codex', (_prompt, opts) => {
    controller.abort();
    opts.onNativeCheck?.(event);
    return { text: 'late', sessionId: thread };
  });
  await expect(run(adapter, { onNativeCheck, signal: controller.signal })).rejects.toMatchObject({
    name: 'AbortError',
  });
  const later = new MockAdapter('codex', (_prompt, opts) => {
    adapter.calls[0].opts.onNativeCheck?.(event);
    opts.onNativeCheck?.({ ...event, key: 'invalid' });
    opts.onNativeCheck?.(event);
    return { text: 'ok', sessionId: thread };
  });
  expect((await run(later, { onNativeCheck })).ok).toBe(true);
  expect(onNativeCheck.mock.calls).toEqual([[event]]);
});
