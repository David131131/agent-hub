import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  AGENT_IDS,
  DEFAULT_AGENT_IDS,
  PROVIDERS,
  ConfigSchema,
  TeamSchema,
  Hub,
  agentMeta,
  chooseAgent,
  createAdapters,
  isAgentId,
  loadConfig,
  mediaAgent,
  memberId,
  modelSettings,
  normalizePlan,
  pickNextAgent,
  saveTeam,
  type AgentId,
  type Plan,
} from '../src/core/index.js';
import { remainingQuota, saveQuotaSnapshot } from '../src/core/quotaCache.js';
import { validateIpc } from '../desktop/electron/ipcValidation.js';
import { emptyWorkspace } from '../desktop/src/shared/workspace.js';
import { workingCount } from '../desktop/src/shared/activity.js';
import { AGENT_IDS as desktopProviders, type WorkspaceState } from '../desktop/src/shared/types.js';
import { printStatuses } from '../src/cli/ui.js';
import { readProgress } from '../src/cli/progress.js';
import { MockAdapter, fakeBin, git, makeRepo, tempDir } from './helpers.js';

beforeEach(() => vi.stubEnv('AGENT_HUB_HOME', tempDir()));
afterEach(() => vi.unstubAllEnvs());

const api = 'codex@后端';
const qa = 'codex@测试-01';
const editor = 'claude@编辑';
const team = { enabledAgents: [api, qa], lead: api, reviewer: qa };
const task = (id: string, agent: AgentId) => ({
  id,
  agent,
  title: id,
  type: 'backend' as const,
  instructions: 'deliver ' + id,
  dependsOn: [],
});
const plan: Plan = { goal: 'sample', summary: 'sample', tasks: [task('api-server', api), task('verify', qa)] };
function baseAdapters() {
  const unused = (id: AgentId) =>
    new MockAdapter(id, () => {
      throw new Error('disabled member invoked ' + id);
    });
  return { claude: unused('claude'), codex: unused('codex'), gemini: unused('gemini') };
}

it('shares the provider directory across the desktop, defaults, adapters and legacy projects', () => {
  const cfg = ConfigSchema.parse({});
  expect(AGENT_IDS).toEqual(Object.keys(PROVIDERS));
  expect(desktopProviders).toEqual(AGENT_IDS);
  expect(Object.keys(createAdapters(cfg))).toEqual(AGENT_IDS);
  expect(cfg.enabledAgents).toEqual(DEFAULT_AGENT_IDS);
  expect(cfg.enabledAgents).not.toContain('dsh');
  expect(cfg).toMatchObject({ lead: 'claude', reviewer: 'gemini' });
  expect(memberId('codex', '  测试-01 ')).toBe(qa);
  expect(agentMeta(qa)).toMatchObject({ shortName: '测试-01', color: 'codex' });
  expect(normalizePlan(plan).plan?.tasks.map((t) => t.agent)).toEqual([api, qa]);
});

it('accepts only registered members and model choices at config and IPC boundaries', () => {
  const assign = (agent: string) =>
    validateIpc('hub:workspaceAction', ['project', { type: 'assign', messageId: 'm', taskId: 't', agent }]);
  assign(qa);
  for (const id of [
    '__proto__',
    'bogus',
    'codex@',
    'codex@../x',
    'codex@-flag',
    'codex@a@x',
    'codex@a b',
    'codex@' + '文'.repeat(21),
  ]) {
    expect(isAgentId(id)).toBe(false);
    expect(() => assign(id)).toThrow();
    expect(() => ConfigSchema.parse({ enabledAgents: [id] })).toThrow();
  }
  expect(() => TeamSchema.parse({ ...team, enabledAgents: [api, qa, qa] })).toThrow();
  expect(() => TeamSchema.parse({ ...team, lead: 'codex' })).toThrow();
  expect(() => TeamSchema.parse({ ...team, agents: { [api]: { bin: 'override' } } })).toThrow();
  expect(() => ConfigSchema.parse({ agents: { [api]: { extraArgs: ['--unsafe'] } } })).toThrow();
});

it('persists named members locally, inherits base choices and never edits the project', () => {
  const dir = makeRepo();
  saveTeam(dir, {
    ...team,
    routing: { testing: qa },
    agents: { codex: { model: 'default', effort: 'low' }, [qa]: { model: 'custom' } },
  });
  const config = loadConfig(dir);
  expect(config.lead).toBe(api);
  expect(config.routing).toMatchObject({ testing: qa, backend: 'codex', frontend: 'claude' });
  expect(chooseAgent({ ...plan.tasks[0], type: 'testing' }, config, new Set(config.enabledAgents)).agent).toBe(qa);
  expect(() => saveTeam(dir, { ...team, routing: { testing: 'codex' } })).toThrow();
  expect(modelSettings(config.agents, api)).toEqual({ model: 'default', effort: 'low' });
  expect(modelSettings(config.agents, qa)).toEqual({ model: 'custom', effort: 'low' });
  expect(git(dir, 'status', '--short')).toBe('');
  expect(loadConfig(tempDir()).enabledAgents).toEqual(DEFAULT_AGENT_IDS);
  saveTeam(dir, null);
  expect(loadConfig(dir).lead).toBe('claude');
});

it('starts separate CLI calls with the model and effort of each member', async () => {
  const dir = tempDir();
  const bin = fakeBin(
    dir,
    'claude',
    `
    const args=process.argv.slice(2);
    const get=flag=>args[args.indexOf(flag)+1];
    console.log(JSON.stringify({type:'result',subtype:'success',result:get('--model')+'/'+get('--effort')}));
  `,
  );
  const other = 'claude@设计';
  const config = ConfigSchema.parse({
    enabledAgents: [editor, other],
    agents: { claude: { bin, model: 'default', effort: 'low' }, [other]: { model: 'custom', effort: 'high' } },
  });
  const adapters = createAdapters(config);
  const run = (id: AgentId) => adapters[id].run('hi', { cwd: dir, mode: 'readonly' });
  expect((await Promise.all([run(editor), run(other)])).map((r) => r.text)).toEqual(['default/low', 'custom/high']);
});

it('prints actionable login and installation instructions only for the CLI account', async () => {
  const adapters = baseAdapters();
  const statuses = await Hub.detect(adapters, false, [api, qa]);
  const out = vi.spyOn(console, 'log').mockImplementation(() => {});
  try {
    printStatuses(
      statuses.map((s) => ({ ...s, installed: false })),
      { claude: '', codex: '', gemini: '', dsh: '' },
    );
    const text = out.mock.calls.flat().join('\n');
    expect(text).toContain(api);
    expect(text).toContain(qa);
    expect(text.match(/agent-hub install codex/g)).toHaveLength(1);
    expect(text).not.toContain('install codex@');
  } finally {
    out.mockRestore();
  }
});

it('checks one account once, shares quota, counts active members and skips an exhausted provider', async () => {
  const adapters = baseAdapters();
  const probe = vi.spyOn(adapters.codex, 'detect');
  const config = ConfigSchema.parse({ ...team, enabledAgents: [api, qa, editor] });
  const statuses = await Hub.detect(adapters, true, config.enabledAgents);
  expect(probe).toHaveBeenCalledTimes(1);
  expect(probe).toHaveBeenCalledWith({ ping: true });
  expect(statuses.filter((s) => s.id.includes('@')).map((s) => s.id)).toEqual([api, qa, editor]);
  const project: WorkspaceState = {
    ...emptyWorkspace('test'),
    activity: 'running',
    liveTasks: plan.tasks.map((task) => ({
      task,
      agent: task.agent!,
      status: 'running',
      waveIndex: 0,
      reason: 'manual',
      output: '',
      filesChanged: [],
    })),
  };
  const active = { project };
  expect(workingCount(active, 'codex')).toBe(2);
  expect(workingCount(active, qa)).toBe(1);
  const available = new Set(config.enabledAgents);
  expect(chooseAgent(plan.tasks[0], config, available).agent).toBe(api);
  const ordered = ConfigSchema.parse({ enabledAgents: ['gemini', qa], fallbackOrder: ['codex', 'gemini'] });
  expect(pickNextAgent(new Set(), ordered, new Set(ordered.enabledAgents), {})).toBe(qa);
  expect(pickNextAgent(new Set([api]), config, available, {})).toBe(editor);
  saveQuotaSnapshot(config, [{ id: 'codex', available: true, buckets: [{ window: '5h', remainingFraction: 0 }] }]);
  const remaining = remainingQuota(config);
  expect(remaining).toMatchObject({ codex: 0, [api]: 0, [qa]: 0 });
  expect(chooseAgent(plan.tasks[0], config, available, { remaining }).agent).toBe(editor);
  expect(chooseAgent(plan.tasks[0], config, available, { remaining }, qa).noneAvailable).toBe(true);
});

it('holds a meeting with only enabled members and preserves history across model and lead changes', async () => {
  const lead = new MockAdapter(api, () => ({ structured: { reply: 'draft', plan }, sessionId: 'private' }));
  const review = new MockAdapter(qa, (_, opts) =>
    opts.schema ? { structured: { reply: 'continued', plan: null } } : { text: 'looks good' },
  );
  const adapters = { ...baseAdapters(), [api]: lead, [qa]: review };
  const hub = await Hub.open(tempDir(), { adapters, config: ConfigSchema.parse(team) });
  const result = await hub.chatWithMeeting('original request', { meeting: true });
  expect(result.meeting?.entries.map((e) => e.agent)).toEqual([api, qa]);
  expect(lead.calls[1].opts.resumeId).toBe('private');
  hub.updateRuntime(ConfigSchema.parse({ ...team, agents: { [api]: { model: 'new' } } }), adapters);
  await hub.chat('new model');
  expect(lead.calls.at(-1)?.opts.resumeId).toBe('private');
  expect(lead.calls.at(-1)?.prompt).toContain('original request');
  hub.updateRuntime(ConfigSchema.parse({ ...team, enabledAgents: [qa, editor], lead: qa }), {
    ...baseAdapters(),
    [qa]: review,
    [editor]: new MockAdapter(editor, () => ({})),
  });
  expect(hub.statuses.map((s) => s.id)).toContain(editor);
  expect(hub.statuses.map((s) => s.id)).not.toContain(api);
  await hub.chat('continue');
  expect(review.calls.at(-1)?.opts.resumeId).toBeUndefined();
  expect(review.calls.at(-1)?.prompt).toContain('original request');
  expect(hub.serializeLead().history?.some((m) => m.agent === api)).toBe(true);
});

it('runs two members of one account in separate worktrees and asks the chosen reviewer to summarize', async () => {
  const cwd = makeRepo();
  const dirs = new Set<string>();
  let active = 0,
    peak = 0;
  let release!: () => void;
  const together = new Promise<void>((resolve) => {
    release = resolve;
  });
  const worker = (id: AgentId, file: string) =>
    new MockAdapter(id, async (_, opts) => {
      if (opts.mode === 'readonly') return { text: 'reviewed' };
      dirs.add(opts.cwd);
      peak = Math.max(peak, ++active);
      if (dirs.size === 2) release();
      await Promise.race([together, new Promise((resolve) => setTimeout(resolve, 3000))]);
      active--;
      writeFileSync(join(opts.cwd, file), id);
      return { text: 'done' };
    });
  const adapters = { ...baseAdapters(), [api]: worker(api, 'api.txt'), [qa]: worker(qa, 'tests.txt') };
  const config = ConfigSchema.parse({ ...team, verification: { enabled: false } });
  const hub = await Hub.open(cwd, { config, adapters });
  const { run, review, reviewer } = await hub.execute(plan, {
    isolation: 'worktree',
    overrides: { 'api-server': api, verify: qa },
  });
  expect(run.ok, JSON.stringify(run.results.map((r) => r.error))).toBe(true);
  expect(peak).toBe(2);
  expect(dirs.size).toBe(2);
  expect(readFileSync(join(cwd, 'api.txt'), 'utf8')).toBe(api);
  expect(readFileSync(join(cwd, 'tests.txt'), 'utf8')).toBe(qa);
  expect(reviewer).toBe(qa);
  expect(review).toContain('reviewed');
});

it('selects only enabled members for native images and document analysis', async () => {
  expect(mediaAgent('codex-image', editor, [qa, editor])).toBe(qa);
  expect(mediaAgent('codex-image', editor, [editor])).toBeUndefined();
  expect(mediaAgent('model', api, [editor])).toBeUndefined();
  const reader = new MockAdapter(editor, () => ({ text: 'PDF notes' }));
  const lead = new MockAdapter(api, () => ({ structured: { reply: 'ok', plan: null } }));
  const config = ConfigSchema.parse({ enabledAgents: [api, editor], lead: api, reviewer: editor });
  const hub = await Hub.open(tempDir(), { config, adapters: { ...baseAdapters(), [api]: lead, [editor]: reader } });
  await hub.chat('read', undefined, [{ name: 'doc.pdf', bytes: Buffer.from('%PDF-1.7') }]);
  expect(reader.calls[0].opts.mode).toBe('readonly');
  expect(lead.calls[0].prompt).toContain('PDF notes');
});

it('displays complete member IDs in live CLI logs, including handoffs', () => {
  const id = '20261220-101010-1234';
  const cwd = tempDir();
  const dir = join(process.env.AGENT_HUB_HOME!, 'runs', id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'plan.json'), JSON.stringify({ cwd, plan }));
  const log = join(dir, 'api-server-' + qa + '.log');
  writeFileSync(log, 'working');
  expect(readProgress(id).tasks[0].agent).toBe(qa);
  writeFileSync(log, 'x'.repeat(65525) + '\n## Handoff: ' + qa + ' → ' + editor + '\n');
  expect(readProgress(id).tasks[0].agent).toBe(editor);
});
