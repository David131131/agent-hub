export type SearchKind = 'project'|'lead'|'work'|'consult';
export type SearchStatus = 'waiting'|'review'|'interrupted'|'running'|'failed'|'idle';
export interface WorkspaceHit {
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
  query: string;
  projectKey?: string;
  attention?: boolean;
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
