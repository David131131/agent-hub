import { grantedWorkers } from './engine/grants.js';
import { projectKey } from './projectIdentity.js';
import { unlinkSync, existsSync } from 'node:fs';
import { atomicJson, deepMerge, hubHome, projectConfig, readJson } from './configFiles.js';
export { hubHome, projectConfig, decideProjectConfig } from './configFiles.js';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { validationModes } from './validationPolicy.js';
import { AGENT_IDS, DEFAULT_AGENT_IDS, TASK_TYPES } from './types.js';

import {
  canHostHub,
  DEFAULT_LEAD,
  DEFAULT_REVIEWER,
  PROVIDERS,
  isAgentId,
  supportsRole,
  type MemberId,
  type ProviderId,
} from './registry.js';
import { agentIdSchema as agentId, enabledAgentsSchema } from './agentSchema.js';

const ClaudeConfig = z.object({
  bin: z.string().default(PROVIDERS.claude.cli),
  model: z.string().optional(),
  /** Reasoning effort for Claude Code: low | medium | high | xhigh | max */
  effort: z.string().optional(),
  /**
   * Permission mode for worker tasks. "acceptEdits" lets Claude write files but asks
   * (and so, unattended, denies) other shell commands. "auto" lets a classifier approve
   * most actions, which is closer to hands-off if your plan has it.
   */
  workerPermissionMode: z.string().default('acceptEdits'),
  /** Extra tools to pre-approve for workers, e.g. ["Bash(npm *)", "Bash(git status*)"]. */
  allowedTools: z.array(z.string()).default([]),
  extraArgs: z.array(z.string()).default([]),
});

const CodexConfig = z.object({
  bin: z.string().default(PROVIDERS.codex.cli),
  model: z.string().optional(),
  /** Reasoning effort for Codex: low | medium | high | xhigh */
  effort: z.string().optional(),
  /** Sandbox for worker tasks: read-only | workspace-write | danger-full-access */
  workerSandbox: z.string().default('workspace-write'),
  extraArgs: z.array(z.string()).default([]),
});

const GeminiConfig = z.object({
  bin: z.string().default(PROVIDERS.gemini.cli),
  model: z.string().optional(),
  /** Reasoning effort for Antigravity CLI: none | low | medium | high | xhigh | max */
  effort: z.string().optional(),
  /** Flags added for worker tasks. Unattended runs need permissions auto-approved. */
  workerArgs: z.array(z.string()).default(['--sandbox', '--dangerously-skip-permissions']),
  extraArgs: z.array(z.string()).default([]),
});

// Only built-in provider definitions may control executables and permissions.
const model = z.object({ model: z.string().max(200).optional(), effort: z.string().max(32).optional() }).strict();
const providerSchemas = {
  kimi: model.extend({ bin: z.string().min(1).default('kimi') }).default({}),
  ollama: model.default({}),
  lmstudio: model.default({}),
  qwen: model.default({}),
  minimax: model.default({}),
  glm: model.default({}),
  grok: model.default({}),
  doubao: model.default({}),
  compatible: model.default({}),
  claude: ClaudeConfig.default({}),
  codex: CodexConfig.default({}),
  gemini: GeminiConfig.default({}),
  dsh: model
    .extend({
      bin: z.string().min(1).default(PROVIDERS.dsh.cli),
      workerSandbox: z.enum(PROVIDERS.dsh.setting.options).default('workspace-write'),
    })
    .default({}),
} satisfies Record<ProviderId, z.ZodTypeAny>;
const baseAgents = z.object(providerSchemas);
type AgentConfigs = z.infer<typeof baseAgents> & Partial<Record<MemberId, z.infer<typeof model>>>;
const agents = baseAgents
  .catchall(model)
  .refine((value) => Object.keys(value).every(isAgentId), '包含未注册的 Agent')
  .transform((value): AgentConfigs => value);

export const ConfigSchema = z.object({
  lead: agentId.refine((id) => supportsRole(id, 'lead')).default(DEFAULT_LEAD),
  enabledAgents: enabledAgentsSchema.default(() => [...DEFAULT_AGENT_IDS] as [ProviderId, ...ProviderId[]]),
  parallelWorkers: z.boolean().default(true),
  compactContext: z.boolean().default(true),
  /** Which agent summarizes completed runs (what was done, what remains, next steps). */
  reviewer: agentId.refine((id) => supportsRole(id, 'review')).default(DEFAULT_REVIEWER),
  /** Task type → agent. Edit this to change who does what. */
  routing: z.record(z.enum(TASK_TYPES), agentId).default({
    backend: 'codex',
    devops: 'codex',
    testing: 'codex',
    frontend: 'claude',
    design: 'claude',
    general: 'claude',
    data: 'gemini',
    writing: 'gemini',
    research: 'gemini',
  }),
  /** If routing respects the lead's own pick of agent over the table above. */
  trustLeadAgentChoice: z.boolean().default(false),
  adaptivePlanning: z
    .object({
      enabled: z.boolean().default(false),
      maxReviews: z.number().int().min(1).max(5).default(2),
    })
    .default({}),
  smartRouting: z
    .object({
      enabled: z.boolean().default(true),
      reservePercent: z.number().int().min(0).max(100).default(10),
      balanceLoad: z.boolean().default(true),
      useHistory: z.boolean().default(true),
    })
    .default({}),
  /** Order to try when the assigned agent is not installed or not signed in. */
  fallbackOrder: z.array(agentId).default([...AGENT_IDS]),
  /** Max tasks running at once. */
  concurrency: z.number().int().min(1).max(8).default(3),
  taskTimeoutMinutes: z.number().positive().default(30),
  /** Additional worker attempts for transient failures in isolated copies only. */
  maxTaskRetries: z.number().int().min(0).max(3).default(1),
  /** Ask the reviewer for a final summary. */
  review: z.boolean().default(true),
  verification: z
    .object({
      enabled: z.boolean().default(true),
      browserChecks: z.boolean().optional(),
      livePage: z.boolean().optional(),
      mode: z.enum(validationModes).optional(),
      maxRepairRounds: z.number().int().min(0).max(5).default(2),
      repairAgent: agentId.optional(),
      timeoutSeconds: z.number().int().min(1).max(3600).default(180),
      commands: z
        .array(z.array(z.string().min(1)).min(1))
        .max(12)
        .default([]),
    })
    .default({}),
  /** Where `agent-hub new` creates projects. */
  projectsDir: z.string().default('~/AgentHub/projects'),
  agents: agents.default({}),
});

// Personal selections never carry executable CLI parameters.
export const TeamSchema = ConfigSchema.pick({
  enabledAgents: true,
  lead: true,
  reviewer: true,
  review: true,
  compactContext: true,
  parallelWorkers: true,
  concurrency: true,
})
  .extend({
    agents: z.record(agentId, model).optional(),
    routing: z.record(z.enum(TASK_TYPES), agentId).optional(),
  })
  .strict()
  .refine(
    (t) => t.enabledAgents.includes(t.lead) && (!t.review || t.enabledAgents.includes(t.reviewer)),
    '负责人和总结人必须是已启用的成员',
  )
  .refine(
    (t) =>
      Object.values(t.routing ?? {}).every(
        (id) => id && t.enabledAgents.includes(id) && (supportsRole(id, 'worker') || canHostHub(id)),
      ),
    '默认分工只能指定已启用的执行成员',
  );
export type TeamSettings = z.infer<typeof TeamSchema>;
function teamFile(dir: string) {
  return join(hubHome(), 'teams', projectKey(dir) + '.json');
}
export function saveTeam(dir: string, input: unknown) {
  const path = teamFile(dir);
  if (input === null) {
    if (existsSync(path)) unlinkSync(path);
    return;
  }
  const data = TeamSchema.parse(input);
  atomicJson(path, data);
}
export function localTeam(dir: string) {
  const path = teamFile(dir);
  return existsSync(path) ? TeamSchema.parse(readJson(path)) : undefined;
}

export type HubConfig = z.infer<typeof ConfigSchema> & {
  /** Runtime display and routing hints only. Never read from project files. */
  hubWorkers?: import('./registry.js').AgentId[];
  /** Applied only to the active job from local preferences, never from a project file. */
  workMode?: import('./usage.js').WorkMode;
  lightAgent?: import('./registry.js').AgentId;
};

export function expandHome(p: string): string {
  return p === '~'
    ? homedir()
    : p.startsWith('~/') || (process.platform === 'win32' && p.startsWith('~\\'))
      ? join(homedir(), p.slice(2))
      : p;
}

export function userConfigPath(): string {
  return join(hubHome(), 'config.json');
}

/** Defaults ← ~/.agent-hub/config.json ← <project>/.agent-hub.json */
export function loadConfig(projectDir?: string, includeTeam = true): HubConfig {
  let raw = readJson(userConfigPath());
  if (projectDir) raw = deepMerge(raw, projectConfig(projectDir).effective);
  const team = includeTeam && projectDir && localTeam(projectDir);
  if (team) {
    // Apply per-task preferences after schema defaults so a single override
    // never clears the other eight entries in an unconfigured project.
    const { routing, ...settings } = team;
    raw = deepMerge(raw, settings);
  }
  const parsed = ConfigSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`配置有误：\n${issues}`);
  }
  const cfg: HubConfig = parsed.data;
  // v0.5.0 wrote its full fallback order into starter files. Preserve custom orders.
  if (
    cfg.fallbackOrder.join() === DEFAULT_AGENT_IDS.join() &&
    cfg.enabledAgents.some((id) => id === 'dsh' || id.startsWith('dsh@'))
  )
    cfg.fallbackOrder.push('dsh');
  // A cloned project's routing table cannot opt a mixed team into sending
  // files to a Hub connector. Only a saved personal choice can do that.
  if (projectDir && includeTeam && cfg.enabledAgents.some((id) => supportsRole(id, 'worker'))) {
    for (const type of TASK_TYPES) {
      const id = cfg.routing[type];
      if (id && canHostHub(id)) delete cfg.routing[type];
    }
  }
  if (team && team.routing) Object.assign(cfg.routing, team.routing);
  if (!cfg.enabledAgents.includes(cfg.lead)) {
    const lead = cfg.enabledAgents.find((id) => supportsRole(id, 'lead'));
    if (!lead) throw new Error('请至少启用一位可以负责对话的团队成员。');
    cfg.lead = lead;
  }
  if (!cfg.enabledAgents.includes(cfg.reviewer)) {
    const reviewer = [cfg.lead, ...cfg.enabledAgents].find((id) => supportsRole(id, 'review'));
    if (!reviewer && cfg.review) throw new Error('请启用一位可以总结的成员，或关闭工作总结。');
    if (reviewer) cfg.reviewer = reviewer;
  }
  if (projectDir && includeTeam) {
    const workers = grantedWorkers(projectDir, cfg);
    if (workers.length) cfg.hubWorkers = workers;
  }
  return cfg;
}

/** Write a starter config with every default spelled out, so it is easy to edit. */
export function writeDefaultConfig(force = false): string {
  const path = userConfigPath();
  if (existsSync(path) && !force) return path;
  atomicJson(path, ConfigSchema.parse({}));
  return path;
}
