import type {
  ActionFeedback,
  AgentId,
  AgentModelCatalog,
  AgentQuota,
  AgentSnapshot,
  ConfigSnapshot,
  CreateProjectInput,
  DeleteProjectResult,
  DesktopMeta,
  ExecuteResponse,
  HistoricalRun,
  HistoricalRunDetail,
  HubEvent,
  LeadTurnResponse,
  MeetingEvent,
  OpenProjectResult,
  PersistedWorkspace,
  Plan,
  ProjectEntry,
  UpdateProjectInput,
} from './types.js';

export interface HubClient {
  getMeta(): Promise<DesktopMeta>;
  listProjects(): Promise<ProjectEntry[]>;
  openProject(dir: string): Promise<OpenProjectResult>;
  pickFolder(): Promise<string | null>;
  createProject(input: string | CreateProjectInput): Promise<ProjectEntry>;
  updateProject(input: UpdateProjectInput): Promise<ProjectEntry>;
  deleteProject(dir: string, moveToTrash?: boolean): Promise<DeleteProjectResult>;
  detectAgents(ping?: boolean): Promise<AgentSnapshot[]>;
  /** force=true skips the short server-side cache (manual refresh). */
  getQuotas(force?: boolean): Promise<AgentQuota[]>;
  listModels(): Promise<AgentModelCatalog[]>;
  launchInstall(agent: AgentId): Promise<ActionFeedback>;
  launchLogin(agent: AgentId): Promise<ActionFeedback>;
  chat(message: string, opts?: { meeting?: boolean }): Promise<LeadTurnResponse>;
  resetSession(): Promise<void>;
  executePlan(plan: Plan, opts?: { review?: boolean; resumeRunId?: string }): Promise<ExecuteResponse>;
  abortExecution(): Promise<void>;
  listRuns(filterCwd?: string): Promise<HistoricalRun[]>;
  getRunDetail(runId: string): Promise<HistoricalRunDetail | null>;
  getConfig(projectDir?: string): Promise<ConfigSnapshot>;
  saveConfig(scope: 'global' | 'project', data: Record<string, unknown>, projectDir?: string): Promise<ConfigSnapshot>;
  loadWorkspace(projectDir: string): Promise<PersistedWorkspace | null>;
  saveWorkspace(projectDir: string, data: PersistedWorkspace): Promise<void>;
  openPath(target: string): Promise<void>;
  onHubEvent(cb: (event: HubEvent) => void): () => void;
  onMeetingEvent(cb: (event: MeetingEvent) => void): () => void;
}

declare global {
  interface Window {
    agentHub?: HubClient;
  }
}
