import { TraceMap, generatedPositionFor, LEAST_UPPER_BOUND, originalPositionFor } from '@jridgewell/trace-mapping';
import type { CodeLocation } from '../../src/shared/editor.js';
import { legalPart } from '../editor/paths.js';

export interface Script {
  url: string;
  path: string;
  map?: TraceMap;
}

// Only a same-origin URL from the inspected page can identify an editor file.
// A standalone page serves its own folder as the origin's root.
export function pageScript(origin: URL, folder: string, url: string, mapURL?: string): Script | undefined {
  try {
    if (!url || url.length > 2560) return;
    const parsed = new URL(url);
    if (parsed.protocol !== origin.protocol || parsed.host !== origin.host || parsed.username || parsed.password)
      return;
    const name = decodeURIComponent(parsed.pathname.slice(1));
    const path = folder + name;
    if (path.length > 1024 || path.startsWith('@') || !path.split('/').every(legalPart)) return;
    const script: Script = { url, path };
    // Accept bounded inline, single-source transforms (Vite). Never fetch a
    // sourceMappingURL or follow an absolute path supplied by the project.
    if (mapURL && mapURL.length <= 384 * 1024 && /^data:application\/json(?:;charset=[\w-]+)?;base64,/i.test(mapURL)) {
      try {
        const raw = JSON.parse(Buffer.from(mapURL.slice(mapURL.indexOf(',') + 1), 'base64').toString());
        if (
          raw?.version === 3 &&
          Array.isArray(raw.sources) &&
          raw.sources.length === 1 &&
          typeof raw.sources[0] === 'string' &&
          raw.sources[0].length <= 2048 &&
          raw.sources[0].split('/').pop() === path.split('/').pop() &&
          typeof raw.mappings === 'string' &&
          raw.mappings.length < 120000 &&
          /^[\w+/,;]+$/.test(raw.mappings)
        ) {
          script.map = new TraceMap({ version: 3, names: [], sources: [path], mappings: raw.mappings });
        }
      } catch {
        /* Malformed maps cannot override a script's identity. */
      }
    }
    return script;
  } catch {
    return;
  }
}

export function position(script: Script, lineNumber: number, columnNumber = 0): CodeLocation | undefined {
  if (!Number.isSafeInteger(lineNumber) || lineNumber < 0 || lineNumber > 1e7) return;
  const line = lineNumber + 1,
    column = Math.max(0, Math.min(columnNumber || 0, 1e6));
  if (script.map) {
    try {
      const original = originalPositionFor(script.map, { line, column });
      if (original.line && original.line > 0 && original.line <= 1e7 && original.column >= 0)
        return { path: script.path, line: original.line, column: original.column + 1 };
    } catch {
      return;
    }
  }
  return { path: script.path, line, column: column + 1 };
}

export function breakpointPosition(script: Script, line: number) {
  if (script.map) {
    try {
      const target = generatedPositionFor(script.map, {
        source: script.path,
        line,
        column: 0,
        bias: LEAST_UPPER_BOUND,
      });
      if (target.line && target.line > 0 && target.line <= 1e7 && target.column >= 0)
        return { lineNumber: target.line - 1, columnNumber: target.column };
    } catch {
      /* stay pending */
    }
    return;
  }
  return { lineNumber: line - 1, columnNumber: 0 };
}
