// This module is shared with the renderer. It must not import Node modules.
import { isAgentId, memberForProvider, providerId, supportsRole, type AgentId } from './registry.js';

export const FORMATS = {
  image: ['png', 'jpg', 'jpeg', 'webp'],
  text: [
    'txt',
    'md',
    'mdx',
    'csv',
    'tsv',
    'json',
    'jsonl',
    'xml',
    'html',
    'css',
    'log',
    'js',
    'ts',
    'tsx',
    'jsx',
    'py',
    'go',
    'java',
    'c',
    'cpp',
    'rs',
    'yaml',
    'yml',
    'toml',
    'sql',
    'srt',
    'vtt',
    'obj',
  ],
  document: ['pdf', 'docx', 'pptx', 'xlsx'],
  audio: ['wav', 'mp3', 'm4a', 'aac', 'ogg', 'flac'],
  video: ['mp4', 'mov', 'webm'],
};
export const INPUT_ACCEPT = Object.values(FORMATS)
  .flat()
  .map((x) => '.' + x)
  .join(',');
export type InputKind = keyof typeof FORMATS;
export interface Upload {
  name: string;
  bytes: Uint8Array;
}
export interface Asset {
  id: string;
  name: string;
  size: number;
  kind: InputKind | 'model';
  source?: string;
}

export const MODES = {
  chat: { label: '对话', help: '支持图片和文本。PDF 由 Claude 读取，Office、音频和视频由 Gemini 读取。' },
  'codex-image': { label: '图片 · Codex', help: '调用 Codex 的原生生图工具，可加参考图片。需要账号支持。' },
  'gemini-image': {
    label: '图片 · Gemini',
    help: '调用 Antigravity 的 generate_image 工具，可加参考图片。需要账号支持。',
  },
  model: { label: '3D 模型 · OBJ', help: 'Agent 设计几何结构，本机导出低多边形 OBJ 模型。可加参考图片。' },
  animation: { label: '3D 动画 · MP4', help: 'Agent 设计几何场景，本机用 FFmpeg 渲染 6 秒环绕镜头。可加参考图片。' },
  compose: { label: '器乐作曲 · WAV', help: '本机合成器乐。可附一段音乐，经确认后由 Gemini 提取风格。' },
  'openai-image': { label: '图片 · GPT Image API', help: 'OpenAI Images API，使用独立的 OpenAI API Key。' },
  'google-image': { label: '图片 · Nano Banana API', help: 'Google Gemini API，可添加参考图片。' },
  'google-video': { label: '视频 · Gemini Omni API', help: 'Google Gemini API，生成含声音的视频，可添加参考图片。' },
  'google-music': { label: '歌曲 · Lyria API', help: 'Lyria 按描述作曲。可由 Gemini 分析一段音乐，API 仅接收描述与风格。' },
} as const;
export type MediaMode = keyof typeof MODES;
export type Creation = Exclude<MediaMode, 'chat'>;
export interface MediaRequest {
  mode: MediaMode;
  agent?: AgentId;
  files: Upload[];
  apiKey?: string;
  confirmApi?: boolean;
  /** Opt in to making the selected originals available to approved recipients for this plan only. */
  shareReferences?: boolean;
  /** Displayed recipients only. The host derives the actual recipients again. */
  expectedRecipients?: AgentId[];
}
export function provider(mode: MediaMode) {
  return mode.startsWith('google-') ? 'Google' : mode.startsWith('openai-') ? 'OpenAI' : undefined;
}
export function selectableAgent(mode: MediaMode) {
  return mode === 'model' || mode === 'compose' || mode === 'animation';
}
/** Native image tools require their own provider even when a different member is Lead. */
export function mediaAgent(mode: MediaMode, selected?: AgentId, enabled?: readonly AgentId[]): AgentId | undefined {
  if (mode === 'chat' || provider(mode)) return;
  const owner = mode === 'codex-image' ? 'codex' : mode === 'gemini-image' ? 'gemini' : undefined;
  const preferred =
    selected && isAgentId(selected) && (!owner || providerId(selected) === owner) ? selected : (owner ?? 'codex');
  const id =
    !enabled || enabled.includes(preferred) ? preferred : owner ? memberForProvider(enabled, owner) : undefined;
  return id && supportsRole(id, 'worker') ? id : undefined;
}
export function inputKind(name: string): InputKind {
  const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
  if (!name.includes('.') || name.startsWith('.') || /[/\\\x00-\x1f]/.test(name) || name.length > 255)
    throw new Error('请检查附件名称。');
  for (const [kind, extensions] of Object.entries(FORMATS)) if (extensions.includes(ext)) return kind as InputKind;
  throw new Error(`暂不支持 .${ext} 文件，请改用图片、文档、文本或音视频。`);
}
export function validateSelection(files: { name: string; size: number }[], mode: MediaMode) {
  if (!Object.hasOwn(MODES, mode)) throw new Error('未知创作模式。');
  if (files.length > 5 || files.reduce((n, f) => n + f.size, 0) > 32 * 1024 * 1024)
    throw new Error('每次最多 5 个文件，总计不超过 32 MB。');
  let text = 0;
  for (const f of files) {
    const kind = inputKind(f.name);
    if (f.size <= 0 || f.size > 20 * 1024 * 1024) throw new Error('附件不能为空，单个文件最多 20 MB。');
    if (kind === 'text') text += f.size;
    if (mode === 'compose' || mode === 'google-music') {
      if (kind !== 'audio' || files.length !== 1) throw new Error('音乐创作仅支持一份参考音频。');
    } else if (mode !== 'chat' && (kind !== 'image' || mode === 'openai-image'))
      throw new Error('当前创作模式不支持这些附件，请先移除或更换模式。');
  }
  if (text > 48 * 1024) throw new Error('本轮文本附件总计最多 48 KB，请选取相关片段。');
}
