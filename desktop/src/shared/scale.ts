// Local UI and file-index preferences. Never sent to providers.
export type PerformanceMode = 'auto' | 'economy' | 'performance';
export interface WorkspacePreferences {
  mode: PerformanceMode;
  recovery: boolean;
}
export const workspaceDefaults: WorkspacePreferences = { mode: 'auto', recovery: true };
export interface WorkspaceStorage {
  projects: number;
  bytes: number;
  volatileBytes: number;
  drafts: number;
  recoveryBytes: number;
}
export type PerformanceCommand =
  { type: 'settings' } | { type: 'update'; value: WorkspacePreferences } | { type: 'storage' } | { type: 'clearIndex' };
export interface PerformanceClient {
  performanceSettings?(input: PerformanceCommand): Promise<WorkspacePreferences & { storage?: WorkspaceStorage }>;
}
