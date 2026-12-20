import { createHash } from 'node:crypto';
import { unlinkSync, renameSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import { AGENT_IDS, TASK_TYPES } from './types.js';

const agentId = z.enum(AGENT_IDS);

const ClaudeConfig = z.object({
  bin: z.string().default('claude'),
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
  bin: z.string().default('codex'),
  model: z.string().optional(),
  /** Reasoning effort for Codex: low | medium | high | xhigh */
  effort: z.string().optional(),
  /** Sandbox for worker tasks: read-only | workspace-write | danger-full-access */
  workerSandbox: z.string().default('workspace-write'),
  extraArgs: z.array(z.string()).default([]),
});

const GeminiConfig = z.object({
  bin: z.string().default('agy'),
  model: z.string().optional(),
  /** Reasoning effort for Antigravity CLI: none | low | medium | high | xhigh | max */
  effort: z.string().optional(),
  /** Flags added for worker tasks. Unattended runs need permissions auto-approved. */
  workerArgs: z.array(z.string()).default(['--sandbox', '--dangerously-skip-permissions']),
  extraArgs: z.array(z.string()).default([]),
});

export const ConfigSchema = z.object({
  lead: agentId.default('claude'),
  enabledAgents: z
    .array(agentId)
    .nonempty()
    .default([...AGENT_IDS]),
  parallelWorkers: z.boolean().default(true),
  compactContext: z.boolean().default(true),
  /** Which agent summarizes completed runs (what was done, what remains, next steps). */
  reviewer: agentId.default('gemini'),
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
  fallbackOrder: z.array(agentId).default(['claude', 'codex', 'gemini']),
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
  agents: z
    .object({
      claude: ClaudeConfig.default({}),
      codex: CodexConfig.default({}),
      gemini: GeminiConfig.default({}),
    })
    .default({}),
});

// Personal selections never dirty the repository or carry executable CLI parameters.
const model = z.object({ model: z.string().max(200).optional(), effort: z.string().max(32).optional() }).strict();
export const TeamSchema = ConfigSchema.pick({
  enabledAgents: true,
  lead: true,
  reviewer: true,
  review: true,
  compactContext: true,
  parallelWorkers: true,
  concurrency: true,
})
  .extend({ agents: z.record(agentId, model).optional() })
  .strict()
  .refine(
    (t) => t.enabledAgents.includes(t.lead) && (!t.review || t.enabledAgents.includes(t.reviewer)),
    '负责人和总结人必须是已启用的成员',
  );
export type TeamSettings = z.infer<typeof TeamSchema>;
function teamFile(dir: string) {
  return join(hubHome(), 'teams', createHash('sha256').update(resolve(dir)).digest('hex') + '.json');
}
export function saveTeam(dir: string, input: unknown) {
  const path = teamFile(dir);
  if (input === null) {
    if (existsSync(path)) unlinkSync(path);
    return;
  }
  const data = TeamSchema.parse(input);
  mkdirSync(join(hubHome(), 'teams'), { recursive: true, mode: 0o700 });
  const tmp = path + '.' + process.pid + '.tmp';
  writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600, flag: 'wx' });
  renameSync(tmp, path);
}
export function localTeam(dir: string) {
  return existsSync(teamFile(dir)) ? TeamSchema.parse(readJson(teamFile(dir))) : undefined;
}

export type HubConfig = z.infer<typeof ConfigSchema>;

export function hubHome(): string {
  return process.env.AGENT_HUB_HOME ?? join(homedir(), '.agent-hub');
}

export function expandHome(p: string): string {
  return p === '~' ? homedir() : p.startsWith('~/') ? join(homedir(), p.slice(2)) : p;
}

export function userConfigPath(): string {
  return join(hubHome(), 'config.json');
}

function readJson(path: string): Record<string, unknown> {
  if (!existsSync(path)) return {};
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    throw new Error(`配置文件不是有效的 JSON：${path}（${(e as Error).message}）`);
  }
}

function deepMerge(a: Record<string, unknown>, b: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...a };
  for (const [k, v] of Object.entries(b)) {
    const prev = out[k];
    out[k] =
      v && typeof v === 'object' && !Array.isArray(v) && prev && typeof prev === 'object' && !Array.isArray(prev)
        ? deepMerge(prev as Record<string, unknown>, v as Record<string, unknown>)
        : v;
  }
  return out;
}

/** Defaults ← ~/.agent-hub/config.json ← <project>/.agent-hub.json */
export function loadConfig(projectDir?: string, includeTeam = true): HubConfig {
  let raw = readJson(userConfigPath());
  if (projectDir) raw = deepMerge(raw, readJson(join(projectDir, '.agent-hub.json')));
  const team = includeTeam && projectDir && localTeam(projectDir);
  if (team) raw = deepMerge(raw, team);
  const parsed = ConfigSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`配置有误：\n${issues}`);
  }
  const cfg = parsed.data;
  if (!cfg.enabledAgents.includes(cfg.lead)) cfg.lead = cfg.enabledAgents[0];
  if (!cfg.enabledAgents.includes(cfg.reviewer)) cfg.reviewer = cfg.lead;
  return cfg;
}

/** Write a starter config with every default spelled out, so it is easy to edit. */
export function writeDefaultConfig(force = false): string {
  const path = userConfigPath();
  if (existsSync(path) && !force) return path;
  mkdirSync(hubHome(), { recursive: true });
  writeFileSync(path, JSON.stringify(ConfigSchema.parse({}), null, 2) + '\n');
  return path;
}
