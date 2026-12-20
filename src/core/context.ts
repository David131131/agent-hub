import { excerpt } from './promptContext.js';
import { projectMemory } from './memoryStore.js';
import { projectKey } from './projectIdentity.js';
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hubHome } from './config.js';

export function notePath(dir: string) {
  return join(hubHome(), 'notes', projectKey(dir) + '.txt');
}

export function saveNote(dir: string, note: string) {
  mkdirSync(join(hubHome(), 'notes'), { recursive: true });
  writeFileSync(notePath(dir), note.trim(), { mode: 0o600 });
}

export function readNote(dir: string): string {
  try {
    return readFileSync(notePath(dir), 'utf8');
  } catch {
    return '';
  }
}

export function readProjectContext(dir: string, maxChars = 12000, query = ''): string {
  return projectContextReader(dir, maxChars)(query).text;
}

// Read notes and project files once per run, then match each worker's assignment independently.
export function projectContextReader(dir: string, maxChars = 12000) {
  const sources: [string, string][] = [];
  const note = readNote(dir);
  if (note) sources.push(['Agent Hub 项目备注', note]);
  for (const name of ['AGENTS.md', 'CLAUDE.md', 'PROJECT.md', 'README.md']) {
    try {
      const path = join(dir, name);
      if (!lstatSync(path).isFile()) continue;
      const text = readFileSync(path, 'utf8').trim();
      if (text && !sources.some(([, body]) => body === text)) sources.push([name, text]);
    } catch {
      /* optional file */
    }
  }
  const match = projectMemory(dir, Math.min(1500, Math.floor(maxChars / 3)));
  return (query: string) => {
    const memory = match(query);
    let remaining = maxChars - memory.length;
    // Compare only intact, unscoped prose actually sent in this request. A
    // heading, list or code fence can change what the same words mean.
    const seen = new Set<string>();
    const notes = sources
      .map(([name, text], i) => {
        const limit = Math.max(0, Math.floor(remaining / (sources.length - i)));
        const label = `（来自${name}）\n`;
        const prose = new Set<string>();
        let scoped = false;
        const unique = text.split(/(\r?\n(?:[ \t]*\r?\n)+)/).filter((block, index) => {
          if (index % 2 || scoped) return true;
          scoped = /^(?:\s|[#>*+-]|\d+\.|~~~|```)|[：:]$/m.test(block);
          if (scoped || block.length < 40) return true;
          prose.add(block);
          return !seen.has(block);
        }).join('').trim();
        if (!unique || limit <= label.length + 2) return '';
        const body = excerpt(unique, limit - label.length - 2);
        for (const block of prose) if (body.includes(block)) seen.add(block);
        const part = label + body + '\n\n';
        remaining -= part.length;
        return part;
      })
      .join('')
      .trim();
    return { text: memory + notes, memory };
  };
}
