import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  ClaudeAdapter,
  CodexAdapter,
  DshAdapter,
  GeminiAdapter,
  KimiAdapter,
  type AgentAdapter,
} from '../src/core/adapters/index.js';
import { ConfigSchema } from '../src/core/config.js';
import { runConsultation } from '../src/core/consultations/index.js';
import { meteredAdapters, saveUsageSettings, usageReport } from '../src/core/usageStore.js';
import { tempDir, fakeBin } from './helpers.js';

const settings = ConfigSchema.parse({}).agents;
let cwd: string, root: string;
beforeEach(() => {
  root = realpathSync(tempDir('consultation-process-'));
  cwd = join(root, 'repo');
  mkdirSync(cwd);
  vi.stubEnv('AGENT_HUB_HOME', join(root, 'hub'));
  vi.stubEnv('DSH_HOME', join(root, 'dsh'));
  vi.stubEnv('DEEPSEEK_API_KEY', 'fixture-only');
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});

// These are real OS child processes with synthetic CLI envelopes. No vendor
// executable, credentials, account probes or model endpoints are involved.
function binary(name: string, body: string) {
  return fakeBin(
    root,
    name,
    [
      "const fs=require('node:fs'), args=process.argv.slice(2);",
      'const flag=f=>args.includes(f)?args[args.indexOf(f)+1]:undefined;',
      'const send=event=>console.log(JSON.stringify(event));',
      "const stdin=()=>fs.readFileSync(0,'utf8');",
      'const trace=info=>fs.appendFileSync(' +
        JSON.stringify(join(root, 'events')) +
        ",JSON.stringify({cwd:process.cwd(),args,...info})+'\\n');",
      'const usage={input_tokens:5,output_tokens:3};',
      body,
    ].join('\n'),
  );
}
function events() {
  return readFileSync(join(root, 'events'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
}
function request(adapter: AgentAdapter, signal = new AbortController().signal) {
  return {
    agent: adapter.id,
    adapter,
    cwd,
    topicId: 'topic-42',
    text: '第二意见',
    signal,
    timeoutMs: 10000,
    history: [],
  };
}
function meter(adapter: AgentAdapter) {
  return meteredAdapters(cwd, { [adapter.id]: adapter })[adapter.id]!;
}
it.each(['claude', 'gemini', 'dsh'] as const)(
  'checks %s permissions, session binding and actual metering across independent processes',
  async (provider) => {
    const bin = binary(
      provider,
      String.raw`
const claude=args.includes('--permission-mode')&&!args.includes('--profile'), dsh=args.includes('--profile');
const prompt=dsh||flag('-p')==='--output-format'?stdin():flag('-p');
const resume=flag('--resume')||flag('--conversation')||flag('--session-id');
const sessionId=resume||'session-only-42';
trace({prompt,resume});
if(claude)send({type:'result',result:'answer',session_id:sessionId,usage});
else if(dsh){
 send({type:'session',sessionId});
 send({type:'final',sessionId,text:'answer',reason:{kind:'completed'},usage});
}else send({response:'answer',conversation_id:sessionId,status:'SUCCESS',usage});
`,
    );
    const adapter = meter(
      provider === 'claude'
        ? new ClaudeAdapter({
            ...settings.claude,
            bin,
            workerPermissionMode: 'bypassPermissions',
            extraArgs: ['--unsafe-worker'],
          })
        : provider === 'gemini'
          ? new GeminiAdapter({
              ...settings.gemini,
              bin,
              workerArgs: ['--dangerously-skip-permissions'],
              extraArgs: ['--unsafe-worker'],
            })
          : new DshAdapter({ ...settings.dsh, bin, workerSandbox: 'workspace-write' }),
    );
    const first = await runConsultation(request(adapter));
    expect(first).toMatchObject({ ok: true, text: 'answer', sessionId: 'session-only-42', tokens: 8 });
    const second = await runConsultation({
      ...request(adapter),
      history: [{ role: 'user', text: 'never-replay' }],
      resumeId: first.sessionId,
    });
    expect(second).toMatchObject({ ok: true, sessionId: first.sessionId, tokens: 8 });
    const calls = events();
    expect(calls).toHaveLength(2);
    expect(calls[0].resume).toBeUndefined();
    expect(calls[1].resume).toBe(first.sessionId);
    for (const call of calls) {
      expect(realpathSync(call.cwd)).toBe(cwd);
      expect(call.prompt).toContain('第二意见');
      expect(call.prompt).not.toContain('never-replay');
      expect(call.args.join(' ')).not.toMatch(
        /bypassPermissions|--unsafe-worker|--dangerously-skip-permissions|workspace-write/,
      );
      if (provider === 'gemini')
        expect(call.args).toEqual(expect.arrayContaining(['--sandbox', '--mode', 'plan', '--disable-slash-commands']));
      if (provider === 'claude') expect(call.args).toEqual(expect.arrayContaining(['--permission-mode', 'dontAsk']));
      if (provider === 'dsh')
        expect(call.args).toEqual(
          expect.arrayContaining(['--permission-mode', 'read-only', '--approval-policy', 'never']),
        );
    }
    const { records, today } = await usageReport(cwd);
    expect(today).toBe(2);
    for (const record of records)
      expect(record).toMatchObject({
        agent: provider,
        kind: 'consultation',
        taskId: 'topic-42',
        tokens: 8,
        result: 'ok',
      });
  },
);
it('keeps Kimi in a separate text-only directory with tools and subagents disabled', async () => {
  const bin = binary(
    'kimi',
    String.raw`
if(args.includes('--version')){console.log('2.10.1');process.exit(0)}
trace({profile:fs.readFileSync(flag('--agent-file'),'utf8')});
send({role:'assistant',content:'answer',usage});
`,
  );
  const adapter = meter(new KimiAdapter({ bin }));
  const result = await runConsultation({ ...request(adapter), history: [{ role: 'assistant', text: 'topic-only' }] });
  expect(result).toMatchObject({ ok: true, text: 'answer', tokens: 8 });
  const [call] = events();
  expect(call.cwd).not.toBe(cwd);
  expect(existsSync(call.cwd)).toBe(false);
  expect(call.profile).toContain('tools: []');
  expect(call.profile).toContain('subagents: []');
  expect(call.args.join(' ')).toContain('topic-only');
  expect((await usageReport(cwd)).today).toBe(1);
});
it('retains only explicit history for Codex and never claims the raw CLI thread as a resumable session', async () => {
  const bin = binary(
    'codex',
    String.raw`
const prompt=args.at(-1)==='-'?stdin():args.at(-1);
trace({prompt});
send({type:'thread.started',thread_id:'not-used'});
send({type:'item.started',item:{type:'mcp_tool_call',arguments:'private'}});
send({type:'turn.completed',usage});
fs.writeFileSync(flag('-o'),'answer');
`,
  );
  const adapter = meter(
    new CodexAdapter({ ...settings.codex, bin, workerSandbox: 'danger-full-access', extraArgs: ['--unsafe-worker'] }),
  );
  const result = await runConsultation({ ...request(adapter), history: [{ role: 'assistant', text: 'topic-only' }] });
  expect(result).toMatchObject({ ok: true, text: 'answer', tokens: 8, stdout: '', stderr: '' });
  expect(result.sessionId).toBeUndefined();
  const [call] = events();
  expect(call.args).toEqual(expect.arrayContaining(['exec', '--sandbox', 'read-only', '--json']));
  expect(call.args.join(' ')).not.toMatch(/danger-full-access|--unsafe-worker|resume/);
  expect(call.prompt).toContain('topic-only');
});
it('does not start a vendor process after the project has exhausted its budget or requires local-only operation', async () => {
  const bin = binary('agy', "trace({});send({response:'ok',conversation_id:'abc-123',usage});");
  const adapter = meter(new GeminiAdapter({ ...settings.gemini, bin }));
  saveUsageSettings(cwd, { mode: 'local-only', dailyLimit: 1 });
  await expect(runConsultation(request(adapter))).rejects.toThrow(/仅本地/);
  expect(existsSync(join(root, 'events'))).toBe(false);
  saveUsageSettings(cwd, { mode: 'balanced', dailyLimit: 1 });
  const attempts = await Promise.allSettled([
    runConsultation(request(adapter)),
    adapter.run('worker', { cwd, mode: 'worker', usageTag: { kind: 'task' } }),
  ]);
  expect(attempts.map((r) => r.status)).toEqual(['fulfilled', 'rejected']);
  expect(events()).toHaveLength(1);
  expect((await usageReport(cwd)).records).toMatchObject([{ kind: 'consultation', taskId: 'topic-42', result: 'ok' }]);
});
it.each(['worker', 'consultation'] as const)(
  'stops only the %s process while preserving its peer and both charges',
  async (which) => {
    const launch = (role: string, completion: string) =>
      binary(
        role,
        String.raw`
const started=${JSON.stringify(join(root, role + '.started'))};
fs.writeFileSync(started,'started');
const timer=setInterval(()=>{
 if(!fs.existsSync(started+'.release'))return;
 clearInterval(timer);
 ${completion}
},20);
`,
      );
    const worker = new CodexAdapter({
      ...settings.codex,
      bin: launch('worker', "fs.writeFileSync(flag('-o'),'work done')"),
    });
    const peer = new GeminiAdapter({
      ...settings.gemini,
      bin: launch('consultation', "send({response:'answer',conversation_id:'abc-123',usage})"),
    });
    const ac = { worker: new AbortController(), consultation: new AbortController() };
    const active = meter(worker).run('work', {
      cwd,
      mode: 'worker',
      signal: ac.worker.signal,
      timeoutMs: 10000,
      usageTag: { kind: 'task' },
    });
    const consultation = runConsultation(request(meter(peer), ac.consultation.signal)).catch(
      (error: Error) => error.name,
    );
    try {
      await vi.waitFor(
        () => expect(['worker', 'consultation'].every((role) => existsSync(join(root, role + '.started')))).toBe(true),
        { timeout: 6000 },
      );
      ac[which].abort();
      const other = which === 'worker' ? 'consultation' : 'worker';
      writeFileSync(join(root, other + '.started.release'), 'ok');
      expect((await active).ok).toBe(which !== 'worker');
      if (which === 'consultation') expect(await consultation).toBe('AbortError');
      else expect(await consultation).toMatchObject({ ok: true, text: 'answer' });
      const { records, today } = await usageReport(cwd);
      expect(today).toBe(2);
      expect(records.find((r) => r.kind === 'consultation')?.result).toBe(
        which === 'consultation' ? 'cancelled' : 'ok',
      );
      expect(records.find((r) => r.kind === 'task')?.result).toBe(which === 'worker' ? 'cancelled' : 'ok');
    } finally {
      ac.worker.abort();
      ac.consultation.abort();
      await Promise.allSettled([active, consultation]);
    }
  },
  15000,
);
