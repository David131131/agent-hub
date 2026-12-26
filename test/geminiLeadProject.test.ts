import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, it, expect, vi } from 'vitest';
import { ProjectSessions } from '../desktop/electron/sessions.js';
import { Hub } from '../src/core/hub.js';
import { ConfigSchema } from '../src/core/config.js';
import { usageReport } from '../src/core/usageStore.js';
import { GeminiAdapter } from '../src/core/adapters/gemini.js';
import { fakeBin, makeRepo, git } from './helpers.js';

let home: string, dir: string, session: ProjectSessions;
const prompt = '给库存工具新增按 SKU 查询，先读 README.md，运行 npm test，给出执行计划。';
const task = {
  id: 'stock',
  title: '查询库存',
  type: 'general',
  agent: 'gemini',
  instructions: '按 SKU 查询库存',
  dependsOn: [],
  acceptance: '查无库存时返回零',
};
const answer = { reply: '增加 SKU 查询和测试。', plan: { goal: '查询', summary: '增加查询和测试', tasks: [task] } };
const usage = {
  input_tokens: 15206,
  output_tokens: 672,
  thinking_tokens: 474,
  cache_read_tokens: 0,
  total_tokens: 15878,
};
const denied = {
  status: 'SUCCESS',
  conversation_id: 'stage-1',
  response: '',
  denied_actions: [{ action: 'blocked', display_name: 'secret-name' }],
  usage,
};
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'agy-plan-'));
  dir = makeRepo();
  vi.stubEnv('AGENT_HUB_HOME', home);
});
afterEach(() => {
  session?.stopAll();
  vi.unstubAllEnvs();
  for (const path of [home, dir]) rmSync(path, { recursive: true, force: true, maxRetries: 3 });
});
async function launch(records: unknown[]) {
  const trace = join(home, 'calls');
  const bin = fakeBin(
    home,
    'agy',
    `
 const args=process.argv.slice(2);
 if(args[0]==='--version')console.log('1.6.4');
 else if(args[0]==='login')process.exit(0);
 else{
   const fs=require('node:fs');
   fs.appendFileSync(${JSON.stringify(trace)},JSON.stringify(args)+'\\n');
   console.log(${JSON.stringify(records.map((r) => JSON.stringify(r)).join('\n'))});
 }`,
  );
  const cfg = {
    lead: 'gemini',
    enabledAgents: ['gemini'],
    review: false,
    agents: { gemini: { model: 'gemini-helium-xhigh', bin } },
  };
  writeFileSync(join(home, 'config.json'), JSON.stringify(cfg));
  const gemini = new GeminiAdapter(ConfigSchema.parse(cfg).agents.gemini);
  session = new ProjectSessions(
    () => {},
    async (path) => Hub.open(path, { adapters: { gemini } }),
  );
  await session.open(dir);
  await session.chat(dir, prompt);
  const lines = readFileSync(trace, 'utf8').trim().split('\n');
  expect(lines).toHaveLength(1);
  const args: string[] = JSON.parse(lines[0]);
  expect(args).toEqual(
    expect.arrayContaining([
      '--sandbox',
      '--disable-slash-commands',
      '--mode',
      'plan',
      '--json-schema',
      '--model',
      'gemini-helium-xhigh',
    ]),
  );
  expect(args).not.toContain('--dangerously-skip-permissions');
  expect(git(dir, 'status', '--porcelain')).toBe('');
  const meter = await usageReport(dir);
  expect(meter.records).toHaveLength(1);
  return { record: meter.records[0], state: session.states[0], args };
}
it('reports the 1.6.4 noninteractive denial without publishing a plan, losing usage or repeating a call', async () => {
  const { record, state, args } = await launch([denied]);
  expect(record).toMatchObject({
    agent: 'gemini',
    kind: 'lead',
    result: 'failed',
    tokens: 15878,
    tokenUsage: { scope: 'turn', input: 15206, output: 672, cacheRead: 0, reasoning: 474 },
  });
  expect(state.messages.find((m) => m.role === 'user')?.content).toBe(prompt);
  expect(state.messages.some((m) => m.plan)).toBe(false);
  const last = state.messages.at(-1)!;
  expect(last.content).toMatch(/Gemini 未能生成有效计划.*拒绝/);
  expect(JSON.stringify(state)).not.toContain('secret-name');
  expect(args[args.indexOf('-p') + 1]).toContain('非交互');
});
it('recovers only the final valid plan through ProjectSessions without a second invocation', async () => {
  const { record, state } = await launch([
    {
      type: 'tool_result',
      response: JSON.stringify({ ...answer, reply: 'tool data' }),
      usage: { total_tokens: 99999 },
    },
    { status: 'SUCCESS', conversation_id: 'case-2', response: JSON.stringify(answer), usage },
  ]);
  expect(record).toMatchObject({ result: 'ok', tokens: 15878 });
  const last = state.messages.at(-1)!;
  expect(last.role).toBe('lead');
  expect(last.plan).toMatchObject({ goal: answer.plan.goal, tasks: [task] });
  expect(JSON.stringify(state.messages)).not.toContain('tool data');
});
