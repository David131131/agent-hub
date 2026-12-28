import type { DebugMessage } from '../../shared/development.js';
import type { CodeLocation, ContentMatch } from '../../shared/editor.js';
import { safeReviewFile, sensitiveReviewText } from '../workSessions/recovery.js';

// A small, deterministic outline for loose files as well as projects without a
// language server. Treat names as navigation suggestions, not semantic bindings.
const declaration =
  /^\s*(?:(?:export|default|declare|public|private|protected|abstract|static|async|pub|override|readonly|internal|final|sealed|open)\s+)*(?:function\s*\*?|const|let|var|class|interface|enum|type|def|fn|func|struct|trait|record|namespace|module|impl)\s+([\p{L}_$][\p{L}\p{N}_$]*)/u;
const method =
  /^\s*(?:(?:get|set|async|public|private|protected|static|override|abstract)\s+)*([\p{L}_$][\p{L}\p{N}_$]*)\s*\([^;]{0,180}\)\s*(?::[^;{]+)?\{/u;
function nameIn(line: string) {
  const label = declaration.exec(line)?.[1] ?? method.exec(line)?.[1];
  return label && !/^(if|for|while|switch|catch|with|function|return)$/.test(label) ? label : undefined;
}
export function isDefinition(hit: ContentMatch) {
  const name = hit.excerpt.slice(hit.offset, hit.offset + hit.length);
  return name === nameIn(hit.excerpt);
}
export function fileSymbols(path: string, source: string, filter: string): ContentMatch[] {
  const needle = filter.toLowerCase();
  const found: ContentMatch[] = [];
  let start = 0,
    line = 1;
  while (start < source.length && found.length < 300 && line <= 50000) {
    const end = source.indexOf('\n', start);
    const text = source.slice(start, Math.min(start + 320, end < 0 ? source.length : end));
    const name = nameIn(text) ?? (/\.md(?:own)?$/i.test(path) ? /^#{1,6}\s+(.+)/.exec(text)?.[1] : undefined);
    if (name && name.toLowerCase().includes(needle)) {
      const decl = declaration.exec(text);
      const offset = decl
        ? decl[0].length - name.length
        : method.test(text)
          ? text.slice(0, text.indexOf('(')).trimEnd().length - name.length
          : text.indexOf(name);
      found.push({ path, line, column: offset + 1, length: name.length, excerpt: text, offset });
    }
    if (end < 0) break;
    start = end + 1;
    line++;
  }
  return found;
}

// Compiler / interpreter diagnostics only. Do not turn an arbitrary terminal
// line into a file URL. The editor validates the path again at open time.
function entry(path: string, dir: string, row: string, col?: string): CodeLocation | undefined {
  if (path.startsWith('file://')) {
    if (!path.startsWith('file:///')) return;
    path = path.slice(7).replace(/^\/(?=[a-zA-Z]:\/)/, '');
    try {
      path = decodeURIComponent(path);
    } catch {
      return;
    }
  }
  const root = dir.replaceAll('\\', '/').replace(/\/$/, '') + '/';
  if (path.startsWith(root)) path = path.slice(root.length);
  path = path.replace(/^\.\//, '');
  if (!safeReviewFile(path) || path.length > 1024) return;
  const line = Number(row),
    column = Number(col ?? 1);
  if (line < 1 || column < 1 || line > 1000000 || column > 1000000) return;
  return { path, line, column };
}

export function diagnosticLocation(log: string, dir: string): CodeLocation | undefined {
  const text = log.slice(0, 2048).replaceAll('\\', '/').trim();
  const location =
    /^File "([^"]{1,1024})", line (\d+)/.exec(text) ??
    /^(?:at (?:async )?(?:[^(\n]*\()?)?((?:file:\/\/\/?)?(?:[a-zA-Z]:\/)?[^\n<>:"|]{1,1024}\.[\w-]{1,12})(?::|\()(\d+)(?:[:,](\d+))?/.exec(
      text,
    ) ??
    /(?:^|\s|\()((?:file:\/\/\/?)?(?:[a-zA-Z]:\/)?[^\s()<>:"|]{1,512}\.[\w-]{1,12})(?::|\()(\d+)(?:[:,](\d+))?/.exec(
      text,
    );
  if (location) return entry(location[1], dir, location[2], location[3]);
}

// A Python exception is printed after the innermost frame, while Node
// writes the summary immediately before the stack. Keep the evidence in
// the log. Only link the exception itself when the adjacent frames agree.
export function runtimeDiagnostics(logs: readonly string[], dir: string): DebugMessage[] {
  const rows: DebugMessage[] = logs.slice(-100).map((text) => ({
    text,
    at: diagnosticLocation(text, dir),
    count: 1,
    level:
      /^\s+(?:raise|throw)\s/.test(text) || /^Traceback \(/.test(text)
        ? 'log'
        : /error|failed|exception|异常|失败/i.test(text)
          ? 'error'
          : /warning|警告/i.test(text)
            ? 'warning'
            : 'log',
  }));
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (row.level !== 'error' || row.at || !/^\s*[\w.]*?(?:Error|Exception)(?:\s*\[[^\]]+\])?:/.test(row.text))
      continue;
    if (/^\s*at /.test(rows[i + 1]?.text ?? '')) {
      for (let j = i + 1; j < rows.length && j <= i + 6 && /^\s*at /.test(rows[j].text); j++) {
        if (rows[j].at) {
          row.at = rows[j].at;
          break;
        }
      }
    } else {
      for (let j = i - 1; j >= 0 && j >= i - 4; j--) {
        if (/^\s*File "/.test(rows[j].text)) {
          row.at = rows[j].at;
          break;
        }
        if (!/^\s+/.test(rows[j].text)) break;
      }
    }
  }
  return rows;
}

export function displayDiagnostic(text: string, dir: string) {
  return text
    .replaceAll(dir + '/', '')
    .replaceAll(dir + '\\', '')
    .replaceAll('file://', '');
}

export function safeDiagnostic(text: string, dir: string) {
  const display = displayDiagnostic(text, dir).trim();
  if (!display || sensitiveReviewText(display) || /\[已隐藏(?:敏感内容)?\]/.test(display)) return;
  return display.length > 640 ? display.slice(0, 639) + '…' : display;
}
