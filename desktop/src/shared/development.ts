import type { CodeLocation, EditorSource } from './editor.js';

export type ProjectScope = Pick<EditorSource, 'dir' | 'projectKey'>;
type Size = { cols: number; rows: number };
export type TerminalCommand = ProjectScope & { id: string } & (
    | ({ type: 'open' } & Size)
    | ({ type: 'resize' } & Size)
    | { type: 'input'; data: string }
    | { type: 'ack'; count: number }
    | { type: 'close' }
  );
export type TerminalEvent = { type: 'data'; id: string; data: string } | { type: 'exit'; id: string; code?: number };

export interface WorkspaceChange {
  path: string;
  status: string;
  selectable: boolean;
}
export interface Repository {
  revision: string;
  branch?: string;
  head?: string;
  branches: string[];
  commits: { id: string; title: string; at: number }[];
  changes: WorkspaceChange[];
  hidden: number;
  hasMore: boolean;
  clean: boolean;
  writable: boolean;
}
export type RevisionAction =
  | { type: 'commit'; paths: string[]; message: string }
  | { type: 'switch' | 'create' | 'merge'; branch: string }
  | { type: 'revert' };
export type RepositoryCommand =
  { type: 'status' } | ({ revision: string } & ({ type: 'diff'; path: string } | RevisionAction));
export type RepositoryResponse =
  | { ok: true; status: Repository }
  | { ok: true; diff: string; truncated: boolean }
  | {
      ok: false;
      reason:
        | 'missing'
        | 'unsupported'
        | 'busy'
        | 'cancelled'
        | 'stale'
        | 'dirty'
        | 'invalid'
        | 'diverged'
        | 'identity'
        | 'failed';
    };

export type DebugAction = 'pause' | 'resume' | 'over' | 'into' | 'out';
export type DebugCommand =
  | { type: 'attach'; exceptions: boolean }
  | { type: 'breakpoints'; paths: { path: string; line: number }[]; exceptions: boolean }
  | { type: 'control'; action: DebugAction; pauseId?: number }
  | { type: 'detach' | 'read' | 'clear' | 'reload' };
export type DebugMessage = {
  level: 'error' | 'warning' | 'log';
  text: string;
  at?: CodeLocation;
  count: number;
};
export interface DebugState {
  messages: DebugMessage[];
  paused?: {
    id: number;
    reason: string;
    stack: { name: string; at?: CodeLocation }[];
    locals: { name: string; value: string }[];
  };
  breakpoints: { path: string; line: number; resolved: boolean }[];
  exceptions: boolean;
}
export interface ProjectEnvironment {
  node?: string;
  npm?: string;
  python?: string;
  lockfiles: string[];
  packages?: { found: number; missing: string[]; partial: boolean };
}
export interface DeveloperClient {
  projectEnvironment?(source: ProjectScope): Promise<ProjectEnvironment>;
  terminal?(command: TerminalCommand): Promise<boolean>;
  onTerminal?(listener: (event: TerminalEvent) => void): () => void;
  repository?(source: ProjectScope, command: RepositoryCommand): Promise<RepositoryResponse>;
  previewVisible?(token: string, visible: boolean): Promise<void>;
  onDebugChanged?(listener:(token:string)=>void):()=>void;
  debugPage?(source: ProjectScope, token: string, command: DebugCommand): Promise<DebugState | null>;
}
