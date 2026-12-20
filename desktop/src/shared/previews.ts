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
