import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Hub } from '../src/core/index.js';
import { ConfigSchema, saveTeam } from '../src/core/config.js';
import { leadRecipient } from '../src/core/leadRecipient.js';
import { DSH_MODELS } from '../src/core/registry.js';
import { loadWorkspace, saveWorkspace } from '../desktop/electron/workspaces.js';
import { ProjectSessions } from '../desktop/electron/sessions.js';
import { MockAdapter, tempDir } from './helpers.js';

const preflight = async () => 'worktree' as const;
const file = { name: 'example.txt', text: 'PRIVATE_FILE' };
const answer = { action: 'answer' as const, text: 'PRIVATE_REPLY', file };
const ready = (callback: () => unknown) => vi.waitFor(() => expect(callback()).toBeTruthy(), { interval: 5 });
let dir: string;
beforeEach(() => {
  vi.stubEnv('AGENT_HUB_HOME', tempDir());
  dir = tempDir();
});
afterEach(() => vi.unstubAllEnvs());

function team(model: string, claude = 'claude-1') {
  saveTeam(dir, {
    lead: 'claude',
    reviewer: 'codex',
    enabledAgents: ['claude', 'codex'],
    agents: { claude: { model: claude }, codex: { model } },
  });
}

it('reports the model used by CLI adapters when effort changes the selected model', () => {
  const config = ConfigSchema.parse({
    agents: { gemini: { model: 'sample-high', effort: 'low' }, dsh: { effort: 'high' } },
  });
  expect.soft(leadRecipient(config, 'gemini').recipient.model).toBe('sample-low');
  expect(leadRecipient(config, 'dsh').recipient.model).toBe(DSH_MODELS[0].id);
});

async function interrupted(claudeReady = false) {
  team('codex-1');
  const original = new MockAdapter('claude', () => ({
    structured: { reply: 'AGENT_HUB_REQUEST {"kind":"input","question":"Please provide input"}', plan: null },
  }));
  const old = new ProjectSessions(() => {}, (d) => Hub.open(d, { adapters: { claude: original } }));
  const { workspace: previous } = await old.open(dir);
  const cid = previous.state.conversationId;
  const job = old.chat(dir, 'original plan');
  await ready(() => previous.state.requests?.length);
  const saved = loadWorkspace(dir)!;
  old.action(dir, { type: 'stop', jobId: previous.state.jobId! });
  await job;
  saveWorkspace(dir, saved);

  const reply = () => ({ structured: { reply: 'received', plan: null } });
  const claude = new MockAdapter('claude', reply, { installed: claudeReady });
  const codex = new MockAdapter('codex', reply);
  const sessions = new ProjectSessions(() => {}, async (d) => {
    const adapters = { claude, codex };
    const hub = await Hub.open(d, { adapters });
    const update = hub.updateRuntime.bind(hub);
    vi.spyOn(hub, 'updateRuntime').mockImplementation((config) => update(config, adapters));
    return hub;
  });
  const { workspace, hub } = await sessions.open(dir);
  const id = workspace.state.requests![0].id;
  const recipient = () => sessions.helpRecipient(dir, cid, id);
  const resume = (confirmation?: string) => sessions.respond(dir, cid, { action: 'resume', id }, preflight, confirmation);
  const send = () => sessions.respond(dir, cid, { id: workspace.state.requests![0].id, ...answer }, preflight);
  return { sessions, hub: hub!, cid, id, claude, codex, recipient, resume, send, workspace };
}

it('does not forward a reply and attachment on an unconfirmed restart', async () => {
  const { resume, send, workspace, codex } = await interrupted();
  let job;
  try {
    job = resume();
  } catch (error) {
    expect((error as Error).message).toContain('确认');
  }
  if (job) {
    await ready(() => workspace.state.requests?.[0]?.phase === 'waiting');
    await send();
    await job;
  }
  expect(codex.calls).toHaveLength(0);
});

it('refuses a silent planning transfer, keeps the question waiting and allows dismissal', async () => {
  const { sessions, cid, id, resume, workspace, codex } = await interrupted();
  expect(() => resume()).toThrow('确认');
  expect(workspace.state.requests![0].phase).toBe('interrupted');
  expect(() => sessions.respond(dir, cid, { id, ...answer }, preflight)).toThrow();
  await sessions.respond(dir, cid, { id, action: 'dismiss' }, preflight);
  expect(workspace.state.requests).toHaveLength(0);
  expect(codex.calls).toHaveLength(0);
});

it('shows the actual recipient and delivers the answer and file once after explicit transfer', async () => {
  const { recipient, resume, send, workspace, codex, claude } = await interrupted();
  const info = recipient();
  expect(info).toMatchObject({
    original: 'claude', originalModel: 'claude-1', candidate: 'codex', candidateModel: 'codex-1',
    requiresConfirmation: true, confirmation: expect.any(String),
  });
  expect(() => resume('wrong')).toThrow('确认');
  const job = resume(info.confirmation);
  await ready(() => workspace.state.requests?.[0]?.phase === 'waiting');
  expect(workspace.state.requests![0].participants[0].agent).toBe('codex');
  expect(codex.calls).toHaveLength(0);
  const sent = send();
  await expect(send()).rejects.toThrow();
  await sent;
  await job;
  expect(codex.calls).toHaveLength(1);
  expect(codex.calls[0].prompt).toContain('PRIVATE_REPLY');
  expect(codex.calls[0].prompt).toContain('PRIVATE_FILE');
  expect(claude.calls).toHaveLength(0);
});

it('rejects a changed model before resume and after confirmation', async () => {
  const { recipient, resume, send, workspace, codex, sessions } = await interrupted();
  const info = recipient();
  team('codex-2');
  expect(() => resume(info.confirmation)).toThrow('确认');
  expect(recipient().candidateModel).toBe('codex-2');
  const job = resume(recipient().confirmation);
  await ready(() => workspace.state.requests?.[0]?.phase === 'waiting');
  team('codex-3');
  expect(() => send()).toThrow('改变');
  expect(codex.calls).toHaveLength(0);
  sessions.action(dir, { type: 'stop', jobId: workspace.state.jobId! });
  await job;
});

it('blocks transfer when the actual candidate changes while the answer is being accepted', async () => {
  const { recipient, resume, send, workspace, hub, codex, claude } = await interrupted();
  const job = resume(recipient().confirmation);
  await ready(() => workspace.state.requests?.[0]?.phase === 'waiting');
  const sending = send();
  hub.statuses = hub.statuses.map((s) => ({ ...s, installed: s.id === 'claude' }));
  await sending;
  await job;
  expect(codex.calls).toHaveLength(0);
  expect(claude.calls).toHaveLength(0);
  expect(workspace.state.messages.at(-1)?.content).toContain('改变');
});

it('checks the same member’s model and allows an unchanged recipient to continue', async () => {
  const { recipient, resume, send, workspace, claude } = await interrupted(true);
  expect(recipient()).toMatchObject({ candidate: 'claude', requiresConfirmation: false });
  team('codex-1', 'claude-2');
  expect(recipient().requiresConfirmation).toBe(true);
  expect(() => resume()).toThrow('确认');
  team('codex-1');
  const job = resume();
  await ready(() => workspace.state.requests?.[0]?.phase === 'waiting');
  await send();
  await job;
  expect(claude.calls).toHaveLength(1);
});

it('requires a fresh confirmation for old records without proof of the asking model', async () => {
  const { claude, cid, id } = await interrupted(true);
  const saved = loadWorkspace(dir)!;
  delete saved.requests![0].recipient;
  saveWorkspace(dir, saved);
  const fresh = new ProjectSessions(() => {}, (cwd) => Hub.open(cwd, { adapters: { claude } }));
  await fresh.open(dir);
  expect(fresh.helpRecipient(dir, cid, id)).toMatchObject({
    original: 'claude', candidate: 'claude', requiresConfirmation: true,
  });
  expect(() => fresh.respond(dir, cid, { id, action: 'resume' }, preflight)).toThrow('确认');
  expect(claude.calls).toHaveLength(0);
});

it('keeps the request interrupted when nobody is available', async () => {
  const { recipient, resume, hub, workspace } = await interrupted();
  hub.statuses = hub.statuses.map((s) => ({ ...s, installed: false }));
  expect(recipient().candidate).toBeUndefined();
  expect(() => resume()).toThrow('暂无');
  expect(workspace.state.requests?.[0].phase).toBe('interrupted');
});

it('keeps the waiting card when the confirmed candidate becomes unavailable before submission', async () => {
  const { recipient, resume, send, hub, workspace, sessions, codex } = await interrupted();
  const job = resume(recipient().confirmation);
  await ready(() => workspace.state.requests?.[0]?.phase === 'waiting');
  try {
    hub.statuses = hub.statuses.map((s) => ({ ...s, installed: false }));
    expect(() => send()).toThrow('改变');
    expect(workspace.state.requests?.[0].phase).toBe('waiting');
    expect(codex.calls).toHaveLength(0);
  } finally {
    sessions.stopAll();
    await job;
  }
});

it('binds a named member to its effective API model and destination, excluding connection secrets', async () => {
  const { cid, id } = await interrupted();
  const member = 'compatible@writer';
  saveTeam(dir, {
    lead: member, reviewer: member, enabledAgents: [member], agents: { [member]: { model: 'writer-only' } },
  });
  vi.stubEnv('AGENT_HUB_API_BASE', 'https://alpha.invalid/v1');
  vi.stubEnv('AGENT_HUB_API_MODEL', 'account-default');
  vi.stubEnv('AGENT_HUB_API_KEY', 'dummy-local-fixture');
  const compatible = new MockAdapter('compatible', () => ({ text: 'unused' }));
  const writer = new MockAdapter(member, () => ({ text: 'ok' }));
  const sessions = new ProjectSessions(() => {}, (d) =>
    Hub.open(d, { adapters: { compatible, [member]: writer } }));
  const { workspace } = await sessions.open(dir);
  const preview = () => sessions.helpRecipient(dir, cid, id);
  const resume = (token?: string) => sessions.respond(dir, cid, { id, action: 'resume' }, preflight, token);
  const info = preview();
  expect(info).toMatchObject({
    original: 'claude', candidate: member, candidateModel: 'writer-only', candidateService: 'alpha.invalid',
  });
  expect(JSON.stringify(info)).not.toContain('dummy-local-fixture');
  vi.stubEnv('AGENT_HUB_API_BASE', 'https://beta.invalid/v1');
  expect(() => resume(info.confirmation)).toThrow('确认');
  const job = resume(preview().confirmation);
  await ready(() => workspace.state.requests?.[0]?.phase === 'waiting');
  expect(JSON.stringify(loadWorkspace(dir))).not.toContain('dummy-local-fixture');
  vi.stubEnv('AGENT_HUB_API_BASE', 'https://alpha.invalid/v1');
  try {
    const response = { id: workspace.state.requests![0].id, ...answer };
    expect(() => sessions.respond(dir, cid, response, preflight)).toThrow('改变');
    expect(writer.calls).toHaveLength(0);
    expect(compatible.calls).toHaveLength(0);
  } finally {
    sessions.stopAll();
    await job;
  }
});
