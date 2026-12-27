import { existsSync, linkSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createAdapters } from '../src/core/adapters/index.js';
import { ConfigSchema } from '../src/core/config.js';
import { runConsultation } from '../src/core/consultations/index.js';
import { runHubWorker } from '../src/core/engine/dispatch.js';
import { runHubLoop } from '../src/core/engine/loop.js';
import { runLocalModel } from '../src/core/localModels/index.js';
import { withReferences } from '../src/core/references/index.js';
import type { AgentRunOptions } from '../src/core/types.js';
import { meteredAdapters, usageReport } from '../src/core/usageStore.js';
import { runNativeTurn } from '../src/core/workSessions/native/index.js';
import { runAppServer } from '../src/core/workSessions/native/appServer.js';
import { fakeBin, MockAdapter, tempDir } from './helpers.js';

let root: string, project: string, cwd: string, bin: string, launched: string;
const pdf = { name: '讲义.pdf', bytes: Buffer.from('%PDF-1.7') };
const image = { name: '设计.png', bytes: Buffer.from('89504e470d0a1a0a0000000d', 'hex') };

beforeEach(() => {
  root = realpathSync(tempDir('hub-references-guard-'));
  project = join(root, 'project');
  cwd = join(root, 'candidate');
  launched = join(root, 'launched');
  mkdirSync(project);
  mkdirSync(cwd);
  for (const key of ['TMPDIR', 'TEMP', 'TMP']) vi.stubEnv(key, root);
  vi.stubEnv('AGENT_HUB_HOME', join(root, 'hub'));
  vi.stubGlobal('fetch', vi.fn(async () => { throw Error('network disabled'); }));
  bin = fakeBin(root, 'unused', 'require("node:fs").writeFileSync(' + JSON.stringify(launched) + ', "unexpected");');
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});

function clients() {
  const config = ConfigSchema.parse({
    agents: { claude: { bin }, codex: { bin }, gemini: { bin }, kimi: { bin }, dsh: { bin } },
  });
  return meteredAdapters(project, createAdapters(config));
}

it('rejects a non-issued original before starting any provider and releases the reservation', async () => {
  const adapters = clients();
  const path = join(root, 'agent-hub-references-fake', 'input-1.pdf');
  mkdirSync(dirname(path));
  writeFileSync(path, pdf.bytes);
  for (const key of ['claude', 'codex', 'gemini', 'dsh', 'kimi', 'compatible', 'ollama', 'lmstudio', 'qwen'] as const) {
    const answer = await adapters[key]!.run('question', { cwd, mode: 'readonly', referenceFiles: [path] });
    expect(answer, key).toMatchObject({ ok: false, dispatched: false });
    expect(JSON.stringify(answer)).not.toContain(path);
  }
  expect(existsSync(launched)).toBe(false);
  expect(fetch).not.toHaveBeenCalled();
  expect((await usageReport(project)).today).toBe(0);
});

it('refuses native originals at the Hub worker, tool loop, local transport and Codex app server', async () => {
  const opts: AgentRunOptions = {
    cwd, mode: 'worker', workerAccess: 'auto', referenceFiles: [join(root, 'test.pdf')],
    usageTag: { kind: 'task', runId: 'r' }, signal: new AbortController().signal,
  };
  await expect(runHubWorker(project, 'ollama', { mode: 'auto' }, 'q', opts)).rejects.toThrow('Hub 工具');
  const turn = vi.fn();
  const result = await runHubLoop('q', opts, {
    turn, tools: [{ name: 'git_status', description: 'test', parameters: {} }], execute: vi.fn(),
  });
  expect(result).toMatchObject({ ok: false, dispatched: false });
  expect(turn).not.toHaveBeenCalled();
  const local = { mode: 'readonly' as const, referenceFiles: opts.referenceFiles };
  expect(await runLocalModel({ service: { provider: 'ollama' }, modelId: 'test' }, 'q', local))
    .toMatchObject({ ok: false, dispatched: false, errorCode: 'UNSUPPORTED_CAPABILITY' });
  expect(await runAppServer({ bin, opts, sandbox: 'workspace-write', prompt: 'q', onSteer: vi.fn() }))
    .toMatchObject({ ok: false, dispatched: false });
  expect(existsSync(launched)).toBe(false);
});

it('does not accept the paths of another currently live invocation of the same member', async () => {
  const adapter = new MockAdapter('claude', () => ({ text: 'accepted' }));
  const consult = (referenceFiles?: string[]) => runConsultation({
    adapter, agent: adapter.id, text: 'q', referenceFiles, timeoutMs: 1000,
    cwd, topicId: 'topic', history: [], signal: new AbortController().signal,
  });
  await withReferences('claude', [pdf], undefined, async (_text, _images, outer) => {
    await withReferences('claude', [pdf], undefined, async (_context, _pictures, inner) => {
      expect((await consult(outer)).dispatched).toBe(false);
      expect((await consult(inner)).ok).toBe(true);
    });
    expect((await consult(outer)).ok).toBe(true);
  });
  expect(adapter.calls).toHaveLength(2);
});

it('never recursively removes a foreign directory substituted for a temporary folder', async () => {
  let actual = '', foreign = '';
  const action = withReferences('claude', [pdf], undefined, async (_context, _images, files) => {
    const dir = dirname(files![0]);
    actual = dir + '-moved';
    renameSync(dir, actual);
    mkdirSync(dir);
    foreign = join(dir, 'unrelated');
    writeFileSync(foreign, 'keep');
  });
  await expect(action).rejects.toThrow('清理');
  expect(readFileSync(foreign, 'utf8')).toBe('keep');
  expect(existsSync(actual)).toBe(true);
});

it.each(['file', 'extra', 'link', 'cancel', 'wrongMember', 'missingImage', 'mixedBatch'] as const)(
  'refuses %s before starting a metered command',
  async (scenario) => {
    const adapters = clients(), control = new AbortController();
    await withReferences('claude', [image, pdf], control.signal, async (context, images, referenceFiles) => {
      const path = referenceFiles![0];
      if (scenario === 'file') {
        renameSync(path, join(root, 'removed'));
        writeFileSync(path, pdf.bytes);
      }
      if (scenario === 'extra') writeFileSync(join(dirname(path), 'extra'), 'unrelated');
      if (scenario === 'link') linkSync(path, join(root, 'hardlink'));
      if (scenario === 'cancel') control.abort();
      if (scenario === 'missingImage') images = undefined;
      if (scenario === 'mixedBatch') images = [join(root, 'other.png')];
      const provider = scenario === 'wrongMember' ? 'gemini' : 'claude';
      const result = await adapters[provider]!.run(context, { cwd, mode: 'readonly', images, referenceFiles });
      expect(result).toMatchObject({ ok: false, dispatched: false });
      expect(JSON.stringify(result)).not.toContain(path);
    });
    expect(existsSync(launched)).toBe(false);
    expect((await usageReport(project)).today).toBe(0);
  },
);

it('does not fall back to legacy images if every image in a live attachment batch is replaced', async () => {
  const to = new MockAdapter('claude', () => ({ text: 'unexpected' }));
  await withReferences('claude', [image], undefined, async (context) => {
    const answer = await runConsultation({
      adapter: to, agent: to.id, cwd, topicId: 'question', history: [], text: context,
      timeoutMs: 5000, signal: new AbortController().signal, images: [join(root, 'other.png')],
    });
    expect(answer.dispatched).toBe(false);
  });
  expect(to.calls).toHaveLength(0);
});

it('checks the exact worker alias before dispatch, not only the vendor', async () => {
  const adapter = new MockAdapter('claude@乙', () => ({ text: 'unexpected' }));
  await withReferences('claude@甲', [pdf], undefined, async (prompt, images, referenceFiles) => {
    const result = await runNativeTurn({
      member: adapter.id, adapter, prompt, requestId: 'r1',
      options: { cwd, mode: 'worker', workerAccess: 'auto', images, referenceFiles },
    });
    expect(result).toMatchObject({ ok: false, dispatched: false });
  });
  expect(adapter.calls).toHaveLength(0);
});

it('snapshots source bytes before yielding and rejects expired async callbacks', async () => {
  const source = { name: pdf.name, bytes: Buffer.from(pdf.bytes) };
  const adapter = new MockAdapter('claude', () => ({ text: 'unexpected' }));
  let release!: () => void, delayed!: Promise<void>;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const task = withReferences('claude', [source], undefined, async (text, images, referenceFiles) => {
    expect(readFileSync(referenceFiles![0])).toEqual(pdf.bytes);
    delayed = gate.then(async () => {
      const result = await runConsultation({
        adapter, agent: adapter.id, cwd, topicId: 'r', history: [], text, images, referenceFiles,
        timeoutMs: 5000, signal: new AbortController().signal,
      });
      expect(result.dispatched).toBe(false);
    });
  });
  source.bytes.fill(0);
  await task;
  release();
  await delayed;
  expect(adapter.calls).toHaveLength(0);
});
