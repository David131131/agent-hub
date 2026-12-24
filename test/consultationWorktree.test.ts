import { expect, it, vi } from 'vitest';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Hub, type AgentRunOptions } from '../src/core/index.js';
import { ProjectSessions } from '../desktop/electron/sessions.js';
import { fakeBin, makeRepo, MockAdapter, tempDir } from './helpers.js';

it('consults from the project while another member writes an isolated candidate and cancels only queued work', async () => {
  const home = tempDir();
  const path = makeRepo();
  vi.stubEnv('AGENT_HUB_HOME', home);
  const geminiBin = fakeBin(
    home,
    'agy',
    `
    const fs = require('node:fs');
    const original = fs.existsSync('README.md') && !fs.existsSync('output.txt');
    console.log(JSON.stringify({status:'SUCCESS',response:original?'original project':'wrong checkout',conversation_id:'isolated-id'}));
  `,
  );
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({
      agents: { gemini: { bin: geminiBin } },
      enabledAgents: ['claude', 'codex', 'gemini'],
      lead: 'claude',
      review: false,
    }),
  );
  let worker: AgentRunOptions | undefined;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const plan = {
    goal: 'update',
    summary: 'test',
    tasks: [{ id: 'a', title: 'feature', instructions: 'create output.txt', type: 'backend', dependsOn: [] }],
  };
  const adapters = {
    claude: new MockAdapter('claude', () => ({ structured: { reply: 'ready', plan } })),
    codex: new MockAdapter('codex', async (_, opts) => {
      if (opts.mode === 'worker') {
        writeFileSync(join(opts.cwd, 'output.txt'), 'candidate');
        worker = opts;
        await gate;
      }
      return { text: 'done' };
    }),
    gemini: new MockAdapter('gemini', () => ({ text: 'report' })),
  };
  const sessions = new ProjectSessions(
    () => {},
    async (dir) => Hub.open(dir, { adapters }),
  );
  let run: Promise<unknown> | undefined;
  try {
    const { workspace } = await sessions.open(path);
    await sessions.chat(path, 'create a file');
    run = sessions.execute(path, workspace.state.messages.at(-1)!.id, undefined, async () => 'worktree');
    await vi.waitFor(() => expect(worker).toBeDefined(), { timeout: 12000 });
    expect(readFileSync(join(worker!.cwd, 'output.txt'), 'utf8')).toBe('candidate');
    const center = sessions.consultations;
    const { projectKey, members } = center.command(path, { type: 'list' });
    function ask(member: 'codex' | 'gemini') {
      const fingerprint = members.find((m) => m.id === member)!.fingerprint;
      const { id } = center.command(path, { type: 'create', member, projectKey, fingerprint }).topics[0];
      return center
        .command(path, { type: 'send', id, projectKey, fingerprint, text: 'Check the project' })
        .topics.find((t) => t.id === id)!;
    }
    const queued = ask('codex');
    expect(queued.phase).toBe('queued');
    center.command(path, { type: 'stop', id: queued.id, projectKey, requestId: queued.requestId! });
    const active = ask('gemini');
    await vi.waitFor(() => expect(center.busy).toBe(false), { timeout: 10000 });
    const { topics } = center.command(path, { type: 'list' });
    expect(topics.find((t) => t.id === queued.id)).toMatchObject({ calls: 0, phase: 'stopped' });
    expect(topics.find((t) => t.id === active.id)?.messages.at(-1)?.text).toBe('original project');
    expect(workspace.state.activity).toBe('running');
    expect(worker!.signal?.aborted).toBe(false);
    release();
    await run;
    expect(workspace.state.delivery?.outcome).toBe('pending');
    expect(existsSync(join(path, 'output.txt'))).toBe(false);
  } finally {
    release();
    await run?.catch(() => {});
    vi.unstubAllEnvs();
    for (const fixture of [home, path]) rmSync(fixture, { recursive: true, force: true, maxRetries: 3 });
  }
}, 30000);
