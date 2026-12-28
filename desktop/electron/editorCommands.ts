import { searchContent } from './editor/search.js';
import { realpath } from 'node:fs/promises';
import { assertProject } from '../../src/core/projectIdentity.js';
import { checkCandidate, reviewRecord } from '../../src/core/review.js';
import type { EditorCommand, EditorResult } from '../src/shared/editor.js';
import type { ProjectSessions } from './sessions.js';
import type { WorkCenter } from './workSessions/center.js';
import { editorFailure, listEditorFiles, readEditorFile, saveEditorFile } from './editor/index.js';

import type { EditorIndex } from './editor/background.js';
import type { SearchProgress } from '../src/shared/editor.js';

type Permissions = Pick<ProjectSessions, 'previewRoot' | 'withIdleProject'>;
type Activity = Pick<WorkCenter, 'editorActivity'>;
const stale = { ok: false, error: 'stale' } as const;

// Resolve roots from already-opened project bindings, never from a tab's file name.
// Only a saved, pending review may supply a candidate. Editing uses the exact
// same project lock as accepting/reverting a delivery.
export async function editorCommand(
  sessions: Permissions, work: Activity, command: EditorCommand, closing: () => boolean,
  index?:EditorIndex, progress?:(value:SearchProgress)=>void,
): Promise<EditorResult> {
  const { dir, projectKey, candidate } = command.source;
  function project() {
    if (closing()) throw Error('closed');
    const root = sessions.previewRoot(dir);
    assertProject(root, projectKey);
    return root;
  }
  let root: string;
  try { root = project(); } catch { return stale; }
  if (command.type === 'save') {
    if (candidate) return {ok:false,error:'restricted'};
    try {
      return await sessions.withIdleProject<EditorResult>(dir, async () => {
        async function revalidate() {
          if (project() !== root) throw Error('changed');
        }
        try { await revalidate(); } catch { return stale; }
        try {
          const file = await saveEditorFile(root, command.input, revalidate);
          index?.invalidate(root,command.input.path);
          return {ok:true, file};
        } catch (e) {
          return {ok:false,error:editorFailure(e)};
        }
      });
    } catch { return {ok:false,error:'busy'}; }
  }
  if (command.type === 'activity') {
    if (candidate) return stale;
    const current = () => work.editorActivity(dir, command.live);
    const checkout = current();
    if (!checkout) return command.path ? stale : {ok:true, activity:[]};
    try { assertProject(checkout.root, checkout.key); } catch { return stale; }
    if (!command.path) return {ok:true, activity:[...checkout.files]};
    if (!checkout.files.includes(command.path)) return stale;
    let file;
    try { file = await readEditorFile(checkout.root, command.path); }
    catch (e) { return {ok:false, error:editorFailure(e)}; }
    try {
      assertProject(checkout.root, checkout.key);
      return current() === checkout && project() === root ? {ok:true,file} : stale;
    } catch { return stale; }
  }
  async function resolve() {
    if (root !== project()) throw Error('changed');
    if (!candidate) return root;
    const record = reviewRecord(candidate.runId);
    if (record.run.reviewRoot !== root || record.identity !== projectKey ||
        record.d.outcome !== 'pending' || record.range.head !== candidate.head) throw Error('stale');
    await checkCandidate(record);
    return realpath(record.target);
  }
  const pending = index && (command.type === 'search' || command.type === 'list')
    ? index.prepare(command) : undefined;
  const cancelled = () => pending && !pending.current();
  try {
    let base;
    try { base = await resolve(); } catch { return stale; }
    if (cancelled()) return stale;
    let value: EditorResult;
    try {
      if (index && (command.type === 'search' || command.type === 'list')) {
        const ticket = command.type === 'search' ? command.query.ticket : undefined;
        value = await index.lookup(base, command, content => {
          if (!ticket || candidate || !progress || cancelled()) return;
          try { if (project() === base) progress({ticket,content}); } catch { /* closed or replaced */ }
        });
      } else value = command.type === 'search'
        ? {ok:true,content:await searchContent(base,command.query)}
        : command.type === 'list'
        ? {ok:true,listing:await listEditorFiles(base,command.query)}
        : {ok:true,file:await readEditorFile(base,command.path)};
    } catch(e) { return {ok:false,error:editorFailure(e)}; }
    if (cancelled()) return stale;
    try { return await resolve() === base && !cancelled() ? value : stale; } catch { return stale; }
  } finally {
    pending?.finish();
  }
}
