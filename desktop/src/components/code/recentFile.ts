import { relativeFile } from '../editor/model.js';
import { safeReviewFile } from '../workSessions/recovery.js';
import type { BufferTab } from './book.js';

const storageKey = 'agent-hub-recent-editor-files-v1';
const maxAge = 7 * 24 * 60 * 60 * 1000;
const limit = 20;
const digest = /^[a-f0-9]{64}$/;
export type RecentFile = { projectKey:string; path:string; revision:string; at:number };

// Only a relative path and its version can return here. Never serialize a tab,
// a path to the project directory, an excerpt, a candidate, or an agent id.
function valid(row:Partial<RecentFile> | null, now:number):row is RecentFile {
  return !!row && typeof row.projectKey==='string' && digest.test(row.projectKey) &&
    typeof row.path==='string' && relativeFile(row.path) && safeReviewFile(row.path) &&
    typeof row.revision==='string' && digest.test(row.revision) && typeof row.at==='number' &&
    Number.isSafeInteger(row.at) && row.at<=now && row.at>now-maxAge;
}
function write(rows:RecentFile[]) {
  if (!rows.length) localStorage.removeItem(storageKey);
  else localStorage.setItem(storageKey,JSON.stringify(rows.slice(0,limit)));
}
function read(now:number) {
  const stored = localStorage.getItem(storageKey);
  if (!stored) return [];
  let data:unknown;
  try { if (stored.length < 160_000) data=JSON.parse(stored); } catch { /* ignore corrupt state */ }
  const rows:RecentFile[]=[];
  if (Array.isArray(data)) for (const row of data) {
    if (!valid(row,now)) continue;
    const { projectKey,path,revision,at }=row;
    rows.push({projectKey,path,revision,at});
    if (rows.length>=limit) break;
  }
  if (JSON.stringify(rows)!==stored) write(rows);
  return rows;
}
export function cleanupRecent(enabled:boolean) {
  try {
    if (enabled) read(Date.now());
    else localStorage.removeItem(storageKey);
  } catch { /* Private storage may be unavailable. Do not affect editing. */ }
}
export function recentFile(enabled:boolean, projectKey:string) {
  if (enabled && digest.test(projectKey)) {
    try { return read(Date.now()).find(row=>row.projectKey===projectKey); } catch { /* unavailable */ }
  }
}
export function rememberFile(enabled:boolean, projectKey:string, tab?:BufferTab) {
  if (!enabled || !digest.test(projectKey)) return;
  try {
    const now=Date.now();
    const rows=read(now).filter(row=>row.projectKey!==projectKey);
    if (tab && !tab.origin.candidate && !tab.origin.live && tab.disk && !tab.conflict) {
      const current={projectKey,path:tab.path,revision:tab.disk.revision,at:now};
      if (valid(current,now)) rows.unshift(current);
    }
    write(rows);
  } catch { /* Failure to remember a location must not disturb a buffer. */ }
}
