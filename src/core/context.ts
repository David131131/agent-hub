import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { hubHome } from './config.js';

function notePath(dir: string) {
  return join(hubHome(), 'notes', createHash('sha256').update(resolve(dir)).digest('hex') + '.txt');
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

export function readProjectContext(dir: string, maxChars = 12000): string {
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
  let remaining = maxChars;
  return sources
    .map(([name, text], i) => {
      const limit = Math.max(0, Math.floor(remaining / (sources.length - i)));
      const part = `（来自${name}）\n${text}\n\n`.slice(0, limit);
      remaining -= part.length;
      return part;
    })
    .join('')
    .trim();
}
