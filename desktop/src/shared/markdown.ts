type Block =
  | { kind: 'code'; language: string; text: string }
  | { kind: 'list'; start?: number; items: string[] }
  | { kind: 'heading' | 'paragraph'; text: string };

export function markdownBlocks(text: string): Block[] {
  const blocks: Block[] = [];
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    const fence = /^(`{3,})([^`]*)$/.exec(line);
    if (fence) {
      const start = ++i;
      // An unfinished fence can occur while the model is streaming.
      while (i < lines.length) {
        const end = lines[i].trim();
        if (end.startsWith(fence[1]) && /^`+$/.test(end)) break;
        i++;
      }
      blocks.push({ kind: 'code', language: fence[2].trim().split(/\s/)[0], text: lines.slice(start, i).join('\n') });
      continue;
    }
    const item = /^(?:[-•*]|(\d{1,9})[.)])\s+(.+)$/.exec(line);
    if (item) {
      const start = item[1] === undefined ? undefined : Number(item[1]);
      const last = blocks.at(-1);
      if (last?.kind === 'list' && (last.start === undefined) === (start === undefined)) {
        last.items.push(item[2]);
      } else {
        blocks.push({ kind: 'list', start, items: [item[2]] });
      }
      continue;
    }
    const heading = /^#{1,6}\s+(.+)$/.exec(line);
    blocks.push(heading ? { kind: 'heading', text: heading[1] } : { kind: 'paragraph', text: lines[i] });
  }
  return blocks;
}

type Inline = { kind: 'code' | 'strong' | 'text'; text: string } | { kind: 'link'; text: string; href: string };

function webLink(raw: string): string | undefined {
  if (!/^https?:\/\//i.test(raw) || /[\s\\\u0000-\u001f]/.test(raw)) return;
  try {
    const url = new URL(raw);
    if (!url.username && !url.password) return url.href;
  } catch {
    // Keep malformed links as plain text.
  }
}

// Keep this subset text-only. In particular, never load remote images or interpret raw HTML.
export function markdownInline(line: string): Inline[] {
  const parts: Inline[] = [];
  const pattern =
    /`([^`]+)`|\*\*([^*]+)\*\*|\[([^\[\]]+)\]\(((?:[^()\s]|\([^()\s]*\))+)\)|<(https?:\/\/[^<>\s]+)>|\b(https?:\/\/[^\s<>"'`，。！？；、（）【】]+)/gi;
  let offset = 0;
  for (const match of line.matchAll(pattern)) {
    const [raw, code, strong, label, target, url, bare] = match;
    if (match.index > offset) parts.push({ kind: 'text', text: line.slice(offset, match.index) });
    if (code) parts.push({ kind: 'code', text: code });
    else if (strong) parts.push({ kind: 'strong', text: strong });
    else {
      const dest = target ?? url ?? bare.replace(/[.,!?;:]+$/, '');
      const href = webLink(dest);
      parts.push(href ? { kind: 'link', href, text: label ?? dest } : { kind: 'text', text: raw });
      if (href && bare && bare !== dest) parts.push({ kind: 'text', text: bare.slice(dest.length) });
    }
    offset = match.index + raw.length;
  }
  if (offset < line.length) parts.push({ kind: 'text', text: line.slice(offset) });
  return parts;
}
