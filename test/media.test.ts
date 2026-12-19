import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  checkFiles,
  ClaudeAdapter,
  CodexAdapter,
  GeminiAdapter,
  generateMedia,
  Hub,
  loadConfig,
  validateSelection,
  type MediaRequest,
} from '../src/core/index.js';
import { frame, parseModel } from '../src/core/mesh.js';
import { makeMesh, renderObj, renderScore } from '../src/core/studio.js';
import { ProjectSessions } from '../desktop/electron/sessions.js';
import { loadWorkspace } from '../desktop/electron/workspaces.js';
import { MockAdapter, tempDir } from './helpers.js';

beforeEach(() => {
  vi.stubEnv('AGENT_HUB_HOME', tempDir());
  for (const name of ['OPENAI_API_KEY', 'GOOGLE_API_KEY', 'GEMINI_API_KEY']) vi.stubEnv(name, undefined);
  vi.stubGlobal('fetch', vi.fn());
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWv8AAAAASUVORK5CYII=',
  'base64',
);
const picture = { name: '原型.png', bytes: png };
const scene = { parts: [{ shape: 'box', size: [1, 2, 3], center: [0, 0, 0], rotation: [0, 45, 0], color: '#f19966' }] };
const score = { notes: [{ pitch: 60, start: 0, duration: 0.15, velocity: 0.7, voice: 'keys' }] };
const recording = { name: '访谈.wav', bytes: renderScore(score) };
const video = Buffer.from('000000186674797069736f6d0000020069736f6d', 'hex');
const key = 'test-private-value';
function team() {
  return {
    claude: new MockAdapter('claude', () => ({ structured: { reply: '收到', plan: null } })),
    gemini: new MockAdapter('gemini', () => ({ text: '访谈摘要' })),
    codex: new MockAdapter('codex', () => ({ structured: scene })),
  };
}

describe('multimodal input', () => {
  it('rejects traversal, wrong content, incompatible modes and oversized batches', () => {
    for (const file of [
      { ...picture, name: '../原型.png' },
      { ...picture, name: 'demo.pdf' },
      { ...picture, name: 'demo.mp3' },
      { ...picture, name: 'demo.mov' },
      { ...picture, name: 'demo.txt' },
      { ...recording, name: 'demo.png' },
    ])
      expect(() => checkFiles([file], 'chat')).toThrow();
    expect(() => checkFiles([picture], 'compose')).toThrow();
    expect(() => validateSelection(Array(6).fill({ name: 'a.png', size: 1 }), 'chat')).toThrow(/5 个/);
    expect(() => validateSelection([{ name: 'a.png', size: 21 * 1024 * 1024 }], 'chat')).toThrow(/20 MB/);
    expect(() => validateSelection(Array(2).fill({ name: 'a.mp4', size: 17 * 1024 * 1024 }), 'chat')).toThrow(/32 MB/);
    expect(() => validateSelection([{ name: 'a.md', size: 50 * 1024 }], 'chat')).toThrow(/48 KB/);
  });
  it('isolates the selected recording, sends images to the Lead and cleans up both folders', async () => {
    const adapters = team();
    adapters.gemini = new MockAdapter('gemini', (p, opts) => {
      expect(opts.mode).toBe('readonly');
      expect(readdirSync(opts.cwd)).toEqual(['input-1.wav']);
      expect(p).toContain('read_file');
      return { text: '访谈摘要' };
    });
    adapters.claude = new MockAdapter('claude', (p, opts) => {
      expect(p).toContain('访谈摘要');
      expect(p).toContain('设计要求');
      expect(readFileSync(opts.images![0])).toEqual(png);
      return { structured: { reply: '分析完毕', plan: null } };
    });
    const hub = await Hub.open(tempDir(), { adapters });
    const files = [picture, recording, { name: '说明.md', bytes: Buffer.from('设计要求') }];
    expect((await hub.chat('分析', undefined, files)).reply).toBe('分析完毕');
    expect(existsSync(adapters.gemini.calls[0].opts.cwd)).toBe(false);
    expect(existsSync(adapters.claude.calls[0].opts.images![0])).toBe(false);
    const history = JSON.stringify(hub.serializeLead());
    expect(history).not.toContain('agent-hub-media-');
    expect(history).not.toContain(png.toString('base64'));
  });
  it('stops when a PDF could not be read instead of asking a Lead to guess', async () => {
    const adapters = team();
    adapters.claude = new MockAdapter('claude', () => ({ text: 'UNREADABLE' }));
    const hub = await Hub.open(tempDir(), { adapters });
    await expect(hub.chat('读一下', undefined, [{ name: '文档.pdf', bytes: Buffer.from('%PDF-1.7') }])).rejects.toThrow(
      /Claude 未能解析/,
    );
    expect(adapters.claude.calls).toHaveLength(1);
    expect(existsSync(adapters.claude.calls[0].opts.cwd)).toBe(false);
    expect(hub.serializeLead().history).toEqual([]);
  });
  it('passes private image paths to each CLI and limits image tool permissions', () => {
    const config = loadConfig().agents;
    const opts = { cwd: '/repo', images: ['/files/1.png', '/files/2.png'], mode: 'readonly' as const };
    const codex = new CodexAdapter(config.codex);
    expect(codex.buildArgs('look', opts, { lastMessage: 'last' }).slice(-6)).toEqual([
      '--image',
      '/files/1.png',
      '--image',
      '/files/2.png',
      '--',
      'look',
    ]);
    for (const adapter of [new ClaudeAdapter(config.claude), new GeminiAdapter(config.gemini)]) {
      const args = adapter.buildArgs('look', opts);
      expect(args.filter((x) => x === '--add-dir')).toHaveLength(1);
      expect(args[args.indexOf('--add-dir') + 1]).toBe('/files');
      expect(args[1]).toContain('/files/2.png');
    }
    const args = new GeminiAdapter(config.gemini).buildArgs('paint', {
      cwd: '/tmp/media',
      mode: 'worker',
      isolatedMedia: true,
    });
    expect(args).toContain('--sandbox');
    expect(args).not.toContain('--dangerously-skip-permissions');
  });
});

describe('CLI creation and local rendering', () => {
  it.each(['codex', 'gemini'] as const)(
    'requires an actual image from %s and cleans the working folder',
    async (id) => {
      const adapters = team();
      adapters[id] = new MockAdapter(id, (p, opts) => {
        expect(p).toContain(id === 'codex' ? 'image_generation' : 'generate_image');
        writeFileSync(join(opts.cwd, 'result.png'), png);
        return { text: 'done' };
      });
      const mode = id === 'codex' ? 'codex-image' : 'gemini-image';
      const file = await generateMedia('风景', { mode, files: [] }, adapters);
      expect(file.bytes).toEqual(png);
      expect(existsSync(adapters[id].calls[0].opts.cwd)).toBe(false);
      await expect(generateMedia('参考', { mode, files: [picture] }, adapters)).rejects.toThrow(/仅复制/);
      expect(fetch).not.toHaveBeenCalled();
    },
  );
  it('rejects symlinks and non-image results without paid fallback', async () => {
    const adapters = team();
    const request = { mode: 'codex-image' as const, files: [picture] };
    for (const kind of ['link', 'invalid', 'missing']) {
      adapters.codex = new MockAdapter('codex', (_, o) => {
        const dest = join(o.cwd, 'result.png');
        if (kind === 'link') symlinkSync(o.images![0], dest);
        if (kind === 'invalid') writeFileSync(dest, 'not an image');
        return { text: 'done' };
      });
      await expect(generateMedia('绘画', request, adapters)).rejects.toThrow();
      expect(existsSync(adapters.codex.calls[0].opts.cwd)).toBe(false);
    }
    expect(fetch).not.toHaveBeenCalled();
  });
  it('renders a bounded mesh and 44.1 kHz PCM without executing model output', async () => {
    const obj = renderObj(makeMesh(scene)).toString();
    expect(obj.match(/^f /gm)).toHaveLength(16);
    expect(obj).not.toMatch(/NaN|Infinity/);
    expect(() => makeMesh({ parts: Array(81).fill(scene.parts[0]) })).toThrow(/几何/);
    expect(() => renderScore({ notes: [{ ...score.notes[0], pitch: 200 }] })).toThrow(/乐谱/);
    const adapters = team();
    adapters.claude = new MockAdapter('claude', () => ({ structured: score }));
    const output = await generateMedia('钢琴', { mode: 'compose', agent: 'claude', files: [] }, adapters);
    expect(output.bytes.readUInt32LE(24)).toBe(44100);
    expect(output.bytes.readUInt32LE(40)).toBe(output.bytes.length - 44);
    expect(output.bytes.subarray(44).some((v) => v !== 0)).toBe(true);
    expect(adapters.claude.calls[0].opts.mode).toBe('readonly');
  });
  it('previews only local triangles and renders distinct views of the exported model', () => {
    const mesh = parseModel(renderObj(makeMesh(scene)).toString())!;
    expect(mesh.faces).toHaveLength(16);
    const a = Buffer.from(frame(mesh, 0)),
      b = Buffer.from(frame(mesh, Math.PI / 3));
    expect(a.length).toBe(640 * 480 * 3);
    expect(a.equals(b)).toBe(false);
    expect(parseModel('mtllib remote.mtl')).toBeUndefined();
    expect(parseModel('f 1 2 3')).toBeUndefined();
  });
  it('stops before starting the agent when canceled', async () => {
    const adapters = team();
    await expect(
      generateMedia('动画', { mode: 'animation', files: [] }, adapters, AbortSignal.abort()),
    ).rejects.toThrow();
    expect(adapters.codex.calls).toHaveLength(0);
  });
});

describe('explicitly billed media', () => {
  const req: MediaRequest = { mode: 'openai-image', files: [], apiKey: key, confirmApi: true };
  it('requires a key and explicit consent even when the environment has a key', async () => {
    await expect(generateMedia('图', { ...req, apiKey: undefined }, team())).rejects.toThrow(/API Key/);
    vi.stubEnv('OPENAI_API_KEY', key);
    await expect(generateMedia('图', { ...req, apiKey: undefined, confirmApi: false }, team())).rejects.toThrow(/确认/);
    expect(fetch).not.toHaveBeenCalled();
  });
  it('sends credentials in the header and reads Images API data', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ data: [{ b64_json: png.toString('base64') }] }));
    const output = await generateMedia('图', req, team());
    const [url, options] = vi.mocked(fetch).mock.calls[0];
    expect(url).toBe('https://api.openai.com/v1/images/generations');
    expect(options?.headers).toMatchObject({ Authorization: 'Bearer ' + key });
    expect(JSON.parse(String(options?.body))).toEqual({ model: 'gpt-image-2.6-flare', prompt: '图' });
    expect(output.bytes).toEqual(png);
  });
  it.each([
    ['google-image', 'image', png, 'png'],
    ['google-video', 'video', video, 'mp4'],
    ['google-music', 'audio', recording.bytes, 'wav'],
  ] as const)('extracts %s only from model output', async (mode, kind, bytes, ext) => {
    vi.mocked(fetch).mockResolvedValueOnce(
      Response.json({
        status: 'completed',
        steps: [
          { type: 'model_output', content: [{ type: kind, data: bytes.toString('base64') }] },
          { type: 'user_input', content: [{ type: kind, data: 'invalid' }] },
        ],
      }),
    );
    const files = kind === 'audio' ? [] : [picture];
    const output = await generateMedia('海边', { ...req, mode, files }, team());
    const [url, options] = vi.mocked(fetch).mock.calls[0];
    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/interactions');
    expect(options?.headers).toMatchObject({ 'x-goog-api-key': key, 'Api-Revision': '2026-05-20' });
    expect(options?.body).not.toContain(key);
    if (files.length) expect(JSON.parse(String(options?.body)).input[1].mime_type).toBe('image/png');
    expect(output).toMatchObject({ kind, ext, bytes });
  });
  it.each([200, 403, 429, 500])(
    'does not echo the response or retry on HTTP %i with an invalid body',
    async (status) => {
      vi.mocked(fetch).mockResolvedValueOnce(new Response(key, { status }));
      const failure = await generateMedia('视频', { ...req, mode: 'google-video' }, team()).catch((err) => err);
      expect(failure).toBeInstanceOf(Error);
      expect(failure.message).not.toContain(key);
      expect(fetch).toHaveBeenCalledTimes(1);
    },
  );
});

describe('workspace files', () => {
  it('separates media by conversation, restores it on restart and never serializes keys or binary data', async () => {
    const dir = tempDir();
    const adapters = team();
    const open = () =>
      new ProjectSessions(
        () => {},
        (p) => Hub.open(p, { adapters }),
      );
    const sessions = open();
    const { workspace } = await sessions.open(dir);
    const cid = workspace.state.conversationId;
    await sessions.chat(dir, '读图', undefined, cid, { mode: 'chat', files: [picture] });
    const input = workspace.state.messages[0].files![0];
    expect(readFileSync(sessions.asset(dir, cid, input.id).path)).toEqual(png);
    await sessions.chat(dir, '建模', undefined, cid, { mode: 'model', files: [] });
    const model = workspace.state.messages.at(-1)!.artifact!;
    expect(model.kind).toBe('model');
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ data: [{ b64_json: png.toString('base64') }] }));
    await sessions.chat(dir, '新图', undefined, cid, {
      mode: 'openai-image',
      files: [],
      confirmApi: true,
      apiKey: key,
    });
    const persisted = JSON.stringify(loadWorkspace(dir));
    expect(persisted).not.toContain(key);
    expect(persisted).not.toContain(png.toString('base64'));
    expect(persisted).not.toContain('"bytes"');
    sessions.action(dir, { type: 'reset', from: cid });
    const other = workspace.state.conversationId;
    expect(other).not.toBe(cid);
    expect(() => sessions.asset(dir, cid, input.id)).toThrow();
    expect(() => sessions.asset(dir, other, input.id)).toThrow();
    expect((await sessions.conversations(dir, '原型.png'))[0].id).toBe(cid);
    const restarted = open();
    await restarted.open(dir);
    restarted.action(dir, { type: 'switch-conversation', from: other, id: cid });
    expect(readFileSync(restarted.asset(dir, cid, model.id).path)).toEqual(renderObj(makeMesh(scene)));
    expect(() => restarted.asset(dir, cid, '../' + input.id)).toThrow();
  });
});
