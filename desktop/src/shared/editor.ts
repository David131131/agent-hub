import type { ReactNode } from 'react';

// Only relative paths cross the editor channel. The host resolves and checks the root.
export interface EditorSource {
  dir: string;
  projectKey: string;
  candidate?: { runId: string; head: string };
}
export type LiveFileTarget = { sessionId: string; runId: string };
export interface EditorQuery {
  folder?: string;
  search?: string;
  ticket?: string;
  offset?: number;
  refresh?: boolean;
}
export interface EditorEntry {
  path: string;
  kind: 'file' | 'folder';
}
export interface EditorListing {
  entries: EditorEntry[];
  nextOffset?: number;
  truncated?: boolean;
}
export interface EditorFile {
  path: string;
  /** UTF-8 without BOM, normalized to LF. */
  text: string;
  revision: string;
  eol: 'lf' | 'crlf' | 'mixed';
  bom: boolean;
  readOnly?: 'mixed' | 'permissions';
}
export interface ContentQuery {
  text: string;
  matchCase: boolean;
  wholeWord: boolean;
  /** Renderer request identity, never a path or a worker id. */
  ticket?: string;
  refresh?: boolean;
}
export interface CodeLocation {
  path: string;
  line: number;
  column: number;
  length?: number;
}
export interface ContentMatch extends CodeLocation {
  excerpt: string;
  offset: number;
  length: number;
}
export interface ContentResults {
  matches: ContentMatch[];
  files: number;
  truncated: boolean;
}
export type SearchProgress={ticket:string; content:ContentResults};
export interface EditorWrite {
  path: string;
  /** null is exclusive creation in an existing folder. */
  revision: string | null;
  text: string;
}
export type EditorFailure =
  | 'conflict' | 'exists' | 'missing' | 'restricted' | 'binary' | 'large'
  | 'permissions' | 'mixed' | 'stale' | 'busy' | 'io';
export type EditorCommand =
  | { type: 'activity'; source: EditorSource; live: LiveFileTarget; path?: string }
  | { type: 'search'; source: EditorSource; query: ContentQuery }
  | { type: 'list'; source: EditorSource; query: EditorQuery }
  | { type: 'read'; source: EditorSource; path: string }
  | { type: 'save'; source: EditorSource; input: EditorWrite };
export type EditorResult = { ok: false; error: EditorFailure }
  | { ok: true; content: ContentResults }
  | { ok: true; activity: string[] } | { ok: true; listing: EditorListing } | { ok: true; file: EditorFile };
export interface EditorClient {
  editor?(command: EditorCommand): Promise<EditorResult>;
  editorDirty?(dirty: boolean): Promise<void>;
  onEditorProgress?(fn:(value:SearchProgress)=>void):()=>void;
  cancelEditorSearch?(ticket:string):Promise<void>;
}

export interface EditorTab {
  id: string;
  path: string;
  /** Short version label, absent for the current project. */
  candidate?: string;
  dirty: boolean;
  unsavedNew?: boolean;
  readOnly?: string;
  conflict?: string;
  saving?: boolean;
}
export interface EditorWorkspaceProps {
  /** Changes on project or source change. Reset tree/search and ignore late responses. */
  sourceKey: string;
  projectName: string;
  candidateLabel?: string;
  source: 'project' | 'candidate';
  onSource(value: 'project' | 'candidate'): void;
  list(query: EditorQuery, signal?: AbortSignal): Promise<EditorListing>;
  onOpen(path: string): void;
  /** Collect and pass a relative path; creation on disk waits until Save. */
  onNew(path: string): Promise<void>;
  tabs: EditorTab[];
  activeId?: string;
  onSelect(id: string): void;
  onCloseTab(id: string): void;
  onSave(): void;
  onReload(): void;
  onFind(): void;
  onQuote(): void;
  /** Actual draft recipient; absence disables quoting. Only enable when selection > 0. */
  recipient?: string;
  selection?: { line: number; column: number; length: number };
  language?: string;
  eol?: string;
  loading?: boolean;
  error?: string;
  notice?: string;
  onDismiss(): void;
  expanded: boolean;
  onExpand(): void;
  onHide(): void;
  /** Increment to focus file search on Cmd/Ctrl+P. */
  searchSignal: number;
  headerTools?: ReactNode;
  tools?: ReactNode;
  activity?: ReactNode;
  children: ReactNode;
}
