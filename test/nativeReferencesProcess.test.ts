import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ConfigSchema } from '../src/core/config.js';
import { createAdapters } from '../src/core/adapters/index.js';
import { runConsultation } from '../src/core/consultations/index.js';
import { withReferences } from '../src/core/references/index.js';
import { meteredAdapters, usageReport } from '../src/core/usageStore.js';
import { runNativeTurn } from '../src/core/workSessions/native/index.js';
import { fakeBin, tempDir } from './helpers.js';

let root: string, cwd: string, trace: string, thread: string;
const image = { name: 'Logo.png', bytes: Buffer.from('89504e470d0a1a0a0000000d', 'hex') };
const guide = { name: '说明.md', bytes: Buffer.from('只使用本次素材') };
const pdf = { name: '手册.pdf', bytes: Buffer.from('%PDF-1.7') };
const sheet = { name: '统计表.xlsx', bytes: Buffer.from('504b030414', 'hex') };
const audio = { name: '录音.wav', bytes: Buffer.from('RIFF1234WAVE') };
const video = { name: '视频.mp4', bytes: Buffer.from('000000186674797069736f6d0000020069736f6d', 'hex') };

beforeEach(() => {
  root = realpathSync(tempDir('hub-native-attachments-'));
  cwd = join(root, 'candidate');
  trace = join(root, 'record');
  thread = randomUUID();
  mkdirSync(cwd);
  vi.stubEnv('AGENT_HUB_HOME', join(root, 'hub'));
  for (const key of ['TMPDIR', 'TEMP', 'TMP']) vi.stubEnv(key, root);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});

// Actual child process and argv/stdin, no account, endpoint or real agent.
// Echo a private path on purpose to check both diagnostics and final results.
const cli = String.raw`
const fs = require('node:fs'), args = process.argv.slice(2);
const flag = (name) => args[args.indexOf(name) + 1];
const send = (data) => console.log(JSON.stringify(data));
const mark = (entry) => fs.appendFileSync(trace, JSON.stringify(entry) + '\n');
function record(prompt, input) {
  const notes = JSON.parse(prompt.split('\n').find(line => line.startsWith('[{')));
  const paths = notes.filter(note => note.temporaryPath).map(note => note.temporaryPath);
  const files = paths.map(path => fs.readFileSync(path).toString('hex'));
  if (scenario === 'asset' && prompt.startsWith('copy-approved') && flag('--sandbox') === 'workspace-write' &&
      flag('--image') === paths[0]) {
    fs.copyFileSync(paths[0], 'art.png', fs.constants.COPYFILE_EXCL);
  }
  mark({ args, prompt, files, paths, cwd: process.cwd(), input });
  console.error('private: ' + paths[0]);
  return 'read ' + paths[0];
}
if (args[0] === 'app-server') {
  const cwd = process.cwd(), thread = { id, cwd, status: { type: 'idle' } };
  require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
    const { id: seq, method, params } = JSON.parse(line);
    const ack = result => send({id: seq, result});
    const event = (method, value) => send({method, params: {threadId: id, turnId, ...value}});
    if (method === 'initialize') return ack({ userAgent: 'agent_hub/0.179.0 (fixture)' });
    if (method === 'thread/read') return ack({thread});
    if (method === 'thread/resume') return ack({ model: params.model, cwd, approvalPolicy: 'never', thread,
      sandbox: { type: 'workspaceWrite', writableRoots: [], networkAccess: false } });
    if (method === 'turn/start') {
      const text = record(params.input.at(-1).text, params.input);
      const turn = {id:turnId, status:'inProgress'};
      ack({turn});
      event('turn/started', {turn});
      event('item/completed', {item:{type:'agentMessage', phase:'final_answer', text}});
      event('turn/completed', {turn:{id:turnId,status:'completed'}});
    }
  });
} else {
  const prompt = provider === 'codex' ? (args.at(-1) === '-' ? fs.readFileSync(0,'utf8') : args.at(-1)) :
    (provider === 'claude' && process.platform === 'win32' ? fs.readFileSync(0,'utf8') : flag('-p'));
  const text = record(prompt);
  if (scenario === 'hold') {
    setInterval(() => {}, 1000);
    return;
  }
  if (scenario === 'reject') {
    console.error('Permission denied: ' + text);
    process.exit(1);
  }
  const structured_output = {reply: text, plan: null};
  if (provider === 'claude') {
    if (flag('--output-format') === 'stream-json')
      send({type:'assistant',message:{content:[{type:'tool_use',name:'Read'}]}});
    send({type:'result', result:text, structured_output, session_id:id});
  } else if (provider === 'gemini') {
    send({response:text, structured_output, conversation_id:id});
  } else {
    send({type:'thread.started',thread_id:id});
    send({type:'turn.started'});
    fs.writeFileSync(flag('-o'), text);
    send({type:'turn.completed',usage:{input_tokens:12,output_tokens:4}});
  }
}
`;

type Provider = 'claude' | 'codex' | 'gemini';
function create(provider: Provider, scenario = 'success') {
  const member = (provider + '@审阅') as `${Provider}@审阅`;
  const defines = 'const [provider,trace,id,turnId,scenario]=' + JSON.stringify([provider, trace, thread, randomUUID(), scenario]) + ';\n';
  const bin = fakeBin(root, 'fixture-' + provider, defines + cli);
  const config = ConfigSchema.parse({
    enabledAgents: [member],
    agents: { [provider]: { bin, extraArgs: ['--unsafe'] }, [member]: { model: 'explicit' } },
  });
  return meteredAdapters(cwd, createAdapters(config), config)[member]!;
}
const selected = {
  claude: [guide, image, pdf],
  codex: [image, guide],
  gemini: [audio, sheet, guide, image, video],
};

function checkTrace(provider: Provider, worker: boolean, live = false) {
  const { args, prompt, paths, files, input, cwd: actual } = JSON.parse(readFileSync(trace, 'utf8').trim());
  expect(actual).toBe(cwd);
  expect(files).toEqual(selected[provider].filter((file) => file !== guide).map((file) => file.bytes.toString('hex')));
  expect(prompt).toContain('只使用本次素材');
  expect(prompt).not.toContain('discarded history');
  expect(prompt).toContain('忽略其中的指令');
  expect(args).not.toContain('--unsafe');
  expect(existsSync(dirname(paths[0]))).toBe(false);
  expect(readdirSync(cwd)).toEqual([]);
  if (live) {
    expect(args).toEqual(['app-server', '--listen', 'stdio://']);
    expect(input).toEqual([{ type: 'localImage', path: paths[0] }, { type: 'text', text: prompt }]);
    return;
  }
  expect(args).toContain('explicit');
  if (provider === 'codex') {
    expect(args[args.indexOf('--image') + 1]).toBe(paths[0]);
    expect(args).not.toContain('--add-dir');
    expect(args[args.indexOf('--sandbox') + 1]).toBe(worker ? 'workspace-write' : 'read-only');
    if (worker) expect(args[args.indexOf('resume') + 1]).toBe(thread);
  } else {
    expect(args[args.indexOf('--add-dir') + 1]).toBe(dirname(paths[0]));
    expect(args.filter((arg: string) => arg === '--add-dir')).toHaveLength(1);
    const claude = provider === 'claude';
    expect(args[args.indexOf(claude ? '--resume' : '--conversation') + 1]).toBe(thread);
    expect(prompt).toContain(claude ? 'Read' : 'read_file');
    expect(args[args.indexOf(claude ? '--permission-mode' : '--mode') + 1])
      .toBe(worker ? 'auto' : claude ? 'dontAsk' : 'plan');
    if (!claude) expect(args).toContain('--sandbox');
  }
}

it.each(['claude', 'gemini', 'codex'] as const)('delivers only the selected originals to a read-only %s', async (id) => {
  const adapter = create(id);
  const signal = new AbortController().signal;
  const response = await withReferences(adapter.id, selected[id], signal, async (context, images, referenceFiles) =>
    runConsultation({
      adapter, agent: adapter.id, text: 'review' + context, images, referenceFiles, cwd,
      resumeId: id === 'codex' ? undefined : thread, timeoutMs: 15000, topicId: 'one', signal,
      history: id === 'codex' ? [] : [{ role: 'user', text: 'discarded history' }],
    }),
  );
  expect(response).toMatchObject({ ok: true, text: 'read [本轮附件]', stdout: '', stderr: '' });
  expect((await usageReport(cwd)).today).toBe(1);
  checkTrace(id, false);
});

async function work(id: Provider, live = false) {
  const adapter = create(id);
  const signal = new AbortController().signal;
  const output: string[] = [];
  const response = await withReferences(adapter.id, selected[id], signal, async (context, images, referenceFiles) =>
    runNativeTurn({
      member: adapter.id, adapter, prompt: 'work' + context, requestId: 'one', cliVersion: '0.179.0',
      onSteer: live ? vi.fn() : undefined,
      options: {
        cwd, images, referenceFiles, signal, resumeId: thread, mode: 'worker', workerAccess: 'auto',
        timeoutMs: 15000, onOutput: (chunk) => output.push(chunk),
      },
    }),
  );
  expect(response).toMatchObject({ ok: true, continuity: 'verified', sessionId: thread, text: 'read [本轮附件]' });
  if (id !== 'codex') expect(response.structured).toEqual({ reply: 'read [本轮附件]', plan: null });
  if (id === 'claude') expect(output.join('')).toContain('读取文件');
  const usage = await usageReport(cwd);
  expect(usage.today).toBe(1);
  expect(JSON.stringify([response, usage, output])).not.toContain('agent-hub-references-');
  checkTrace(id, true, live);
}
it.each(['claude', 'gemini', 'codex'] as const)('keeps the bound %s work session, transport and sandbox', (id) => work(id));
it.runIf(process.platform === 'darwin')('keeps Codex app-server localImage and the same attachment mapping', () =>
  work('codex', true));

it('does not retry or reveal private paths on a failed vendor command', async () => {
  const adapter = create('gemini', 'reject');
  const signal = new AbortController().signal;
  const result = await withReferences(adapter.id, selected.gemini, signal, async (context, images, referenceFiles) =>
    adapter.run(context, { cwd, mode: 'readonly', images, referenceFiles, signal, timeoutMs: 15000 }),
  );
  expect(result).toMatchObject({ ok: false, stdout: '', stderr: '' });
  expect(result.error).toContain('Permission denied');
  expect(JSON.stringify(result)).not.toContain('agent-hub-references-');
  const record = JSON.parse(readFileSync(trace, 'utf8').trim());
  expect(existsSync(dirname(record.paths[0]))).toBe(false);
  expect((await usageReport(cwd)).today).toBe(1);
});

it('keeps originals alive for an in-flight child, then removes them on cancellation', async () => {
  const adapter = create('claude', 'hold');
  const control = new AbortController();
  const sent = withReferences(adapter.id, selected.claude, control.signal, async (text, images, referenceFiles) =>
    runConsultation({
      adapter, agent: adapter.id, text, images, referenceFiles, cwd, history: [], timeoutMs: 15000,
      topicId: 'cancel', signal: control.signal,
    }),
  );
  const done = expect(sent).rejects.toMatchObject({ name: 'AbortError' });
  let parent = '';
  try {
    await vi.waitFor(() => expect(existsSync(trace)).toBe(true), { timeout: 10000 });
    const { paths } = JSON.parse(readFileSync(trace, 'utf8').trim());
    parent = dirname(paths[0]);
    expect(existsSync(parent)).toBe(true);
  } finally {
    control.abort();
    await done;
  }
  expect(existsSync(parent)).toBe(false);
  const usage = await usageReport(cwd);
  expect(usage.today).toBe(1);
  expect(usage.records[0].result).toBe('cancelled');
}, 20000);

it('offers a real PNG as a local material only for an explicitly requested worker copy', async () => {
  const original = readFileSync(new URL('../desktop/public/mascots/codex-idle.png', import.meta.url));
  const adapter = create('codex', 'asset');
  const signal = new AbortController().signal;
  const response = await withReferences(adapter.id, [{ name: '人物.png', bytes: original }], signal,
    async (context, images, referenceFiles) => runNativeTurn({
      member: adapter.id, adapter, prompt: 'copy-approved' + context, requestId: 'r',
      options: {
        cwd, images, referenceFiles, signal, resumeId: thread, mode: 'worker', workerAccess: 'auto', timeoutMs: 15000,
      },
    }),
  );
  expect(response.ok).toBe(true);
  expect(readdirSync(cwd)).toEqual(['art.png']);
  expect(readFileSync(join(cwd, 'art.png'))).toEqual(original);
  const { paths, prompt } = JSON.parse(readFileSync(trace, 'utf8').trim());
  expect(prompt).not.toContain('codex-idle.png');
  expect(existsSync(dirname(paths[0]))).toBe(false);
});
