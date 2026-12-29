import type { CommunityClient } from './community.js';
import type { GettingStartedClient } from './gettingStarted.js';
import type { PerformanceClient } from './scale.js';
import type { ApiForm, ConnectionSettings, LocalAction, LocalReply } from './connections.js';
import type { MemoryBook, MemoryChange } from '../../../src/core/memory.js';
import type { Retention, CleanupResult, ProjectStorage } from './storage.js';
import type { UsageReport, UsageSettings, UsagePeriod } from '../../../src/core/usage.js';
import type {
  ActionFeedback,
  AgentId,
  AgentModelCatalog,
  AgentQuota,
  ProviderId,
  AgentSnapshot,
  ConfigSnapshot,
  ConversationSummary,
  CreateProjectInput,
  InitialTeam,
  DeleteProjectResult,
  DesktopMeta,
  HistoricalRun,
  HistoricalRunDetail,
  OpenProjectResult,
  MediaRequest,
  WorkspaceAction,
  WorkspaceUpdate,
  WorkspaceState,
  ProjectEntry,
  UpdateProjectInput,
} from './types.js';

import type {DevPreviewClient,PageRequest,PreviewBounds,PreviewIndex,PreviewSource} from './previews.js';
import type { UpdateAction, UpdateState } from './updates.js';
import type { DesktopCommand, DesktopStatus, ProgressUpdate } from './desktop.js';
import type { ArtifactClient } from './artifacts.js';
export interface SnapshotSummary { runId:string; created:number; size:number; count:number; pinned?:boolean }
import type { DeveloperClient } from './development.js';
import type { EditorClient } from './editor.js';

import type { ReferenceClient } from './references.js';

export interface HubClient extends CommunityClient, GettingStartedClient, PerformanceClient, ReferenceClient, EditorClient, DeveloperClient, Partial<import('./goals.js').GoalInboxClient>, DevPreviewClient, ArtifactClient, Partial<import('./workSessions.js').WorkClient>, Partial<import('./consultations.js').ConsultationClient> {
  coordinate?:import('./coordination.js').CoordinationClient['coordinate'];
  leadDraft?(dir:string, cid:string, value?:string):Promise<string>;
  artifactSnapshots?(dir:string):Promise<SnapshotSummary[]>;
  manageSnapshot?(dir:string,runId:string,action:'pin'|'unpin'|'clear'):Promise<void>;
  desktop?(command: DesktopCommand): Promise<DesktopStatus>;
  onDesktopStatus?(fn: (status: DesktopStatus) => void): () => void;
  onProgress?(fn: (update: ProgressUpdate) => void): () => void;
  appUpdate?(action:UpdateAction):Promise<UpdateState>;
  onUpdateState?(fn:(state:UpdateState)=>void):()=>void;
  projectPreviews?(source:PreviewSource):Promise<PreviewIndex>;
  projectMedia?(source:PreviewSource,name:string):Promise<Uint8Array>;
  openPage?(request:PageRequest):Promise<void>;
  resizePage?(token:string,bounds:PreviewBounds):Promise<void>;
  closePage?(token:string):Promise<void>;
  savePage?(token:string):Promise<boolean>;
  changeList?(id: string, task?: string): Promise<import('../../electron/diff.js').ChangeList>;
  filePatch?(id: string, name: string, task?: string): Promise<import('../../electron/diff.js').FilePatch>;
  reviewRecovery?(id: string): Promise<import('../../../src/core/review.js').ReviewRecovery | undefined>;
  decideReview?(
    id: string,
    head: string,
    action: import('../../../src/core/review.js').ReviewAction,
  ): Promise<import('./types.js').Delivery | null>;
  previewFile(runId: string, file: string): Promise<import('./previews.js').ProjectPreview>;
  editResult?(runId:string,file:string):Promise<void>;
  resultFolder?(runId:string):Promise<void>;
  testAgent?(agent:AgentId, dir?:string):Promise<AgentSnapshot>;
  takeNotification?():Promise<import('./notifications.js').NotificationTarget | {action:'new-task'|'expired'} | undefined>;
  onNotification?(fn:()=>void):()=>void;
  revealFile(runId: string, file: string): Promise<void>;
  getConnections(): Promise<ConnectionSettings>;
  saveApi(form: ApiForm | null): Promise<ConnectionSettings>;
  localAction(action: LocalAction): Promise<LocalReply>;
  getMemory(dir: string): Promise<MemoryBook>;
  changeMemory(dir: string, change: MemoryChange): Promise<MemoryBook>;
  getStorage(dir: string, days: Retention): Promise<ProjectStorage>;
  cleanStorage(dir: string, days: Retention, ids: string[]): Promise<CleanupResult>;
  onUsageChanged?(listener: (dir: string) => void): () => void;
  leadSkills?(value?: import('../../../src/core/leadSkills/index.js').SkillPreferences): Promise<import('../../../src/core/leadSkills/index.js').SkillPreferences>;
  getUsage(dir: string, period?: UsagePeriod): Promise<UsageReport>;
  saveUsage(dir: string, settings: UsageSettings): Promise<void>;
  setHubEngine?(dir: string, agent: AgentId, enabled: boolean): Promise<ConfigSnapshot>;
  saveTeam(dir: string, settings: import('./types.js').TeamSettings | null, inherited?: {key:string; from:AgentId}): Promise<ConfigSnapshot>;
  windowsGit?(action: 'status' | 'install'): Promise<{ available: boolean; message?: string }>;
  getMeta(): Promise<DesktopMeta>;
  retryNode?(): Promise<DesktopMeta>;
  listProjects(): Promise<ProjectEntry[]>;
  openingDraft?(dir:string, key:string): Promise<import('./types.js').OpeningDraft | undefined>;
  projectIndex?(): Promise<ProjectEntry[]>;
  onProjectReply?(listener: (dir: string) => void): () => void;
  confirmProjectFolder?(dir:string, projectKey:string): Promise<boolean>;
  projectStatus?(dir:string, projectKey:string): Promise<import('./types.js').ProjectChanges>;
  workspaceSearch?(query: import('./workspaceSearch.js').WorkspaceQuery): Promise<import('./workspaceSearch.js').WorkspaceResults>;
  projectOverview?(): Promise<{ projects: ProjectEntry[]; runs: HistoricalRun[] }>;
  /** The renderer supplies counts from its current projectOverview when restoring the last project. */
  openProject(dir: string, reuseOverview?: boolean, expectedKey?:string, teamFirst?:boolean): Promise<OpenProjectResult>;
  reopenProject?(dir:string,reuse:boolean,key:string|undefined,known:import('./transcript.js').KnownWorkspace):Promise<import('./transcript.js').ReopenedProject>;
  completeAccounts?(dir:string, key:string): Promise<AgentSnapshot[]>;
  pickFolder(): Promise<string | null>;
  gitAvailable?(): Promise<boolean>;
  createProject(input: string | CreateProjectInput, team?: InitialTeam): Promise<ProjectEntry & { setupError?: string }>;
  updateProject(input: UpdateProjectInput): Promise<ProjectEntry>;
  deleteProject(dir: string, moveToTrash?: boolean): Promise<DeleteProjectResult>;
  detectAgents(ping?: boolean, dir?: string): Promise<AgentSnapshot[]>;
  connectionAction?(agent: ProviderId, action: import('./types.js').ConnectionAction, key?: string):
    Promise<ActionFeedback & { status?: AgentSnapshot }>;
  connectionProgress?(agent: ProviderId): Promise<import('./types.js').ConnectionProgress | null>;
  onConnectionChange?(fn: (provider: ProviderId, disabled: boolean) => void): () => void;
  getRouting(dir: string): Promise<import('./routing.js').RoutingSignals>;
  /** force=true skips the short server-side cache (manual refresh). */
  getQuotas(force?: boolean, dir?: string, providers?: ProviderId[]): Promise<AgentQuota[]>;
  listModels(dir?: string): Promise<AgentModelCatalog[]>;
  launchInstall(agent: AgentId, dir?: string): Promise<ActionFeedback>;
  launchLogin(agent: AgentId, dir?: string): Promise<ActionFeedback>;
  listConversations(dir: string, query: string): Promise<ConversationSummary[]>;
  setPermissionMode(dir: string, mode: WorkspaceState['permissionMode']): Promise<void>;
  helpRecipient?(dir: string, cid: string, id: string): Promise<import('./types.js').HelpRecipient>;
  respond(dir:string,conversationId:string,input:import('./types.js').HelpResponse, confirmation?:string):Promise<void>;
  direct(dir: string, message: string, conversationId: string): Promise<void>;
  chat(dir: string, message: string, reviseId?: string, conversationId?: string, media?: MediaRequest): Promise<void>;
  recoverImagePlan?(dir:string, conversationId:string, messageId:string,
    file:import('../../../src/core/mediaTypes.js').Upload):Promise<void>;
  readAsset?(dir: string, conversationId: string, id: string): Promise<Uint8Array>;
  saveAsset?(dir: string, conversationId: string, id: string): Promise<void>;
  controlTask?(dir: string, conversationId: string, command: import('./types.js').TaskCommand): Promise<void>;
  executePlan(dir: string, messageId: string, resumeRunId?: string, retryRunId?: string): Promise<void>;
  workspaceAction(dir: string, action: WorkspaceAction): Promise<void>;
  getOpenWorkspaces(dir?:string): Promise<WorkspaceState[]>;
  onTranscript?(cb:(update:import('./transcript.js').TranscriptChange)=>void):()=>void;
  onWorkspace(cb: (update: WorkspaceUpdate) => void): () => void;
  listRuns(filterCwd?: string): Promise<HistoricalRun[]>;
  readRunLog?(runId: string, name: string): Promise<string>;
  getRunDetail(runId: string): Promise<HistoricalRunDetail | null>;
  reviewConfig?(dir:string, fingerprint:string):Promise<ConfigSnapshot>;
  getConfig(projectDir?: string): Promise<ConfigSnapshot>;
  saveConfig(scope: 'global' | 'project', data: Record<string, unknown>, projectDir?: string): Promise<ConfigSnapshot>;
  openPath(target: string): Promise<void>;
}

declare global {
  interface Window {
    agentHub?: HubClient;
  }
}
