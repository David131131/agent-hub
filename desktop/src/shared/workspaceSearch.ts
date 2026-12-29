export type SearchKind = 'project'|'lead'|'work'|'consult';
export type SearchStatus = 'waiting'|'queued'|'review'|'interrupted'|'running'|'failed'|'idle';
export type Attention = {
  type: 'review' | 'plan' | 'request' | 'interrupted' | 'waiting' | 'failed-check';
  /** Navigation only. Re-read the actual workspace before showing anything. */
  roundId?: string;
  head?: string;
  requestId?: string;
};
export interface WorkspaceHit {
  attention?: Attention;
  dir: string;
  projectKey: string;
  projectName: string;
  kind: SearchKind;
  id: string;
  title: string;
  member?: string;
  status: SearchStatus;
  updatedAt: number; // milliseconds, 0 if unavailable
  snippet?: string;
  matchId?: string;
}
export interface WorkspaceQuery {
  attention?: true;
  query: string;
  projectKey?: string;
  kind?: SearchKind;
  member?: string;
  status?: SearchStatus;
  since?: number;
  offset?: number;
}
export interface WorkspaceResults {
  rows: WorkspaceHit[];
  total: number;
  incomplete: boolean;
  members: string[];
}
export interface GlobalSearch {
  search(input: WorkspaceQuery): Promise<WorkspaceResults>; // 50 rows per page
  open(hit: WorkspaceHit): Promise<void>;
  action(command: 'newProject'|'newSession'|'team'|'usage'|'settings'): void;
}
