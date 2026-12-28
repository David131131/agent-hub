// Local UI and file-index preferences. Never sent to providers.
export type PerformanceMode = 'auto' | 'economy' | 'performance';
export interface WorkspacePreferences {
  mode: PerformanceMode;
  recovery: boolean;
}
export const workspaceDefaults: WorkspacePreferences = { mode: 'auto', recovery: false };
export interface WorkspaceStorage {
  projects: number;
  bytes: number;
  volatileBytes: number;
  drafts: number;
  recoveryBytes: number;
}
export type PerformanceCommand =
  { type: 'settings' } | { type: 'update'; value: WorkspacePreferences } | { type: 'storage' } | { type: 'clearIndex' };
export interface RecoverySource {
  dir: string;
  projectKey: string;
}
export interface RecoverySummary {
  id: string;
  path: string;
  at: number;
}
export interface RecoveryDraft extends RecoverySummary {
  text: string;
  revision: string | null;
}
export type RecoveryCommand =
  | { type: 'list'; source: RecoverySource }
  | { type: 'read' | 'forget'; source: RecoverySource; id: string }
  | { type: 'put'; source: RecoverySource; id: string; path: string; revision: string | null; text: string };
export type RecoveryResult =
  | { ok: true; items?: RecoverySummary[]; draft?: RecoveryDraft }
  | { ok: false; reason: 'restricted' | 'limit' | 'disabled' | 'stale' | 'io' };
export interface PerformanceClient {
  editorRecovery?(input: RecoveryCommand): Promise<RecoveryResult>;
  performanceSettings?(input: PerformanceCommand): Promise<WorkspacePreferences & { storage?: WorkspaceStorage }>;
}
