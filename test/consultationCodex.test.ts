import { mkdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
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

function fixture() {
  // Only this fixture process is executed, never a real provider.
  const bin = fakeBin(root, 'mock-codex', String.raw`
const fs = require('node:fs'), args = process.argv.slice(2);
const flag = f => args[args.indexOf(f)+1];
const prompt = args.at(-1)==='-' ? fs.readFileSync(0,'utf8') : args.at(-1);
fs.appendFileSync(__TRACE__,JSON.stringify({args, prompt, cwd:process.cwd()})+'\n');
const mode = prompt.split('\n').at(-1);
const event = (type,fields) => console.log(JSON.stringify({type,...fields}));
const start = () => event('thread.started',{thread_id:mode==='wrong'?'__OTHER__':'__THREAD__'});
if (mode!=='no-id') start();
if (mode==='duplicate') start();
event('turn.started');
const input = mode==='reset'?1:mode==='first'?100:300;
const usage = {input_tokens:input,output_tokens:input/10,cached_input_tokens:input/2,reasoning_output_tokens:input/20};
fs.writeFileSync(flag('-o'),'reply');
if (mode==='failed') event('turn.failed',{usage,error:{message:'failed'}});
else if (mode!=='no-end') event('turn.completed',{usage:mode==='missing'?undefined:usage});
`.replace('__TRACE__',JSON.stringify(join(root,'events'))).replace('__THREAD__',thread).replace('__OTHER__',other));
  return meteredAdapters(cwd, { codex: new CodexAdapter({
    ...ConfigSchema.parse({}).agents.codex, bin, model:'fixture', effort:'medium',
    workerSandbox:'danger-full-access', extraArgs:['--unsafe-worker'],
  }) }).codex!;
}
const trace = () => readFileSync(join(root,'events'),'utf8').trim().split('\n').map(s=>JSON.parse(s));
function request(adapter: ConsultationTurn['adapter'], codexMeter?: CodexMeter, resumeId?: string): ConsultationTurn {
  return {adapter, agent:adapter.id,cwd,codexMeter,resumeId,signal:new AbortController().signal,timeoutMs:6000,
    topicId:'topic-only', text:resumeId?'second':'first', history:[{role:'user',text:'prior prompt'}]};
}

supported('continues only a pinned read-only consultation and accounts for the incremental turn before storage', async () => {
  const adapter = fixture();
  const meter: CodexMeter = { version };
  const result = await runConsultation(request(adapter,meter));
  expect(result).toMatchObject({ok:true,sessionId:thread,tokens:110,stdout:'',stderr:''});
  expect(meter).toEqual({version,thread,total:{tokens:110,input:100,output:10,cacheRead:50,reasoning:5}});
  const saved: CodexMeter = JSON.parse(JSON.stringify(meter));
  const image = join(root,'image.png');
  const answer = await runConsultation({...request(adapter,saved,thread), images:[image]});
  expect(answer).toMatchObject({ok:true,sessionId:thread,tokens:220,tokenUsage:{
    scope:'delta',input:200,output:20,cacheRead:100,reasoning:10,cacheInInput:true,reasoningInOutput:true,
  }});
  expect(saved.total?.tokens).toBe(330);
  const [first,next] = trace();
  expect(first.prompt).toContain('prior prompt');
  expect(first.args).not.toContain('resume');
  expect(next.prompt).not.toMatch(/prior prompt|topic-only/);
  expect(next.args.slice(next.args.indexOf('resume'))).toEqual(['resume',thread,'--image',image,'--',next.prompt]);
  for (const call of [first,next]) {
    expect(call.cwd).toBe(cwd);
    expect(call.args).toEqual(expect.arrayContaining(['exec','--sandbox','read-only','--json','--model','fixture','model_reasoning_effort="medium"']));
    expect(call.args.join(' ')).not.toMatch(/danger-full-access|unsafe-worker|app-server/);
  }
  const report = await usageReport(cwd);
  expect(report.today).toBe(2);
  expect(report.records.map(r=>r.tokens)).toEqual([110,220]);
  expect(report.records[1]).toMatchObject({kind:'consultation',taskId:'topic-only',continuation:'native',contextChars:{summary:0,attachments:1}});
  expect(JSON.stringify(report)).not.toContain(thread);
});

it('keeps the original provider matrix and gates Codex by platform and exact version', () => {
  for (const v of [undefined,'', 'codex-cli 0.179.0-beta','0.179.1','0.179.0 extra'])
    expect(supportsConsultationResume('codex',v)).toBe(false);
  for (const v of ['0.179.0',version])
    expect(supportsConsultationResume('codex@后端',v)).toBe(process.platform==='darwin');
  for (const m of ['claude','gemini','dsh'] as const) expect(supportsConsultationResume(m)).toBe(true);
  for (const m of ['kimi','compatible','ollama'] as const) expect(supportsConsultationResume(m,version)).toBe(false);
});

it('refuses ambiguous input before any call, leaving the previous meter intact', async () => {
  const adapter = new MockAdapter('codex',()=>({text:'unexpected'}));
  for (const [meter,id] of [
    [undefined,thread],[{version:'0.180.0'},undefined],[{version},thread],[{version,thread},other],
    [{version,thread},undefined],[{version,total:{tokens:300}},undefined],
    ...['--last','last','thread','00000000-0000-0000-0000-000000000000'].map(id=>[{version,thread:id},id]),
  ] as [CodexMeter | undefined,string | undefined][]) {
    const before = structuredClone(meter);
    expect(await runConsultation(request(adapter,meter,id))).toMatchObject({ok:false,dispatched:false});
    expect(meter).toEqual(before);
  }
  expect(adapter.calls).toHaveLength(0);
});
