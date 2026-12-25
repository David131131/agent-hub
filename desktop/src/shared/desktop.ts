import type { WorkspaceState } from './types.js';

export const desktopCommands = [
  'status',
  'languageEn',
  'languageZh',
  'enableClaude',
  'disableClaude',
  'launchOn',
  'launchOff',
  'acknowledge',
] as const;
export type DesktopCommand = (typeof desktopCommands)[number];

export type DesktopIssue = 'unexpected' | 'renderer' | 'memory' | 'utility' | 'main';
export type DiagnosticPhase = WorkspaceState['activity'] | 'mixed';
export interface Diagnostic {
  at: number;
  issue: DesktopIssue;
  active: number;
  code?: number;
  phase?: DiagnosticPhase;
  uptimeMinutes?: number;
}
export interface QuietTask {
  path: string;
  conversationId: string;
  taskId?: string;
  runId?: string;
  since: number;
}
export interface DesktopStatus {
  language?: import('../i18n/index.js').Language;
  launchSupported: boolean;
  launch: boolean;
  claude: boolean;
  problem?: Diagnostic;
  diagnostics: Diagnostic[];
  quiet: QuietTask[];
}

export const pageSize = 120;
export function transcriptPage(total: number, page?: number, match = -1) {
  const latest = Math.max(0, total - pageSize);
  const start =
    match >= 0 ? Math.min(latest, Math.max(0, match - Math.floor(pageSize / 2))) : Math.min(latest, page ?? latest);
  const end = Math.min(total, start + pageSize);
  return { start, end, remaining: total - end };
}

// Only emitted after a full snapshot for this window. Preserve the renderer's
// immutable transcript when just the current job changes.
export type ProgressUpdate = Omit<WorkspaceState, 'messages'>;
export function applyProgress(all: Record<string, WorkspaceState>, update: ProgressUpdate) {
  const prior = all[update.path];
  if (!prior || prior.conversationId !== update.conversationId || prior.revision >= update.revision) return all;
  return { ...all, [update.path]: { ...update, messages: prior.messages } };
}
