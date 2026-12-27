import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { join } from 'node:path';
import type { AdapterMap } from './adapters/index.js';
import { checkFiles, imageFormat, inMediaFolder } from './attachments.js';
import { MODES, mediaAgent, provider, selectableAgent, type Asset, type MediaRequest } from './mediaTypes.js';
import {
  makeMesh,
  renderAnimation,
  renderObj,
  renderScore,
  sceneSchema,
  sceneTask,
  scoreSchema,
  scoreTask,
} from './studio.js';
import { isAgentId, providerId } from './types.js';
import { extractJson } from './json.js';

export interface GeneratedFile {
  kind: Asset['kind'];
  ext: string;
  bytes: Buffer;
  source: string;
}
const apiModels = {
  'openai-image': 'gpt-image-2.6-flare',
  'google-image': 'gemini-nano-banana-3',
  'google-music': 'lyria-4',
  'google-video': 'gemini-omni-1.2-flash',
} as const;

export function validateMedia(prompt: string, request: MediaRequest) {
  if (!prompt.trim() || prompt.length > 16000) throw new Error('请填写不超过 16000 字的描述。');
  const { mode, agent, files } = request;
  if (typeof mode !== 'string' || !Object.hasOwn(MODES, mode)) throw new Error('不支持的媒体类型。');
  checkFiles(files, mode);
  if (selectableAgent(mode) && agent !== undefined && !isAgentId(agent))
    throw new Error('请选择可用的 Agent。');
  const vendor = provider(mode);
  if (vendor) {
    if (!request.confirmApi) throw new Error('需要先确认本次独立计费的 API 调用。');
    if (!getKey(request)) throw new Error(`请提供 ${vendor} API Key，CLI 登录无法作为 API Key 使用。`);
  }
}
function getKey(r: MediaRequest) {
  return (
    r.apiKey?.trim() ||
    (provider(r.mode) === 'Google'
      ? process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY
      : process.env.OPENAI_API_KEY)
  );
}
// A CLI may exit successfully after writing only a header. Check container
// boundaries without decompressing untrusted pixels in the host process.
function completeImage(b: Buffer, ext: 'png' | 'jpg' | 'webp') {
  if (ext === 'jpg') return b.length > 16 && b.indexOf(Buffer.from([0xff, 0xda]), 2) > 2 &&
    b.lastIndexOf(Buffer.from([0xff, 0xd9])) > b.indexOf(Buffer.from([0xff, 0xda]), 2);
  if (ext === 'webp') return b.length >= 30 && b.readUInt32LE(4) === b.length - 8 &&
    ['VP8 ', 'VP8L', 'VP8X'].includes(b.toString('ascii', 12, 16)) && b.readUInt32LE(16) <= b.length - 20;
  if (b.length < 57 || b.readUInt32BE(8) !== 13 || b.toString('ascii', 12, 16) !== 'IHDR' ||
      !b.readUInt32BE(16) || !b.readUInt32BE(20)) return false;
  let data = false;
  for (let pos = 33; pos + 12 <= b.length;) {
    const size = b.readUInt32BE(pos);
    const type = b.toString('ascii', pos + 4, pos + 8);
    if (type === 'IDAT' && size) data = true;
    if (type === 'IEND') return data && size === 0 && pos + 12 === b.length;
    pos += size + 12;
  }
  return false;
}

function checkedImage(bytes: Buffer, source: string): GeneratedFile {
  const ext = imageFormat(bytes);
  if (!ext || !completeImage(bytes, ext)) throw new Error('没有收到有效的 PNG、JPEG 或 WebP 图片。');
  return { kind: 'image', ext, source, bytes };
}

async function generateApi(prompt: string, req: MediaRequest, signal: AbortSignal): Promise<GeneratedFile> {
  const mode = req.mode as keyof typeof apiModels;
  const model = apiModels[mode],
    key = getKey(req)!;
  const openai = mode === 'openai-image';
  const kind = mode === 'google-video' ? 'video' : mode === 'google-music' ? 'audio' : 'image';
  const input = req.files.length
    ? [
        { type: 'text', text: prompt },
        ...req.files.map((f) => {
          const ext = imageFormat(f.bytes)!;
          return {
            type: 'image',
            mime_type: 'image/' + (ext === 'jpg' ? 'jpeg' : ext),
            data: Buffer.from(f.bytes).toString('base64'),
          };
        }),
      ]
    : prompt;
  const headers: Record<string, string> = openai
    ? { Authorization: 'Bearer ' + key }
    : { 'x-goog-api-key': key, 'Api-Revision': '2026-05-20' };
  const url = openai
    ? 'https://api.openai.com/v1/images/generations'
    : 'https://generativelanguage.googleapis.com/v1beta/interactions';
  const response = await fetch(url, {
    method: 'POST',
    redirect: 'error',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify(openai ? { model, prompt } : { model, input }),
    signal,
  }).catch(() => {
    signal.throwIfAborted();
    throw new Error('无法连接媒体服务，请检查网络。本次请求不会自动重试。');
  });
  if (!response.ok) {
    const msg = [401, 403].includes(response.status)
      ? '请检查 Key、计费和模型访问权限。'
      : response.status === 429
        ? '请检查限额。'
        : '请检查模型可用性和输入要求。';
    throw new Error(`${model} 请求失败（HTTP ${response.status}）。${msg}`);
  }
  if (!response.body) throw new Error('媒体接口没有响应内容。');
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 96 * 1024 * 1024) {
      await reader.cancel();
      throw new Error('生成结果超出大小限制。');
    }
    chunks.push(Buffer.from(value));
  }
  type Part = { type: string; data?: string };
  let json: {
    data?: { b64_json: string }[];
    steps?: { type: string; content?: Part[] }[];
    outputs?: Part[];
    status?: string;
  };
  try {
    json = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    // A parser error may include parts of a provider's response. Never persist it in the conversation.
    throw new Error('媒体服务响应格式异常，请在服务端核对本次请求。');
  }
  if (json.status && json.status !== 'completed') throw new Error('媒体服务未返回完成状态，请在服务端核对本次任务。');
  const parts =
    json.steps?.filter((s) => s.type === 'model_output').flatMap((s) => s.content ?? []) ?? json.outputs ?? [];
  const b64 = openai ? json.data?.[0]?.b64_json : parts.filter((p) => p.type === kind && p.data).at(-1)?.data;
  if (typeof b64 !== 'string' || !b64) throw new Error('接口未返回可保存的媒体。请检查内容要求和模型权限。');
  const bytes = Buffer.from(b64, 'base64');
  if (kind === 'image') return checkedImage(bytes, model);
  if (kind === 'video' && bytes.length > 16 && bytes.toString('ascii', 4, 8) === 'ftyp')
    return { kind, bytes, ext: 'mp4', source: model };
  if (kind === 'audio' && bytes.length > 44) {
    if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WAVE')
      return { kind, bytes, ext: 'wav', source: model };
    if (bytes.toString('ascii', 0, 3) === 'ID3' || (bytes[0] === 255 && (bytes[1] & 224) === 224))
      return { kind, bytes, ext: 'mp3', source: model };
  }
  throw new Error('媒体输出不是预期格式，未保存。');
}

export async function generateMedia(
  prompt: string,
  req: MediaRequest,
  adapters: AdapterMap,
  abort?: AbortSignal,
): Promise<GeneratedFile> {
  validateMedia(prompt, req);
  const { mode, files } = req;
  if ((mode === 'compose' || mode === 'google-music') && files.length)
    throw new Error('使用音乐参考前需要先确认提取风格。');
  if (mode === 'chat') throw new Error('请选择创作模式。');
  const timeout = AbortSignal.timeout(600000);
  const signal = abort ? AbortSignal.any([abort, timeout]) : timeout;
  signal.throwIfAborted();
  if (provider(mode)) return generateApi(prompt, req, signal);
  const id = mediaAgent(mode, req.agent);
  if (!id || !adapters[id]) throw new Error('请先在团队中启用相应的创作成员。');
  const adapter = adapters[id];
  return inMediaFolder(files, async (cwd, images) => {
    const base = { cwd, signal, images, isolatedMedia: true, timeoutMs: 540000 };
    if (mode === 'codex-image' || mode === 'gemini-image') {
      const parent = await lstat(cwd, { bigint: true });
      const tool = providerId(id) === 'codex' ? 'image_generation' : 'generate_image';
      const result = await adapter.run(
        `只使用原生 ${tool} 图片生成工具，根据末尾需求和参考图生成一张原始位图。把生成结果复制为工作目录下的 result.png。不要用代码绘图、调用其他服务或读取无关文件。若无该工具或无法保存请报告失败。需求为以下 JSON 字符串：\n${JSON.stringify(prompt)}`,
        { ...base, mode: 'worker' },
      );
      signal.throwIfAborted();
      const output = join(cwd, 'result.png');
      const info = await lstat(output).catch(() => undefined);
      if (!result.ok || !info?.isFile() || info.nlink !== 1 || info.size > 32 * 1024 * 1024)
        throw new Error(`${adapter.name} 未交付图片。请检查 CLI 登录、原生图片工具权限或改用图片 API。`);
      const folder = await lstat(cwd, { bigint: true });
      if (!folder.isDirectory() || folder.dev !== parent.dev || folder.ino !== parent.ino || folder.birthtimeNs !== parent.birthtimeNs)
        throw Error('创作目录已变化，未读取结果。');
      const handle = await open(output, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
      const bytes = Buffer.alloc(info.size);
      try {
        const valid = async () => {
          const current = await handle.stat();
          if (!current.isFile() || current.dev !== info.dev || current.ino !== info.ino || current.nlink !== 1 ||
              current.size !== info.size || current.ctimeMs !== info.ctimeMs) throw Error('生成的图片已变化。');
        };
        await valid();
        if ((await handle.read(bytes, 0, bytes.length, 0)).bytesRead !== bytes.length)
          throw Error('生成的图片不完整。');
        await valid();
      } finally { await handle.close(); }
      signal.throwIfAborted();
      if (files.some((f) => bytes.equals(f.bytes))) throw new Error('Agent 仅复制了参考图，未生成新图片。');
      return checkedImage(bytes, adapter.name + ' · ' + tool);
    }
    const music = mode === 'compose';
    const result = await adapter.run('用户的创作描述\n' + prompt, {
      ...base,
      mode: 'readonly',
      systemPrompt: (music ? scoreTask : sceneTask) + ' 只输出符合结构的 JSON，禁止执行命令或写文件。',
      schema: music ? scoreSchema : sceneSchema,
    });
    signal.throwIfAborted();
    if (!result.ok) throw new Error(`${adapter.name} 未给出有效的创作结果。请检查登录、额度和模型支持。`);
    const data = result.structured ?? extractJson(result.text);
    const source = adapter.name + ' · 本地渲染';
    if (music) return { kind: 'audio', source, ext: 'wav', bytes: renderScore(data) };
    const scene = makeMesh(data);
    if (mode === 'animation')
      return { kind: 'video', source, ext: 'mp4', bytes: await renderAnimation(scene, cwd, signal) };
    return { kind: 'model', source, ext: 'obj', bytes: renderObj(scene) };
  });
}
