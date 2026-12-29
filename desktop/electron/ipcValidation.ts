import { performanceCommand,recoveryCommand } from './editor/continuity.js';
import { preferencesSchema } from '../../src/core/leadSkills/index.js';
import { changeSchema as caseChangeSchema } from './desktopChecks/cases.js';
import { desktopPlan } from './desktopChecks/schema.js';
import { apiChange, localProvider, localSelection } from '../../src/core/connections.js';
import { communityLinks } from '../src/shared/community.js';
import { desktopCommands } from '../src/shared/desktop.js';
import { taskCommandSchema } from '../../src/core/taskControl.js';
import {responseSchema} from '../../src/core/assistance.js';
import { PERMISSION_MODES } from '../../src/core/permissions.js';
import { agentIdSchema } from '../../src/core/agentSchema.js';
import { inboxAction } from './goals/schema.js';
import { coordinationAction } from './coordinationSchema.js';
import { workCommand } from './workSessions/store.js';
import { consultationCommand } from './consultationStore.js';
import { AGENT_IDS, isProvider } from '../../src/core/registry.js';
import { CONNECTION_ACTIONS } from '../src/shared/types.js';
import { z } from 'zod';
import { settingsSchema } from '../../src/core/usageStore.js';
import { referenceCommand } from './referenceCommands.js';
import { MODES } from '../../src/core/mediaTypes.js';
import { changeSchema } from '../../src/core/memory.js';
const retention = z.union([z.literal(7), z.literal(30), z.literal(90)]);
const path = z
  .string()
  .min(1)
  .max(8192)
  .refine((p) => !p.includes('\0'));
const id = z.string().min(1).max(256);
const agent = agentIdSchema;
const context = z.string().optional();
const messageId = id;
const runId = z.string().regex(/^\d{8}-\d{6}-[a-f0-9]{4}$/);
const editorPath = path.refine(name => !/[\\\x00-\x1f\x7f]/.test(name) &&
  !/^[a-z]:/i.test(name) && name.split('/').every(p => p && p !== '.' && p !== '..'));
const projectSource = z.object({ dir: path, projectKey: z.string().regex(/^[a-f0-9]{64}$/) }).strict();
const revision = z.string().regex(/^[a-f0-9]{64}$/);
const branch = z.string().min(1).max(160).regex(/^[^\0-\x20]+$/);
const repositoryCommand = z.discriminatedUnion('type',[
  z.object({type:z.literal('status')}).strict(),
  z.object({type:z.literal('diff'),revision,path:editorPath}).strict(),
  z.object({type:z.literal('commit'),revision,paths:z.array(editorPath).min(1).max(100),
    message:z.string().min(1).max(240).regex(/^[^\0-\x1f\x7f\u202a-\u202e\u2066-\u2069]+$/)}).strict(),
  z.object({type:z.literal('create'),revision,branch}).strict(),
  z.object({type:z.literal('switch'),revision,branch}).strict(),
  z.object({type:z.literal('merge'),revision,branch}).strict(),
  z.object({type:z.literal('revert'),revision}).strict(),
]);
const terminalSession = projectSource.extend({id:z.string().uuid()});
const size = {cols:z.number().int().min(2).max(500), rows:z.number().int().min(1).max(180)};
const terminalCommand = z.discriminatedUnion('type', [
  terminalSession.extend({type:z.literal('open'),...size}),
  terminalSession.extend({type:z.literal('resize'),...size}),
  terminalSession.extend({type:z.literal('input'),data:z.string().min(1).max(32768)}),
  terminalSession.extend({type:z.literal('ack'),count:z.number().int().positive().max(1024*1024)}),
  terminalSession.extend({type:z.literal('close')}),
]);
const editorSource = projectSource.extend({
  candidate: z.object({ runId, head: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/) }).strict().optional(),
});
const editorCommand = z.discriminatedUnion('type', [
  z.object({ type: z.literal('search'), source: editorSource,
    query: z.object({
      text: z.string().min(1).max(160).regex(/^[^\0\r\n]+$/), matchCase:z.boolean(), wholeWord:z.boolean(),
      ticket:z.string().uuid().optional(),refresh:z.boolean().optional(),
    }).strict(),
  }).strict(),
  z.object({ type: z.literal('list'), source: editorSource,
    query: z.object({
      folder: z.union([editorPath, z.literal('')]).optional(),
      ticket:z.string().uuid().optional(), refresh:z.boolean().optional(), search: z.string().max(1024).optional(), offset: z.number().int().min(0).max(1_000_000).optional(),
    }).strict(),
  }).strict(),
  z.object({ type: z.literal('read'), source: editorSource, path: editorPath }).strict(),
  z.object({ type: z.literal('activity'), source: projectSource,
    live: z.object({ sessionId: z.string().uuid(), runId }).strict(), path: editorPath.optional(),
  }).strict(),
  z.object({ type: z.literal('save'), source: projectSource,
    input: z.object({ path: editorPath, revision: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
      text: z.string().max(1024 * 1024),
    }).strict(),
  }).strict(),
]);
const source = z.object({ dir: path, runId: runId.optional() }).strict();
const query = source.extend({ conversationId: id.optional() });
const artifact = query
  .extend({
    name: path.refine(
      (name) =>
        !name.startsWith('/') &&
        !/[\\:\x00-\x1f]/.test(name) &&
        name.split('/').every((part) => !!part && part !== '.' && part !== '..'),
    ),
    source: z.enum(['before', 'candidate', 'current', 'snapshot', 'generated']),
    assetId: id.optional(),
    revision: z.string().min(1).max(1024).optional(),
  })
  .strict()
  .refine((a) =>
    a.source === 'generated'
      ? !!a.conversationId && !!a.assetId && !a.runId
      : !a.assetId && !!a.revision && (a.source === 'current' || !!a.runId),
  );
const runtimeRequest = source
  .extend({
    kind: z.enum(['vite', 'next', 'flask', 'fastapi', 'django', 'streamlit', 'gradio', 'python', 'electron', 'node']),
    fingerprint: z.string().min(1).max(1024),
    desktop: z.boolean().optional(),
  })
  .strict().refine(r => r.desktop === undefined || r.kind === 'electron');
const token = z.string().uuid();
const debugCommand = z.discriminatedUnion('type',[
  z.object({type:z.literal('attach'),exceptions:z.boolean()}).strict(),
  z.object({type:z.literal('breakpoints'),exceptions:z.boolean(),
    paths:z.array(z.object({path:editorPath,line:z.number().int().positive().max(1_000_000)}).strict()).max(24)}).strict(),
  z.object({type:z.literal('control'),action:z.enum(['pause','resume','over','into','out']),
    pauseId:z.number().int().positive().safe().optional()}).strict(),
  ...(['clear','read','detach','reload'] as const).map(type=>z.object({type:z.literal(type)}).strict()),
]);
const repairScope = z.object({dir: path, conversationId: id.optional()}).strict();
const stepIndex = z.number().int().min(0).max(7);
const coord = z.number().finite().min(0).max(32768);
const bounds = z.object({ x: coord, y: coord, width: coord.positive(), height: coord.positive() }).strict();
const action = z.discriminatedUnion('type', [
  z.object({ type: z.literal('adaptive'), messageId, enabled: z.boolean() }),
  z.object({ type: z.literal('toggle-meeting') }),
  z.object({ type: z.literal('assign'), messageId, taskId: id, agent: agent.optional() }),
  z.object({ type: z.literal('cancel-plan'), messageId }),
  z.object({ type: z.literal('read'), revision: z.number().int().nonnegative() }),
  z.object({ type: z.literal('reset'), from: id.optional() }),
  z.object({ type: z.literal('switch-conversation'), from: id, id, hasDraft: z.boolean().optional() }),
  z.object({ type: z.literal('rename-conversation'), from: id, title: z.string() }),
  z.object({ type: z.literal('stop'), jobId: id }),
]);
const media = z.object({
  mode: z.string().refine((value) => Object.hasOwn(MODES, value)),
  files: z.array(z.object({ name: id, bytes: z.instanceof(Uint8Array) })).max(5),
  agent: agent.optional(),
  apiKey: z.string().optional(),
  confirmApi: z.boolean().optional(),
  shareReferences: z.boolean().optional(),
  expectedRecipients: z.array(agent).min(1).max(3).optional(),
});
const optionalDir = path.optional(),
  agentDir = [agent, optionalDir];
const schemas: Record<string, z.ZodTypeAny[]> = {
  getMeta: [],
  desktop: [z.enum(desktopCommands)],
  windowsGit: [z.enum(['status', 'install'])],
  retryNode: [],
  appUpdate: [z.enum(['useBeta', 'useStable', 'status', 'check', 'download', 'cancel', 'install', 'releases'])],
  listProjects: [],
  openingDraft: [path, id],
  projectIndex: [],
  projectStatus: [path, id],
  confirmProjectFolder: [path, z.string().regex(/^[a-f0-9]{64}$/)],
  projectOverview: [],
  pickFolder: [],
  getOpenWorkspaces: [optionalDir],
  gitAvailable: [],
  setupCheck: [],
  gitInstructions: [],
  createStarter: [],
  createProject: [
    z.union([id, z.object({ name: id, existingDir: optionalDir, context, initGit: z.boolean().optional() }).strict()]),
    z.object({ enabledAgents: z.array(agent).min(1).max(48), lead: agent }).strict()
      .refine(team => team.enabledAgents.includes(team.lead) && new Set(team.enabledAgents).size === team.enabledAgents.length).optional(),
  ],
  updateProject: [z.object({ dir: path, name: id.optional(), context }).strict()],
  deleteProject: [path, z.boolean().optional()],
  projectEnvironment: [projectSource],
  repository: [projectSource,repositoryCommand],
  previewVisible: [token,z.boolean()],
  debugPage: [projectSource,token,debugCommand],
  terminal: [terminalCommand],
  editor: [editorCommand],
  editorDirty: [z.boolean()],
  editorRecovery: [recoveryCommand],
  communityInfo: [],
  communityOpen: [z.enum(communityLinks)],
  communityExport: [z.string().min(1).max(16000).refine(text => !text.includes('\0') && !!text.trim())],
  communityStorage: [z.discriminatedUnion('type', [
    z.object({ type: z.literal('inspect') }).strict(),
    z.object({ type: z.literal('clean'), token: z.string().uuid() }).strict(),
  ])],
  performanceSettings: [performanceCommand],
  cancelEditorSearch: [z.string().uuid()],
  workspaceSearch: [z.object({
    attention:z.literal(true).optional(),
    query:z.string().max(512), member:z.string().max(256).optional(), projectKey:z.string().regex(/^[a-f0-9]{64}$/).optional(),
    kind:z.enum(['project','lead','work','consult']).optional(),
    status:z.enum(['waiting','queued','review','interrupted','running','failed','idle']).optional(),
    since:z.number().int().min(0).safe().optional(),offset:z.number().int().min(0).safe().optional(),
  }).strict()],
  openProject: [path, z.boolean().optional(), z.string().regex(/^[a-f0-9]{64}$/).optional(), z.boolean().optional(),
    z.object({projectKey:z.string().regex(/^[a-f0-9]{64}$/), conversationId:z.string().min(1).max(256),
      revision:z.number().int().min(0).safe()}).strict().optional()],
  completeAccounts: [path, z.string().regex(/^[a-f0-9]{64}$/)],
  detectAgents: [z.boolean().optional(), optionalDir],
  connectionAction: [z.string().refine(isProvider), z.enum(CONNECTION_ACTIONS),
    z.string().min(1).max(1024).regex(/^[A-Za-z0-9._-]+$/).optional()],
  connectionProgress: [z.string().refine(isProvider)],
  getRouting: [path],
  getQuotas: [z.boolean().optional(), optionalDir, z.array(z.string().refine(isProvider)).max(AGENT_IDS.length).optional()],
  listModels: [optionalDir],
  testAgent: agentDir,
  takeNotification: [],
  launchInstall: agentDir,
  launchLogin: agentDir,
  workspaceAction: [path, action],
  listConversations: [path, z.string()],
  currentWork: [],
  goalInbox: [inboxAction],
  coordinate: [path, id, messageId, coordinationAction],
  workSessions: [path, workCommand],
  consultations: [path, consultationCommand],
  leadDraft: [path, z.string().uuid(), z.string().max(500_000).optional()],
  setPermissionMode: [path, z.enum(PERMISSION_MODES)],
  helpRecipient: [path, id, id],
  respond: [path, id, responseSchema, z.string().regex(/^[a-f0-9]{64}$/).optional()],
  direct: [path, z.string().trim().min(1), id],
  chat: [path, z.string(), id.optional(), id.optional(), media.optional()],
  references: [path, referenceCommand],
  recoverImagePlan: [path,token,token,z.object({
    name:id.refine(s=>!/[/\\\x00-\x1f]/.test(s) && /\.(?:png|webp|jpe?g)$/i.test(s)),
    bytes:z.instanceof(Uint8Array).refine(v=>v.byteLength>0 && v.byteLength<=20*1024*1024),
  }).strict()],
  readAsset: [path, id, id],
  saveAsset: [path, id, id],
  controlTask: [path, id, taskCommandSchema],
  executePlan: [path, z.string(), id.optional(), id.optional()],
  listRuns: [optionalDir],
  getRunDetail: [id],
  readRunLog: [runId, z.string().min(1).max(255).regex(/^[^/\\:\0]+\.log$/)],
  reviewRecovery: [runId],
  changeList: [runId, id.optional()],
  filePatch: [runId, path, id.optional()],
  decideReview: [runId, z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/), z.enum(['accept', 'discard', 'undo'])],
  listArtifacts: [query],
  getArtifact: [artifact],
  artifactAttachment: [artifact],
  exportArtifacts: [query.extend({ items:z.array(artifact).max(500), format:z.enum(['file','zip','report','reveal']) }).strict()],
  artifactSnapshots: [path],
  manageSnapshot: [path,runId,z.enum(['pin','unpin','clear'])],
  startBrowserCheck: [source.extend({
    token,
    devices: z.array(z.enum(['desktop', 'tablet', 'phone'])).min(1).max(3).refine(a => new Set(a).size === a.length),
    schemes: z.array(z.enum(['light', 'dark'])).min(1).max(2).refine(a => new Set(a).size === a.length),
    interact: z.boolean(),
    vision: z.boolean(),
    fullPage: z.boolean().optional(),
    goal: z.string().trim().max(600).optional(),
  })],
  browserReplay: [path, z.union([z.object({ save: token }).strict(), z.object({ clear: token }).strict()]).optional()],
  browserCheckStatus: [token],
  controlBrowserCheck: [token, z.enum(['pause', 'takeover', 'resume', 'stop'])],
  browserCheckShot: [token, token],
  latestBrowserCheck: [source],
  startDesktopCheck: [source.extend({ runtimeId: token, steps: desktopPlan, capture: z.boolean() })],
  desktopCheckStatus: [token],
  controlDesktopCheck: [token, z.enum(['pause', 'takeover', 'resume', 'stop'])],
  desktopCheckShot: [token, token],
  desktopCheckHistory: [source],
  desktopCheckPlan: [source, desktopPlan.optional()],
  desktopCases: [path, caseChangeSchema.optional()],
  prepareDesktopRepair: [repairScope.extend({checkId:token,selected:z.array(stepIndex).min(1).max(8)
    .refine(rows=>new Set(rows).size===rows.length)})],
  startDesktopRepair: [repairScope.extend({token,agent,attachIndex:stepIndex.optional(),manualOnly:z.boolean().optional()})],
  desktopRepairs: [repairScope],
  replayDesktopRepair: [repairScope,runId,z.boolean()],
  controlDesktopRepair: [repairScope,runId,z.enum(['pause','resume','takeover','stop','clear'])],
  detectRuntime: [source],
  startRuntime: [runtimeRequest],
  getRuntimeStatus: [id],
  stopRuntime: [id],
  showRuntime: [id,token,bounds,z.boolean().optional()],
  projectPreviews: [source],
  projectMedia: [source, path],
  startDevPage: [source.extend({ token, bounds })],
  devPageStatus: [token],
  capturePage: [token],
  openPage: [source.extend({ token, name: path, interactive: z.boolean(), bounds })],
  closePage: [token],
  resizePage: [token, bounds],
  savePage: [token],
  previewFile: [id, path],
  editResult: [runId,path],
  resultFolder: [runId],
  revealFile: [id, path],
  getConnections: [],
  saveApi: [apiChange],
  localAction: [z.union([
    z.object({ type: z.literal('cancel'), provider: localProvider }).strict(),
    localSelection.omit({ model: true }).extend({ type: z.literal('scan') }).strict(),
    localSelection.required().extend({ type: z.enum(['test', 'select']) }).strict(),
  ])],
  getMemory: [path],
  changeMemory: [path, changeSchema],
  getStorage: [path, retention],
  cleanStorage: [path, retention, z.array(z.string().regex(/^[a-f0-9]{64}$/)).min(1).max(500)],
  leadSkills: [preferencesSchema.optional()],
  getUsage: [path, z.enum(['today', 'week', 'month']).optional()],
  saveUsage: [path, settingsSchema],
  setHubEngine: [path, agent, z.boolean()],
  saveTeam: [path, z.object({}).passthrough().nullable(), z.object({ key: id, from: agent }).strict().optional()],
  getConfig: [optionalDir],
  reviewConfig: [path, z.string().regex(/^[0-9a-f]{64}$/)],
  saveConfig: [z.enum(['global', 'project']), z.object({}).passthrough(), optionalDir],
  openPath: [path],
};

export function validateIpc(channel: string, args: unknown[]) {
  const name = channel.slice(4);
  if (
    !channel.startsWith('hub:') ||
    !Object.hasOwn(schemas, name) ||
    (name === 'connectionAction' && (args[1] === 'dshKey'
      ? args[0] !== 'dsh' || args[2] === undefined : args[2] !== undefined)) ||
    args.length > schemas[name].length ||
    schemas[name].some((schema, i) => !schema.safeParse(args[i]).success)
  )
    throw new Error('请求参数无效，请刷新后重试。');
}
