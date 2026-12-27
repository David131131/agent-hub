import { FORMATS, inputKind, validateSelection, type InputKind, type MediaMode } from '../../../../src/core/mediaTypes.js';
import { acceptsReference, resourceOnly } from '../../../../src/core/references/capabilities.js';
import { tr } from '../../i18n/index.js';
import { libraryMessages } from '../../i18n/references913.js';
import type { ReferenceItem, ReferenceResult } from '../../shared/references.js';
import type { AgentId } from '../../shared/types.js';

export type FileInfo = Pick<File, 'name' | 'size'>;
export type Restrictions = {
  mode?: MediaMode;
  kinds?: readonly InputKind[];
  member?: AgentId;
  limit?: 4 | 5;
  workResources?: boolean;
};

export const allKinds = Object.keys(FORMATS) as InputKind[];
export const memberKinds = (images: boolean) => images ? allKinds : allKinds.filter(k => k !== 'image');

export function extensions({ mode = 'chat', member, kinds, workResources }: Restrictions) {
  return allKinds.filter(k => !kinds || kinds.includes(k)).flatMap(kind => FORMATS[kind].filter(ext => {
    const name = 'file.' + ext;
    if (member && !acceptsReference(member, name) && !(workResources && resourceOnly(member, name))) return false;
    if (mode !== 'chat') {
      try { validateSelection([{ name, size: 1 }], mode); }
      catch { return false; }
    }
    return true;
  }));
}

export function kindName(kind: InputKind, allowed: readonly string[]) {
  switch (kind) {
    case 'text': return tr("文本");
    case 'image': return tr("图片");
    case 'audio': return tr("音频");
    case 'video': return tr("视频");
    case 'document': return allowed.includes('pdf') ? allowed.includes('docx') ? tr("文档") : 'PDF' : 'Office';
  }
}

export function formats(allowed: readonly string[]) {
  const kinds = allKinds.filter(k => FORMATS[k].some(ext => allowed.includes(ext)));
  return kinds.map(k => kindName(k, allowed)).join(' · ');
}

export const fileAccept = (allowed: readonly string[]) => allowed.map(ext => '.' + ext).join(',');
export const sizeLabel = (n: number) => n >= 1048576 ? (n / 1048576).toFixed(1) + ' MiB'
  : n >= 1024 ? Math.ceil(n / 1024) + ' KiB' : n + ' B';

export function selectionIssue(files: readonly FileInfo[], policy: Restrictions): string {
  if (!files.length) return '';
  if (policy.limit === 4 && files.length > 4) return tr("每次最多添加 4 个附件。");
  try {
    if (files.some(f => !Number.isSafeInteger(f.size))) return tr("请检查附件大小。");
    validateSelection([...files], policy.mode ?? 'chat');
  } catch (e) {
    const message = e instanceof Error ? e.message : '';
    return message.startsWith('暂不支持 .') ? tr("请选择支持的文件格式。") : tr(message);
  }
  const allowed = extensions(policy);
  if (files.some(f => !allowed.includes(f.name.split('.').at(-1)!.toLowerCase()))) {
    if (allowed.length && allowed.every(ext => FORMATS.text.includes(ext))) return tr("这位成员仅支持文本文件。");
    if (allowed.includes('png') && allowed.includes('mp4') && allowed.includes('docx') && !allowed.includes('pdf'))
      return tr("该成员仅支持文本文件和图片，以及 Office 文档、音频和视频。");
    return tr("当前成员不支持这些文件，请移除后再发送。");
  }
  return '';
}

// Only match pins from this listing and this conversation. Two conversations
// can legitimately have the same file ID or the same filename.
export const pinKey = (item: ReferenceItem) =>
  JSON.stringify([item.scope, item.conversationId, item.id, item.revision]);

// Electron can prepend the IPC operation to the message. Keep only known,
// application-owned explanations, never a local path or a raw stack trace.
export function libraryMessage(e: unknown, fallback: string) {
  const text = e instanceof Error ? e.message : typeof e === 'string' ? e : '';
  for (const [source, english] of Object.entries(libraryMessages)) {
    if (text.endsWith(source) || text.endsWith(english)) return tr(source);
  }
  return fallback;
}

export const warningText = (message: string) => libraryMessage(message, tr("部分素材暂时不可用，请刷新后再试。"));

export function visibleItem(item: ReferenceItem, scope: ReferenceItem['scope'], allowed: readonly string[]) {
  if (item.scope !== scope || !item.id || !item.revision || item.kind === 'model' ||
      !Number.isSafeInteger(item.size) || item.size <= 0 || (scope === 'chat' && !item.conversationId)) return false;
  try {
    return item.kind === inputKind(item.name) && allowed.includes(item.name.split('.').at(-1)!.toLowerCase());
  } catch { return false; }
}

export function sameFiles(a: readonly File[], b: readonly File[]) {
  return a.length === b.length && a.every((f, i) => f === b[i]);
}

export function atTrigger(event: KeyboardEvent, input: HTMLTextAreaElement) {
  const pos = input.selectionStart;
  return event.key === '@' && !event.repeat && !event.defaultPrevented && !event.isComposing && event.keyCode !== 229 &&
    !event.metaKey && !event.altKey && !event.ctrlKey && !input.disabled && !input.readOnly &&
    pos === input.selectionEnd && (pos === 0 || /\s/.test(input.value[pos - 1]));
}

const mime: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', aac: 'audio/aac', ogg: 'audio/ogg', flac: 'audio/flac',
  mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', pdf: 'application/pdf',
};

export function asFile(item: ReferenceItem, { items, bytes }: ReferenceResult) {
  const reply = items[0];
  if (items.length && (items.length !== 1 || pinKey(reply) !== pinKey(item) ||
    reply.name !== item.name || reply.kind !== item.kind || reply.size !== item.size))
    throw Error(tr("素材已变化，请刷新后重新选择。"));
  if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.byteLength !== item.size)
    throw Error(tr("素材已变化，请刷新后重新选择。"));
  const ext = item.name.split('.').at(-1)!.toLowerCase();
  return new File([new Uint8Array(bytes)], item.name, {
    type: item.kind === 'text' ? 'text/plain' : mime[ext] ?? 'application/octet-stream',
    lastModified: item.created,
  });
}

export async function uploads(files: readonly File[]) {
  return Promise.all(files.map(async file => {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.length !== file.size) throw Error(tr("附件已变化，请重新选择。"));
    return { name: file.name, bytes };
  }));
}
