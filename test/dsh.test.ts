import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, win32 } from 'node:path';
import {
  AGENT_IDS,
  ConfigSchema,
  DshAdapter,
  Hub,
  agentMeta,
  createAdapters,
  decideProjectConfig,
  isQuotaOrRateLimitError,
  loadConfig,
  projectConfig,
  saveTeam,
  type AgentRunOptions,
} from '../src/core/index.js';
import { prepareDshKeyFile } from '../src/core/adapters/dsh.js';
import { windowsCommand } from '../src/core/commands.js';
import { fakeBin, MockAdapter, tempDir } from './helpers.js';

let cwd: string;
let bin: string;
let home: string;
const cli = String.raw`
const fs=require('node:fs');
const args=process.argv.slice(2);
const flag=f=>args.includes(f)?args[args.indexOf(f)+1]:undefined;
if (args[0]==='--version') {console.log('0.3.0-rc.4');process.exit(0)}
if(args.includes('--help')){console.log('--json --session-id --permission-mode --approval-policy');process.exit(0)}
const input=fs.readFileSync(0,'utf8');
const patch=flag('--patch');
const overlay=JSON.parse(fs.readFileSync(patch,'utf8'));
fs.writeFileSync(process.env.DSH_TRACE,JSON.stringify({input,args,patch,overlay,mode:process.env.DSH_PERMISSION_MODE,endpoint:process.env.DEEPSEEK_BASE_URL}));
const send=(e)=>console.log(JSON.stringify(e));
const sessionId=flag('--session-id')||'session-test-123';
const secret=process.env.DEEPSEEK_API_KEY;
if(input==='wait'){setTimeout(()=>process.exit(1),60000);return}
if(input==='expired'){send({type:'error',message:'session "session-old" does not exist'});process.exit(1)}
send({type:'session',sessionId});
send({type:'thinking',text:'private reasoning '+secret});
send({type:'tool_call',tool:'apply_patch',input:{token:secret}});
send({type:'tool_result',result:'private output '+secret});
console.error('diagnostic '+secret);
if(input==='incomplete')process.exit(0);
if(input==='malformed'){console.log('not json');process.exit(0)}
if(input==='429'||input==='402'||input==='401'||input.includes('test-forced-limit')){
  send({type:'final',reason:{kind:'error',error:{message:'HTTP '+(input.includes('test-forced-limit')?'429':input)+' '+secret}},sessionId,text:'stale response'});
  process.exit(1);
}
const text=JSON.stringify({reply:'DSH result',plan:null});
send({type:'final',sessionId:input==='mismatch'?'session-different':sessionId,reason:{kind:input==='blocked'?'blocked':'completed'},usage:{input_tokens:10,output_tokens:7},text});
if(input==='failed')process.exit(1);
`;
beforeEach(() => {
  cwd = tempDir();
  home = join(cwd, 'dsh-user');
  vi.stubEnv('AGENT_HUB_HOME', join(cwd, 'config'));
  vi.stubEnv('DSH_HOME', home);
  vi.stubEnv('DSH_TRACE', join(cwd, 'trace.json'));
  vi.stubEnv('DEEPSEEK_API_KEY', 'private-test-value');
  vi.stubEnv('DEEPSEEK_BASE_URL', undefined);
  bin = fakeBin(cwd, 'dsh', cli);
});
afterEach(() => vi.unstubAllEnvs());
function trace() {
  return JSON.parse(readFileSync(join(cwd, 'trace.json'), 'utf8'));
}
function agent() {
  return new DshAdapter({ bin, workerSandbox: 'workspace-write', model: 'deepseek-v4-pro', effort: 'max' });
}
function run(input: string, opts: Partial<AgentRunOptions> = {}) {
  return agent().run(input, { cwd, mode: 'readonly', ...opts });
}

it('requires local consent for DSH and named members, even if a repository requests them', () => {
  expect(AGENT_IDS).toContain('dsh');
  expect(agentMeta('dsh@分析').supportsImages).toBe(false);
  expect(loadConfig(cwd).enabledAgents).not.toContain('dsh');
  const team = { enabledAgents: ['dsh@分析'], lead: 'dsh@分析', reviewer: 'dsh@分析' };
  writeFileSync(join(cwd, '.agent-hub.json'), JSON.stringify(team));
  expect(loadConfig(cwd).enabledAgents).not.toContain('dsh@分析');
  const approval = projectConfig(cwd).trust!;
  expect(approval.fields).toContain('enabledAgents');
  decideProjectConfig(cwd, approval.fingerprint, true);
  expect(loadConfig(cwd).lead).toBe('dsh@分析');
  decideProjectConfig(cwd, approval.fingerprint, false);
  saveTeam(cwd, team);
  expect(loadConfig(cwd).lead).toBe('dsh@分析');
  expect(() => ConfigSchema.parse({ agents: { dsh: { apiKey: 'foo' } } })).toThrow();
  expect(() => ConfigSchema.parse({ agents: { dsh: { workerSandbox: 'full-access' } } })).toThrow();
});

it('detects obsolete versions, checks keys without calls and never overwrites a DSH env file', async () => {
  vi.stubEnv('DEEPSEEK_API_KEY', undefined);
  const old = new DshAdapter({
    bin: fakeBin(cwd, 'old', "console.log('0.1.1-rc.2')"),
    workerSandbox: 'workspace-write',
  });
  expect(await old.detect({ ping: true })).toMatchObject({
    installed: false,
    version: '0.1.1-rc.2',
    detail: expect.stringContaining('升级'),
  });
  expect(await agent().detect({ ping: true })).toMatchObject({ auth: 'missing' });
  expect(existsSync(home)).toBe(false);
  prepareDshKeyFile();
  const file = join(home, '.env');
  expect(readFileSync(file, 'utf8')).toBe('DEEPSEEK_API_KEY=\n');
  const content = 'EXISTING=keep\nDEEPSEEK_API_KEY="offline-key"\n';
  writeFileSync(file, content);
  prepareDshKeyFile();
  expect(readFileSync(file, 'utf8')).toBe(content);
  expect(await agent().detect()).toMatchObject({ installed: true, auth: 'unknown' });
  expect(existsSync(join(cwd, 'trace.json'))).toBe(false);
  expect(await agent().detect({ ping: true })).toMatchObject({ auth: 'ok' });
  expect(trace().mode).toBe('read-only');
  expect(JSON.stringify(agent().loginCommand())).not.toContain('offline-key');
});

it('transmits schema and context through stdin, scopes permissions and reports only public progress', async () => {
  const messages: string[] = [];
  const input = 'user content '.repeat(4000);
  const result = await run(input, {
    schema: { type: 'object' },
    systemPrompt: 'my instructions',
    onOutput: (s) => messages.push(s),
  });
  expect(result).toMatchObject({
    ok: true,
    sessionId: 'session-test-123',
    tokens: 17,
    structured: { reply: 'DSH result', plan: null },
  });
  expect(messages.join('')).toContain('修改文件');
  expect(JSON.stringify([result, messages])).not.toMatch(/private|diagnostic|reasoning/);
  const t = trace();
  expect(t.args.slice(-6)).toEqual(['--json', '--permission-mode', 'read-only', '--approval-policy', 'never', '-']);
  expect(t.args.join(' ')).not.toContain('user content');
  expect(t.input).toContain(input);
  expect(t.input).toContain('my instructions');
  expect(t.input).toContain('JSON Schema');
  expect(t.endpoint).toBe('https://api.deepseek.com/anthropic');
  expect(t.overlay).toContainEqual({ id: 'session-title-llm', disabled: true });
  expect(t.overlay).toContainEqual({
    id: 'agent-default-model',
    config: { model: 'deepseek-v4-pro', provider: 'deepseek-official', reasoningEffort: 'max' },
  });
  expect(existsSync(t.patch)).toBe(false);
  await run('work', { mode: 'worker' });
  expect(trace().mode).toBe('workspace-write');
  expect(trace().args).not.toContain('--add-dir');
  await run('direct', { mode: 'worker', workerAccess: 'full' });
  expect(trace().mode).toBe('danger-full-access');
  expect(trace().args.slice(-6)).toEqual(['--json', '--permission-mode', 'danger-full-access', '--approval-policy', 'never', '-']);
  await run('review', { mode: 'readonly', workerAccess: 'full' });
  expect(trace().mode).toBe('read-only');
  await new DshAdapter({ bin, workerSandbox: 'read-only' }).run('work', { mode: 'worker', cwd });
  expect(trace().mode).toBe('read-only');
});

it('leaves the model profile untouched by default and supplies a complete effort override', async () => {
  const config = { bin, workerSandbox: 'workspace-write' as const };
  await new DshAdapter(config).run('hello', { cwd, mode: 'readonly' });
  expect(trace().overlay).toEqual([{ id: 'session-title-llm', disabled: true }]);
  await new DshAdapter({ ...config, effort: 'high' }).run('hello', { cwd, mode: 'readonly' });
  expect(trace().overlay[1].config).toEqual({
    provider: 'deepseek-official',
    model: 'deepseek-flash',
    reasoningEffort: 'high',
  });
});

it('supports DSH as a named project lead, resumes its native session, and skips disabled accounts', async () => {
  const config = ConfigSchema.parse({
    lead: 'dsh@分析',
    enabledAgents: ['dsh@分析'],
    reviewer: 'dsh@分析',
    agents: { dsh: { bin }, 'dsh@分析': { model: 'deepseek-flash' } },
  });
  const adapters = createAdapters(config);
  for (const id of ['claude', 'codex', 'gemini'] as const)
    adapters[id] = new MockAdapter(id, () => {
      throw Error('disabled');
    });
  const hub = await Hub.open(cwd, { config, adapters });
  expect((await hub.chat('hello')).agent).toBe('dsh@分析');
  expect(trace().overlay[1].config.model).toBe('deepseek-flash');
  expect((await hub.chat('continue')).reply).toBe('DSH result');
  expect(trace().args).toContain('session-test-123');
  expect(trace().input).not.toContain('hello');
});

it('hands off a rate-limited DSH lead to an enabled account, bypassing other DSH members', async () => {
  const config = ConfigSchema.parse({
    lead: 'dsh',
    enabledAgents: ['dsh', 'dsh@准备', 'codex'],
    reviewer: 'codex',
    fallbackOrder: ['dsh', 'codex'],
    agents: { dsh: { bin } },
  });
  const codex = new MockAdapter('codex', () => ({ structured: { reply: 'continued by Codex', plan: null } }));
  const sibling = new MockAdapter('dsh@准备', () => {
    throw Error('same account should not be retried');
  });
  const hub = await Hub.open(cwd, { config, adapters: { dsh: agent(), codex, 'dsh@准备': sibling } });
  const answer = await hub.chat('test-forced-limit');
  expect(answer.handoff).toMatchObject({ fromAgent: 'dsh', toAgent: 'codex' });
  expect(codex.calls[0].prompt).toContain('test-forced-limit');
  expect(sibling.calls).toHaveLength(0);
});

it.each(['blocked', 'mismatch', 'incomplete', 'malformed', 'failed', '401', '402', '429', 'expired'])(
  'rejects incomplete or failed output (%s) without logging secrets',
  async (input) => {
    const r = await run(input);
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).not.toMatch(/private-test|stale response|diagnostic/);
    expect(isQuotaOrRateLimitError(r.error)).toBe(['429', '402'].includes(input));
    if (input === 'expired') expect(r.error).toContain('session not found');
  },
);

it('stops timed out or cancelled calls and rejects unsupported images', async () => {
  const ac = new AbortController();
  const work = run('wait', { signal: ac.signal });
  setTimeout(() => ac.abort(), 150);
  expect((await work).error).toContain('已取消');
  expect((await run('wait', { timeoutMs: 125 })).error).toContain('超时');
  expect((await run('no', { images: ['example.png'] })).error).toContain('图片');
});

it('resolves the official npm command shim directly through Node on Windows', () => {
  const dir = 'C:\\tools';
  const entry = win32.join(dir, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js');
  const node = win32.join(dir, 'node.exe');
  const files = new Set([win32.join(dir, 'dsh.cmd'), entry, node]);
  expect(windowsCommand('dsh', ['--version'], dir, (f) => files.has(f))).toEqual({
    cmd: node,
    args: [entry, '--version'],
  });
});
