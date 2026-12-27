import { posix } from 'node:path';
import { compileClassic, type ClassicScriptChecks } from '../verification915/reuse/index.js';
import { relativeName } from '../hubTools/safety.js';

// IDs are byte-for-byte case-sensitive after HTML character-reference
// decoding. Only handle unambiguous numeric and basic named forms here.
function literalId(raw: string) {
  if (!raw || /[\0<>{}]|\$\(|<%/.test(raw)) return;
  return raw.replace(/&(amp|lt|gt|quot|apos|#(?:[xX][a-fA-F0-9]{1,6}|\d{1,7}));/g, (match, entity:string) => {
    if (!entity.startsWith('#')) return ({amp:'&',lt:'<',gt:'>',quot:'"',apos:"'"} as Record<string,string>)[entity];
    const code = Number('0'+entity.slice(1));
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) &&
      !(code >= 128 && code < 160) ? String.fromCodePoint(code) : match;
  });
}

export type Kind = 'html' | 'css' | 'script' | 'asset';
export type Resource = { file: string; kind: Kind };

// Pure, per-file findings. Never cache access decisions, resolved file objects,
// executable scripts, URLs, input text or a verdict for an entire dependency graph.
export function parseStatic(file: string, kind: Exclude<Kind, 'asset'>, text: string, classic?: ClassicScriptChecks) {
  const refs = new Map<string, Resource>();
  const failures = new Set<string>();
  let external = 0, scripts = 0, modules = 0, dynamic = 0, limited = false, count = 0;

  function reference(raw: string | undefined, type: Kind) {
    const value = raw?.trim();
    if (!value || value.startsWith('#') || value.startsWith('?')) return;
    if (++count > 2048) { limited = true; return; }
    if (/^(?:https?:|\/\/)/i.test(value)) { external++; return; }
    if (/^(?:data|mailto|tel):/i.test(value)) return;
    if (/^[a-z][a-z0-9+.-]*:/i.test(value) || /[{}]|&(?:#|[a-z]+;)/i.test(value.split(/[?#]/, 1)[0])) {
      dynamic++;
      return;
    }
    try {
      const path = decodeURIComponent(value.split(/[?#]/, 1)[0]);
      if (path.includes('\\') || path.startsWith('//')) throw Error();
      const target = path.startsWith('/') ? path.slice(1) : posix.join(posix.dirname(file), path);
      const local = relativeName(posix.normalize(target));
      refs.set(type + ':' + local, { file: local, kind: type });
    } catch {
      limited = true; // Ambiguous encodings, hidden files and traversal.
    }
  }

  function css(source: string) {
    // Skip comments and quoted CSS strings (including generated content).
    const token = /\/\*[\s\S]*?(?:\*\/|$)|@import\s*["']([^"']+)["']|\burl\(\s*(?:"([^"]*)"|'([^']*)'|([^'")\s]+))\s*\)|"[^"]*"|'[^']*'/gi;
    for (const m of source.matchAll(token)) {
      const url = m[1] ?? m[2] ?? m[3] ?? m[4];
      if (url) reference(url, m[1] || /\.css(?:[?#]|$)/i.test(url) ? 'css' : 'asset');
    }
  }

  function script(source: string) {
    if (++scripts > 128) { limited = true; return; }
    try {
      // Compile a classic script only. No run*, context, loader, import or
      // project-supplied tooling. Never include compiler output or source.
      if (kind === 'html' && classic) classic.check(file, source);
      else compileClassic(source);
    } catch (error) {
      if ((error as Error).name === 'SyntaxError') failures.add('JavaScript 语法错误');
      else limited = true;
    }
  }

  if (kind === 'script') script(text);
  if (kind === 'css') css(text);
  if (kind === 'html') {
    if (!text.trim()) failures.add('内容为空');
    if (/^<<<<<<< .*\r?\n[\s\S]*^=======\r?\n[\s\S]*^>>>>>>> /m.test(text)) failures.add('存在冲突标记');
    const ids = new Map<string,number>();
    let templateDepth = 0, line = 1, cursor = 0;
    const tag = /<!--[\s\S]*?(?:-->|$)|<\/template\s*>|<([a-z][a-z0-9-]*)\b/gi;
    const close = /<\/(script|style|title|textarea|noscript|iframe|xmp|noembed|noframes)\s*>/gi;
    let m: RegExpExecArray | null;
    while ((m = tag.exec(text))) {
      if (!m[1]) {
        if (m[0].startsWith('</')) templateDepth=Math.max(0,templateDepth-1);
        continue;
      }
      const name = m[1].toLowerCase();
      const start = tag.lastIndex;
      let quote = '';
      while (tag.lastIndex < text.length) {
        const c = text[tag.lastIndex++];
        if (quote) { if (quote === c) quote = ''; }
        else if (c === '"' || c === "'") quote = c;
        else if (c === '>') break;
      }
      if (tag.lastIndex - start > 16384 || text[tag.lastIndex - 1] !== '>') { limited = true; break; }
      const attrs = new Map<string, string>();
      const attribute = /(?:^|\s)([^\s"'=<>/]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+))/g;
      for (const a of text.slice(start, tag.lastIndex - 1).matchAll(attribute)) {
        const key = a[1].toLowerCase();
        if (!attrs.has(key)) attrs.set(key, a[2] ?? a[3] ?? a[4]);
      }
      const rawId = attrs.get('id');
      if (!templateDepth && rawId) {
        const id = literalId(rawId);
        if (id && ids.size < 16384) {
          while (cursor < m.index) if (text[cursor++] === '\n') line++;
          const previous = ids.get(id);
          // Report line numbers, never raw values from project data.
          if (previous) failures.add('HTML 重复 ID · '+previous+' / '+line);
          else ids.set(id,line);
        } else if (id) limited = true;
        else dynamic++;
      }
      if (name === 'template') templateDepth++;
      if (name === 'base' && attrs.has('href')) {
        // A custom document base can redirect even apparently relative URLs.
        refs.clear();
        limited = true;
        break;
      }
      let raw = '';
      if (/^(?:script|style|title|textarea|noscript|iframe|xmp|noembed|noframes)$/.test(name)) {
        close.lastIndex = tag.lastIndex;
        let end;
        do { end = close.exec(text); } while (end && end[1].toLowerCase() !== name);
        if (!end) {
          limited = true;
          tag.lastIndex = text.length;
        } else {
          raw = text.slice(tag.lastIndex, end.index);
          tag.lastIndex = close.lastIndex;
        }
      }
      if (attrs.has('style')) css(attrs.get('style')!);
      const src = attrs.get('src'), href = attrs.get('href');
      if (name === 'script') {
        const type = attrs.get('type')?.split(';')[0].trim().toLowerCase();
        const classic = !type || /^(?:text|application)\/(?:java|ecma)script$/.test(type);
        if (type === 'module') modules++;
        if (src) reference(src, classic ? 'script' : 'asset');
        else if (classic && raw.trim()) script(raw);
      } else if (name === 'style') css(raw);
      else if (name === 'link') reference(href, /\.css(?:[?#]|$)/i.test(href ?? '') ? 'css' : 'asset');
      else if (name === 'object') reference(attrs.get('data'), 'asset');
      else if (name === 'image' || name === 'use') reference(href ?? attrs.get('xlink:href'), 'asset');
      else if (name === 'a' || name === 'iframe') {
        const url = name === 'a' ? href : src;
        if (/\.html?(?:[?#]|$)/i.test(url ?? '')) reference(url, 'html');
        else if (url && /^(?:https?:|\/\/)|\.[a-z0-9]{1,8}(?:[?#]|$)/i.test(url)) reference(url, 'asset');
      } else if (/^(?:img|audio|video|track|source|input)$/.test(name)) {
        reference(src, 'asset');
        if (name === 'video') reference(attrs.get('poster'), 'asset');
        const set = attrs.get('srcset');
        if (set && !/data:/i.test(set))
          for (const part of set.split(',')) reference(part.trim().split(/\s+/, 1)[0], 'asset');
      }
    }
  }
  return { refs: [...refs.values()], failures: [...failures], external, modules, scripts, limited, dynamic };
}
