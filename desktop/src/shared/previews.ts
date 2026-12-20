const types: Record<string, string> = {
  html: 'text/html',
  htm: 'text/html',
  md: 'text/markdown',
  markdown: 'text/markdown',
  obj: 'model/obj',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  mov: 'video/quicktime',
  flac: 'audio/flac',
  aac: 'audio/aac',
  mp4: 'video/mp4',
  webm: 'video/webm',
  wav: 'audio/wav',
  mp3: 'audio/mpeg',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
  csv: 'text/csv',
  tsv: 'text/tsv',
};
export function previewType(name: string) {
  const ext = name.split('.').pop()?.toLowerCase() || '';
  if (Object.hasOwn(types, ext)) return types[ext];
  return /^(txt|json|jsonl|xml|sql|css|scss|less|toml|ya?ml|jsx?|tsx?|[cm][jt]s|py|rb|go|rs|swift|vue|svelte|java|hpp|c|cpp|h|sh|kt|dart|php)$/i.test(
    ext,
  )
    ? 'text/plain'
    : '';
}
export function previewRank(file: string) {
  const type = previewType(file);
  if (type === 'text/html') return /(^|\/)index\.html?$/i.test(file) ? 0 : 1;
  if (type.startsWith('image/')) return 2;
  if (/^(video|audio|model)\//.test(type)) return 3;
  if (type === 'text/markdown') return 4;
  if (type === 'text/csv' || type === 'text/tsv') return 5;
  return type ? 6 : 7;
}
export interface ProjectPreview {
  type: string;
  body: string;
  truncated?: boolean;
  resources?: Record<string, string>;
}

export interface PreviewSource {
  dir: string;
  runId?: string;
}
export interface PreviewEntry {
  name: string;
  type: string;
  size: number;
  modified: number;
}
export interface DevPreview {
  framework: 'React' | 'Vue' | 'Vite' | 'Next.js';
  command: string;
  unavailable?: string;
}
export interface DevPageRequest extends PreviewSource {
  token: string;
  bounds: PreviewBounds;
}
export interface DevPageStatus {
  phase: 'starting' | 'running' | 'error';
  command: string;
  logs: string[];
  error?: string;
}
export interface DevPreviewClient {
  startDevPage?(request: DevPageRequest): Promise<void>;
  devPageStatus?(token: string): Promise<DevPageStatus>;
  capturePage?(token: string): Promise<Uint8Array>;
}

export interface PreviewIndex {
  dev?: DevPreview;
  entries: PreviewEntry[];
  limited: boolean;
  electron: boolean;
}
export interface PreviewBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface PageRequest extends PreviewSource {
  token: string;
  name: string;
  interactive: boolean;
  bounds: PreviewBounds;
}
export function previewCommand(input: string) {
  return /^(?:\/preview|(?:请|帮我|给我)?(?:预览(?:一下|下)?(?:这个|当前)?(?:项目|应用|网页|页面|效果|成果)?|看看(?:效果|预览)|打开预览))[！!。？?]*$/i.test(
    input.trim(),
  );
}
