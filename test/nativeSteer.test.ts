import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createAdapters } from '../src/core/adapters/index.js';
import { ConfigSchema } from '../src/core/config.js';
import { meteredAdapters, meterTurn, saveUsageSettings, usageReport } from '../src/core/usageStore.js';
import { setProviderPolicy } from '../src/core/providerAccess.js';
import { runNativeTurn, supportsNativeSteer, type NativeSteer } from '../src/core/workSessions/native/index.js';
import { MockAdapter, fakeBin, tempDir } from './helpers.js';

let root: string, cwd: string, id: string, turn: string, trace: string;
beforeEach(() => {
  root = realpathSync(tempDir('native-steer-'));
  cwd = join(root, 'work');
  mkdirSync(cwd);
  id = randomUUID();
  turn = randomUUID();
  trace = join(root, 'trace');
  vi.stubEnv('AGENT_HUB_HOME', join(root, 'hub'));
  vi.stubEnv('AGENT_HUB_TEST_API_KEY', 'never-inherit');
});
afterEach(() => {
  setProviderPolicy();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});
type SendResult = Awaited<ReturnType<NativeSteer>>;
const log = () =>
  readFileSync(trace, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
const messages = (method: string) => log().filter((p) => p.method === method);
const fixture = String.raw`
 const fs=require('node:fs'),send=packet=>process.stdout.write(JSON.stringify(packet)+'\n');
 const record=packet=>fs.appendFileSync(trace,JSON.stringify(packet)+'\n');
 let revisions=0;
 const cwd=process.cwd(), thread={id:threadId,cwd,status:{type:mode==='active'?'active':'idle'}};
 record({args:process.argv.slice(2),cwd,key:process.env.AGENT_HUB_TEST_API_KEY});
 const event=(method,params)=>send({method,params:{threadId,turnId,...params}});
 const item=(type,fields)=>event('item/completed',{item:{type,...fields}});
 function complete(){
   item('agentMessage',{phase:'commentary',text:'private-note'});
   event('item/completed',{threadId:turnId,item:{type:'agentMessage',text:'private-wrong'}});
   const update=(total,last)=>event('thread/tokenUsage/updated',{tokenUsage:{total:{totalTokens:total},last:{totalTokens:last}}});
   update(101,3);update(101,3);update(106,5);
   event('item/started',{item:{type:'commandExecution',command:'private-command'}});
   item('agentMessage',{phase:'final_answer',text:'done'});
   event('turn/completed',{turn:{id:turnId,status:mode==='failed'?'failed':'completed'}});
 }
 require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
  const packet=JSON.parse(line),{id,method,params}=packet;
  const ok=result=>send({id,result});
  record(packet);
  if(method==='initialize')return ok({userAgent:mode==='version'?'agent_hub/0.180.0':'agent_hub/0.179.0 (fixture)'});
  if(method==='thread/read')return ok({thread:mode==='old-cwd'?{...thread,cwd:require('node:path').dirname(cwd)}:thread});
  if(method==='thread/resume'||method==='thread/start'){
    const sandbox={type:params.sandbox==='danger-full-access'?'dangerFullAccess':'workspaceWrite',writableRoots:[],networkAccess:mode==='network'};
    return ok({model:params.model,sandbox,cwd,approvalPolicy:mode==='escalate'?'on-request':'never',thread:mode==='replaced'?{...thread,id:turnId}:thread});
  }
  if(method==='turn/start'){
    const turn={id:turnId,status:'inProgress'};
    ok({turn});
    event('turn/started',{turn:mode==='wrong-start'?{...turn,id:threadId}:turn});
    if(mode==='approvals'){
      for(const [i,m] of ['item/commandExecution/requestApproval','item/fileChange/requestApproval','item/permissions/requestApproval','unknown/confirm'].entries())
        send({id:'approval-'+i,method:m,params:{threadId,turnId}});
    }
    if(mode==='failed'||mode==='no-steer')setTimeout(complete,25);
    if(mode==='unauthorized'||mode==='usageLimitExceeded')event('error',{willRetry:false,error:{codexErrorInfo:mode,message:'private-note'}});
  }
  if(id==='approval-3')complete();
  if(method!=='turn/steer')return;
  if(mode==='hold')return;
  if(mode==='repeat' && ++revisions===1)return ok({turnId});
  if(mode==='late'){complete();return ok({turnId})}
  if(mode==='crash')return process.exit(3);
  if(mode==='error')send({id,error:{code:-32602,message:'private-error'}});
  else if(mode==='unrelated')send({id:id+10,result:{turnId}});
  else if(mode==='wrong-thread')ok({threadId:turnId,turnId});
  else if(mode==='wrong-turn')ok({turnId:threadId});
  else if(mode==='no-id')ok({});
  else if(mode==='ambiguous')ok({turnId,error:'failed'});
  else ok({turnId});
  complete();
 });
`;
function launch(
  mode: string,
  onSteer: (h: NativeSteer | undefined) => void,
  stop = new AbortController(),
  resume = true,
) {
  const cli = fakeBin(
    root,
    'codex',
    'const [mode,threadId,turnId,trace]=' + JSON.stringify([mode, id, turn, trace]) + ';\n' + fixture,
  );
  const member = 'codex@solo' as const;
  const config = ConfigSchema.parse({
    enabledAgents: [member],
    agents: { codex: { bin: cli, model: 'gpt-5', effort: 'medium', extraArgs: ['--last'] } },
  });
  const adapter = meteredAdapters(root, createAdapters(config))[member]!;
  const output: string[] = [];
  const result = runNativeTurn({
    member,
    requestId: 'r1',
    prompt: 'work',
    adapter,
    cliVersion: 'codex-cli 0.179.0',
    onSteer,
    options: {
      cwd,
      mode: 'worker',
      signal: stop.signal,
      workerAccess: 'auto',
      systemPrompt: 'guard',
      resumeId: resume ? id : undefined,
      timeoutMs: 25000,
      images: [join(root, 'photo.png')],
      onOutput: (s) => output.push(s),
    },
  });
  return { result, output };
}
it('only opts in the locally verified Codex release and never substitutes a different execution path', async () => {
  expect(supportsNativeSteer('codex@qa', 'codex-cli 0.179.0')).toBe(process.platform === 'darwin');
  for (const version of [undefined, '0.179.1', '0.179.0-beta', 'codex-cli 0.179.0 custom'])
    expect(supportsNativeSteer('codex', version)).toBe(false);
  for (const member of ['claude', 'gemini', 'dsh', 'codex'] as const) {
    const adapter = new MockAdapter(member, () => ({}));
    const result = await runNativeTurn({
      member,
      adapter,
      requestId: 'r1',
      prompt: 'work',
      cliVersion: '0.178.0',
      onSteer: vi.fn(),
      options: { mode: 'worker', cwd, workerAccess: 'auto', signal: new AbortController().signal },
    });
    expect(result).toMatchObject({ ok: false, dispatched: false });
    expect(adapter.calls).toHaveLength(0);
  }
});
const integration = it.skipIf(process.platform !== 'darwin');
integration(
  'requires both start receipts, binds the one active turn and reports only current usage and tool labels',
  async () => {
    const handles: (NativeSteer | undefined)[] = [];
    let sent!: Promise<SendResult>, duplicate!: Promise<SendResult>;
    const { result, output } = launch('success', (handle) => {
      handles.push(handle);
      if (handle) {
        sent = handle('add');
        duplicate = handle('again');
      }
    });
    expect(await result).toMatchObject({ ok: true, sessionId: id, continuity: 'verified', text: 'done', tokens: 8 });
    expect(handles).toHaveLength(2);
    expect(handles[1]).toBeUndefined();
    expect(await sent).toMatchObject({ ok: true, dispatched: true });
    expect(await duplicate).toMatchObject({ ok: false, dispatched: false });
    expect(await handles[0]!('late')).toMatchObject({ ok: false, dispatched: false });
    expect(log()[0]).toEqual({ args: ['app-server', '--listen', 'stdio://'], cwd });
    expect(messages('thread/resume')[0].params).toMatchObject({
      threadId: id,
      cwd,
      sandbox: 'workspace-write',
      approvalPolicy: 'never',
    });
    expect(messages('turn/start')[0].params).toMatchObject({
      model: 'gpt-5',
      effort: 'medium',
      input: [
        { type: 'localImage', path: join(root, 'photo.png') },
        { type: 'text', text: 'guard\n\n---\n\nwork' },
      ],
    });
    expect(messages('turn/steer').map((p) => p.params)).toEqual([
      { threadId: id, expectedTurnId: turn, input: [{ type: 'text', text: 'add' }] },
    ]);
    expect(output.join('')).toContain('执行命令');
    expect(output.join('')).not.toContain('private-');
  },
);
integration.each(['version', 'network', 'old-cwd', 'escalate', 'replaced', 'active'])(
  'stops before turn/start on %s and releases the unused reservation',
  async (mode) => {
    const notify = vi.fn();
    const { result } = launch(mode, notify);
    expect(await result).toMatchObject({ ok: false, dispatched: false });
    expect(messages('turn/start')).toHaveLength(0);
    expect(messages('thread/start')).toHaveLength(0);
    expect(notify).not.toHaveBeenCalled();
    expect((await usageReport(root)).today).toBe(0);
  },
);
integration.each(['late', 'wrong-turn', 'wrong-thread', 'error', 'no-id', 'unrelated', 'ambiguous', 'crash'])(
  'never reports delivery on %s, never retries or reuses the handle',
  async (mode) => {
    let handle!: NativeSteer, sent!: Promise<SendResult>;
    const { result } = launch(mode, (h) => {
      if (h) {
        handle = h;
        sent = h('add');
      }
    });
    await result;
    const receipt = await sent;
    expect(receipt).toMatchObject({ ok: false, dispatched: true });
    expect(receipt.message).not.toContain('private');
    expect(await handle('retry')).toMatchObject({ ok: false, dispatched: false });
    expect(messages('turn/steer')).toHaveLength(1);
    expect(messages('turn/start')).toHaveLength(1);
  },
);
integration('refuses tool and permission approvals including unknown methods', async () => {
  const { result } = launch('approvals', () => {});
  expect((await result).ok).toBe(true);
  const replies = log().filter((p) => String(p.id).startsWith('approval-'));
  expect(replies).toMatchObject([
    { result: { decision: 'decline' } },
    { result: { decision: 'decline' } },
    { result: { permissions: {}, scope: 'turn' } },
    { error: { code: -32601 } },
  ]);
});
integration('rejects an inconsistent start before exposing a handle and retains the dispatched charge', async () => {
  const notify = vi.fn();
  const { result } = launch('wrong-start', notify);
  expect(await result).toMatchObject({ ok: false, dispatched: true });
  expect(notify).not.toHaveBeenCalled();
  expect((await usageReport(root)).today).toBe(1);
});
integration(
  'aborts the process with a revision pending and does not accept a stale receipt',
  async () => {
    const stop = new AbortController();
    let sent!: Promise<SendResult>, handle!: NativeSteer;
    const { result } = launch(
      'hold',
      (h) => {
        if (h) {
          handle = h;
          sent = h('add');
        }
      },
      stop,
    );
    const done = expect(result).rejects.toMatchObject({ name: 'AbortError' });
    try {
      await vi.waitFor(() => expect(existsSync(trace) && messages('turn/steer').length === 1).toBe(true), {
        timeout: 6000,
      });
    } finally {
      stop.abort();
    }
    await done;
    expect(await sent).toMatchObject({ ok: false, dispatched: true });
    expect(await handle('stale')).toMatchObject({ ok: false, dispatched: false });
    expect((await usageReport(root)).records[0].result).toBe('cancelled');
  },
  12500,
);
integration('leaves an authorized turn running when the revision exceeds the remaining daily budget', async () => {
  saveUsageSettings(root, { dailyLimit: 1, mode: 'balanced' });
  let rejected!: Promise<string>;
  const { result } = launch('no-steer', (h) => {
    if (h)
      rejected = meterTurn(root, 'codex@solo', { kind: 'task' }, undefined, async () => {
        const reply = await h('over budget');
        return { ...reply, durationMs: 0, text: '', stdout: '', stderr: '', exitCode: 0 };
      }).then(
        () => '',
        (e) => String(e),
      );
  });
  expect((await result).ok).toBe(true);
  expect(await rejected).toContain('预算');
  expect(messages('turn/steer')).toHaveLength(0);
  expect((await usageReport(root)).today).toBe(1);
});
integration('checks live provider availability and drops actions after disable', async () => {
  let sent!: Promise<SendResult>;
  const { result } = launch('no-steer', (h) => {
    if (h) {
      setProviderPolicy(() => true);
      sent = h('no');
    }
  });
  expect((await result).ok).toBe(true);
  expect(await sent).toMatchObject({ ok: false, dispatched: false });
  expect(messages('turn/steer')).toHaveLength(0);
});

integration('accepts sequential acknowledgements without carrying the handle over to a later call', async () => {
  let first!: NativeSteer;
  let revisions!: Promise<SendResult[]>;
  const { result } = launch('repeat', (send) => {
    if (!send) return;
    first = send;
    revisions = (async () => [await send('one'), await send('two')])();
  });
  expect((await result).ok).toBe(true);
  expect((await revisions).map((r) => r.ok)).toEqual([true, true]);
  let stale!: Promise<SendResult>;
  const next = launch('no-steer', (handle) => {
    if (handle) stale = first('do not send');
  });
  expect((await next.result).ok).toBe(true);
  expect(await stale).toMatchObject({ ok: false, dispatched: false });
  expect(messages('turn/steer').map((q) => q.params.input[0].text)).toEqual(['one', 'two']);
});
integration.each([
  ['unauthorized', 'auth'],
  ['usageLimitExceeded', 'rate-limit'],
])('classifies %s without exposing provider messages or retrying', async (mode, kind) => {
  const { result } = launch(mode, () => {});
  const outcome = await result;
  expect(outcome).toMatchObject({ ok: false, errorKind: kind, dispatched: true, text: '' });
  expect(JSON.stringify(outcome)).not.toContain('private-note');
  expect(messages('turn/start')).toHaveLength(1);
});
integration(
  'revokes an unacknowledged send on timeout, then interrupts only the still-running turn',
  async () => {
    const stop = new AbortController();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      let sent!: Promise<SendResult>, handle!: NativeSteer;
      const { result } = launch(
        'hold',
        (h) => {
          if (h) {
            handle = h;
            sent = h('pending');
          }
        },
        stop,
      );
      const done = expect(result).rejects.toMatchObject({ name: 'AbortError' });
      await vi.waitFor(() => expect(existsSync(trace) && messages('turn/steer').length === 1).toBe(true), {
        timeout: 6000,
      });
      vi.advanceTimersByTime(10001);
      expect(await sent).toMatchObject({ ok: false, dispatched: true });
      expect(await handle('duplicate')).toMatchObject({ ok: false, dispatched: false });
      stop.abort();
      await done;
      expect(messages('turn/interrupt')[0].params).toEqual({ threadId: id, turnId: turn });
    } finally {
      stop.abort();
      vi.useRealTimers();
    }
  },
  12000,
);
