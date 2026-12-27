import type { EditorEntry, EditorListing, EditorTab } from '../../shared/editor.js';

export const leaf = (path:string) => path.slice(path.lastIndexOf('/') + 1);
export const parent = (path:string) => path.slice(0, Math.max(0, path.lastIndexOf('/')));

// Validate shape only. The host decides which folders exist and can be written.
export function relativeFile(path:string) {
  return path.length<=1024 && path.trim() === path && !/^[a-z]:/i.test(path) && !/[\\\x00-\x1f\x7f]/.test(path) &&
    path.split('/').every(part => part && part.trim()===part && part !== '.' && part !== '..');
}

export function mergePage(previous: EditorListing, page: EditorListing, offset:number):EditorListing {
  const entries = new Map<string, EditorEntry>();
  for (const row of previous.entries) entries.set(row.path, row);
  for (const row of page.entries) entries.set(row.path, row);
  const stalled = page.nextOffset != null && !(page.nextOffset > offset);
  return { entries: [...entries.values()], nextOffset: stalled ? undefined : page.nextOffset,
    truncated: stalled || page.truncated || previous.truncated };
}

// Give same-name tabs the shortest unique folder suffix, retaining a version
// label when the very same path is also open from a read-only candidate.
export function tabContext(tab:EditorTab, tabs:EditorTab[]) {
  const duplicate = tabs.filter(t => t.path !== tab.path && leaf(t.path) === leaf(tab.path));
  if (!duplicate.length) return tab.candidate;
  const dirs = parent(tab.path).split('/');
  let detail = dirs.at(-1) || '/';
  for (let i=dirs.length-2; i>=0; i--) {
    if (!duplicate.some(t => ('/'+parent(t.path)).endsWith('/'+detail))) break;
    detail = dirs[i]+'/'+detail;
  }
  return [detail, tab.candidate].filter(Boolean).join(' · ');
}

export function nextTab(key:string, index:number, length:number) {
  if (!length) return;
  if (key==='Home') return 0;
  if (key==='End') return length - 1;
  if (key==='ArrowLeft') return (index + length - 1) % length;
  if (key==='ArrowRight') return (index + 1) % length;
}
