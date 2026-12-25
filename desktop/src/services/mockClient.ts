import type { ConnectionSettings } from '../shared/connections.js';
import { changeBook, emptyBook, type MemoryBook } from '../../../src/core/memory.js';
import { DEFAULT_USAGE, type UsageSettings } from '../../../src/core/usage.js';
import { hasNewReply, ProjectWorkspace } from '../shared/workspace.js';
import type { HubClient } from '../shared/client.js';
import { AGENT_IDS, DEFAULT_AGENT_IDS, DSH_MODELS, DSH_PACKAGE, KIMI_PACKAGE, agentMeta, effortOptions, memberStatuses, providerId } from '../shared/types.js';
import { availableAgentSet, previewAssignments, groupPlanWaves, type RoutingSignals } from '../shared/routing.js';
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
  HubConfig,
  WorkspaceUpdate,
  LeadTurnResponse,
  MeetingEntry,
  MeetingResult,
  OpenProjectResult,
  PersistedWorkspace,
  UpdateProjectInput,
  Plan,
  ProjectEntry,
  RunResult,
  TaskResult,
} from '../shared/types.js';

const DEFAULT_CONFIG: HubConfig = {
  lead: 'claude',
  enabledAgents: [...DEFAULT_AGENT_IDS] as HubConfig['enabledAgents'], parallelWorkers: true, compactContext: true,
  reviewer: 'gemini',
  routing: {
    backend: 'codex',
    devops: 'codex',
    testing: 'codex',
    frontend: 'claude',
    design: 'claude',
    general: 'claude',
    data: 'gemini',
    writing: 'gemini',
    research: 'gemini',
  },
  trustLeadAgentChoice: false,
  adaptivePlanning: {enabled: false, maxReviews: 2},
  smartRouting: { enabled: true, reservePercent: 10, balanceLoad: true, useHistory: true },
  fallbackOrder: [...AGENT_IDS],
  concurrency: 3,
  taskTimeoutMinutes: 30,
  maxTaskRetries: 1,
  review: true,
  verification: { enabled: true, maxRepairRounds: 2, timeoutSeconds: 180, commands: [] },
  projectsDir: '~/AgentHub/projects',
  agents: {
    qwen: {}, minimax: {}, glm: {}, grok: {}, doubao: {},
    kimi: {bin:'kimi'}, ollama: {}, lmstudio: {}, compatible: {},
    dsh: {bin:'dsh',workerSandbox:'workspace-write'},
    claude: {
      bin: 'claude',
      workerPermissionMode: 'acceptEdits',
      allowedTools: [],
      extraArgs: [],
    },
    codex: {
      bin: 'codex',
      workerSandbox: 'workspace-write',
      extraArgs: [],
    },
    gemini: {
      bin: 'agy',
      workerArgs: ['--sandbox', '--dangerously-skip-permissions'],
      extraArgs: [],
    },
  },
};

const DEMO_PLAN_WEBSITE: Plan = {
  goal: '构建带 API、说明文案与交互界面的个人作品集首页',
  summary: '接口契约与文案并行，前端页面依赖前两项完成后整合，最后补测试',
  tasks: [
    {
      id: 'api',
      title: '实现 /api/profile 与 /api/projects 接口',
      type: 'backend',
      instructions:
        '在 server/routes/profile.ts 中实现 GET /api/profile 和 GET /api/projects，使用 Zod 校验数据结构，并提供内存示例数据。输出 OpenAPI 类型定义到 shared/api.ts。',
      dependsOn: [],
      acceptance: '两个端点返回 200 JSON，字段与 shared/api.ts 一致。',
    },
    {
      id: 'bio',
      title: '撰写个人简介与项目案例文案',
      type: 'writing',
      instructions:
        '基于 PROJECT.md 的定位，输出中英双语简介、3 段代表项目描述与 SEO Meta 文案到 content/profile.md。语气温润克制、避免空洞口号。',
      dependsOn: [],
      acceptance: 'content/profile.md 包含中文/英文版本，每段字数符合版式要求。',
    },
    {
      id: 'ui',
      title: '开发作品集首页与作品详情抽屉',
      type: 'frontend',
      instructions:
        '依据 shared/api.ts 与 content/profile.md，构建浅/深色自适应首页，包含 Hero、精选作品网格、技能时间线与联系表单。',
      dependsOn: ['api', 'bio'],
      acceptance: '响应式覆盖 375px–1440px，切换主题无闪烁，加载态与空态完整。',
    },
    {
      id: 'test',
      title: '编写 API 单元测试与契约检查',
      type: 'testing',
      instructions:
        '为 /api/profile 与 /api/projects 添加 Vitest 测试，覆盖正常返回、空数据与错误状态码。',
      dependsOn: ['api'],
      acceptance: 'npm test 全部通过，接口字段校验覆盖 100%。',
    },
  ],
};

const DEMO_PLAN_REVISED: Plan = {
  goal: '精简版个人主页（含 API 与双语简介）',
  summary: '合并测试任务，增加无障碍对比度校验',
  tasks: [
    ...DEMO_PLAN_WEBSITE.tasks.slice(0, 2),
    {
      id: 'ui',
      title: '开发极简作品集首页（含键盘导航与对比度检查）',
      type: 'frontend',
      instructions:
        '依据 shared/api.ts 与 content/profile.md 实现极简首页，补充 focus-visible 与 WCAG AA 对比度验证，暂不接外部表单服务。',
      dependsOn: ['api', 'bio'],
      acceptance: 'Tab 键可遍历所有交互控件，明暗模式文字对比度 ≥ 4.5:1。',
    },
  ],
};

const INITIAL_HISTORY: HistoricalRunDetail[] = [
  {
    meta: {
      runId: '20261219-114208-a3f1',
      cwd: '~/AgentHub/projects/我的网站',
      projectName: '我的网站',
      goal: '初始化项目架构、设计令牌与欢迎文档',
      summary: '创建基础目录结构、视觉 Token 与入门文档',
      mode: 'worktree',
      startSha: '8c4f1d2e90ab5138d16fa7c9420e61c39a2b8810',
      ok: true,
      totalTasks: 3,
      doneTasks: 3,
      failedTasks: 0,
      startedAt: new Date(Date.now() - 1000 * 60 * 95).toISOString(),
      logDir: '~/.agent-hub/runs/20261219-114208-a3f1',
      hasReview: true,
    },
    plan: {
      goal: '初始化项目架构、设计令牌与欢迎文档',
      summary: '创建基础目录结构、视觉 Token 与入门文档',
      tasks: [
        {
          id: 'scaffold',
          title: '搭建服务端基础骨架',
          type: 'backend',
          instructions: '初始化 server/index.ts 与健康检查路由 /health。',
          dependsOn: [],
          acceptance: 'GET /health 返回 { ok: true }',
        },
        {
          id: 'tokens',
          title: '整理设计规范与色彩变量',
          type: 'design',
          instructions: '在 styles/tokens.css 中定义浅色与深色语义色板。',
          dependsOn: [],
          acceptance: '覆盖背景、文字、边框、状态四类变量。',
        },
        {
          id: 'readme',
          title: '编写本地开发与协作说明',
          type: 'writing',
          instructions: '补充 README.md 的目录结构、启动命令与贡献约定。',
          dependsOn: [],
          acceptance: '新成员可按文档 2 分钟跑通本地环境。',
        },
      ],
    },
    result: {
      runId: '20261219-114208-a3f1',
      mode: 'worktree',
      startSha: '8c4f1d2e90ab5138d16fa7c9420e61c39a2b8810',
      ok: true,
      logDir: '~/.agent-hub/runs/20261219-114208-a3f1',
      results: [
        {
          task: {
            id: 'scaffold',
            title: '搭建服务端基础骨架',
            type: 'backend',
            instructions: '初始化 server/index.ts 与健康检查路由 /health。',
            dependsOn: [],
          },
          agent: 'codex',
          assignReason: 'routing',
          ok: true,
          status: 'done',
          text: '做了什么：新增 server/index.ts 与 /health 路由。\n改动的文件：server/index.ts, server/health.ts\n需要注意：无',
          durationMs: 18400,
          filesChanged: ['server/index.ts', 'server/health.ts'],
        },
        {
          task: {
            id: 'tokens',
            title: '整理设计规范与色彩变量',
            type: 'design',
            instructions: '在 styles/tokens.css 中定义浅色与深色语义色板。',
            dependsOn: [],
          },
          agent: 'claude',
          assignReason: 'routing',
          ok: true,
          status: 'done',
          text: '做了什么：输出 styles/tokens.css 双主题变量与排版比例。\n改动的文件：styles/tokens.css\n需要注意：无',
          durationMs: 14200,
          filesChanged: ['styles/tokens.css'],
        },
        {
          task: {
            id: 'readme',
            title: '编写本地开发与协作说明',
            type: 'writing',
            instructions: '补充 README.md 的目录结构、启动命令与贡献约定。',
            dependsOn: [],
          },
          agent: 'gemini',
          assignReason: 'routing',
          ok: true,
          status: 'done',
          text: '做了什么：重写 README.md 并添加启动检查清单。\n改动的文件：README.md\n需要注意：待 API 落地后补充环境变量说明。',
          durationMs: 11900,
          filesChanged: ['README.md'],
        },
      ],
    },
    review:
      '三个并行任务全部成功合并到 `main`，没有产生冲突。\n\n1. **完成情况**：服务端健康检查骨架、浅/深色语义令牌、以及 README 协作文档均已就绪。\n2. **检查发现**：暂未配置 `.env.example`，后续接数据库时建议同步补上。\n3. **建议下一步**：直接开始实现 `/api/profile` 接口与作品集首页布局。',
    logs: {
      'scaffold-codex.log':
        '# scaffold 搭建服务端基础骨架 → codex\n\n[00:00] worktree created at agent-hub/20261219-114208-a3f1/scaffold\n[00:04] Inspecting package.json and tsconfig.json...\n[00:11] Writing server/index.ts\n[00:15] Writing server/health.ts\n[00:18] Done. 2 files changed.\n',
      'tokens-claude.log':
        '# tokens 整理设计规范与色彩变量 → claude\n\n[00:00] worktree created at agent-hub/20261219-114208-a3f1/tokens\n[00:05] Defining semantic surface/ink/border tokens...\n[00:12] Writing styles/tokens.css\n[00:14] Done. 1 file changed.\n',
      'readme-gemini.log':
        '# readme 编写本地开发与协作说明 → gemini\n\n[00:00] worktree created at agent-hub/20261219-114208-a3f1/readme\n[00:06] Drafting structured quickstart sections...\n[00:11] Updating README.md\n[00:12] Done. 1 file changed.\n',
    },
  },
  {
    meta: {
      runId: '20261218-201533-7c04',
      cwd: '~/AgentHub/projects/研究笔记',
      projectName: '研究笔记',
      goal: '对比本地多 Agent CLI 工作流并输出选型备忘录',
      summary: '整理三家 CLI 参数差异与权限沙盒矩阵',
      mode: 'in-place',
      ok: false,
      totalTasks: 2,
      doneTasks: 1,
      failedTasks: 1,
      startedAt: new Date(Date.now() - 1000 * 60 * 60 * 17).toISOString(),
      logDir: '~/.agent-hub/runs/20261218-201533-7c04',
      hasReview: true,
    },
    plan: {
      goal: '对比本地多 Agent CLI 工作流并输出选型备忘录',
      summary: '整理三家 CLI 参数差异与权限沙盒矩阵',
      tasks: [
        {
          id: 'notes',
          title: '整理 CLI 对比表格',
          type: 'research',
          instructions: '汇总非交互模式、结构化输出和沙盒参数到 docs/compare.md。',
          dependsOn: [],
        },
        {
          id: 'bench',
          title: '生成延迟基准测试脚本',
          type: 'testing',
          instructions: '编写 scripts/bench.ts 测试启动开销。',
          dependsOn: ['notes'],
        },
      ],
    },
    result: {
      runId: '20261218-201533-7c04',
      mode: 'in-place',
      ok: false,
      logDir: '~/.agent-hub/runs/20261218-201533-7c04',
      results: [
        {
          task: {
            id: 'notes',
            title: '整理 CLI 对比表格',
            type: 'research',
            instructions: '汇总非交互模式、结构化输出和沙盒参数到 docs/compare.md。',
            dependsOn: [],
          },
          agent: 'gemini',
          assignReason: 'routing',
          ok: true,
          status: 'done',
          text: '已生成 docs/compare.md，涵盖三家 CLI 的 JSON 输出和沙盒选项。',
          durationMs: 9600,
          filesChanged: ['docs/compare.md'],
        },
        {
          task: {
            id: 'bench',
            title: '生成延迟基准测试脚本',
            type: 'testing',
            instructions: '编写 scripts/bench.ts 测试启动开销。',
            dependsOn: ['notes'],
          },
          agent: 'codex',
          assignReason: 'routing',
          ok: false,
          status: 'merge-failed',
          text: '已写出 scripts/bench.ts，但合并时与现有 tsconfig 冲突。',
          error: '合并冲突未能自动解决（tsconfig.json）。改动保留在分支 agent-hub/20261218-201533-7c04/bench，可以手动合并。',
          durationMs: 16100,
          filesChanged: ['scripts/bench.ts', 'tsconfig.json'],
          keptBranch: 'agent-hub/20261218-201533-7c04/bench',
        },
      ],
    },
    review:
      '调研表格已完成并落盘；基准测试脚本因为修改了 `tsconfig.json` 产生冲突，改动已安全保留在分支 `agent-hub/20261218-201533-7c04/bench`，可手动检查后合并。',
    logs: {
      'notes-gemini.log': '# notes → gemini\nDrafting docs/compare.md...\nCompleted in 9.6s.\n',
      'bench-codex.log': '# bench → codex\nWriting scripts/bench.ts...\nUpdating tsconfig.json...\nMerge conflict detected on tsconfig.json\n',
    },
  },
];

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal?.aborted) return resolve();
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(t);
        resolve();
      },
      { once: true },
    );
  });

function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v));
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

export function createMockClient(): HubClient {
  const listeners = new Set<(update: WorkspaceUpdate) => void>();
  const sessions = new Map<string, ProjectWorkspace>();
  const archiveKey = (dir: string) => 'agent-hub-chats:' + dir;
  function session(dir: string) {
    let ws = sessions.get(dir);
    if (!ws) {
      const key = 'agent-hub-ws:' + dir;
      let saved: PersistedWorkspace | null = null;
      try { saved = JSON.parse(localStorage.getItem(key) ?? 'null'); } catch { /* optional demo data */ }
      const stored = (): Record<string, PersistedWorkspace> => JSON.parse(localStorage.getItem(archiveKey(dir)) ?? '{}');
      ws = new ProjectWorkspace(dir, saved, update => {
        if (hasNewReply(update)) {
          const index = projects.findIndex(p => p.path === dir);
          if (index >= 0) {
            const [project] = projects.splice(index, 1);
            projects.unshift({ ...project!, lastOpenedAt: new Date().toISOString() });
          }
        }
        listeners.forEach(cb => cb(update));
      }, data => {
        localStorage.setItem(key, JSON.stringify(data));
      }, {
        write(data) {
          localStorage.setItem(archiveKey(dir), JSON.stringify({ ...stored(), [data.conversationId!]: data }));
        },
        read(id) {
          const chat = stored()[id];
          if (chat?.conversationId !== id) throw new Error('无法读取对话。');
          return chat;
        },
        async *entries(exclude) {
          for (const chat of Object.values(stored())) if (chat.conversationId !== exclude) yield chat;
        },
      });
      sessions.set(dir, ws);
    }
    return ws;
  }
  let globalRaw: Record<string, unknown> = {};
  const projectRaws = new Map<string, Record<string, unknown>>();
  const projects: ProjectEntry[] = [
    {
      name: '我的网站',
      path: '~/AgentHub/projects/我的网站',
      isGit: true,
      isClean: true,
      hasProjectMd: true,
      hasLocalConfig: false,
      lastOpenedAt: new Date(Date.now() - 1000 * 60 * 12).toISOString(),
      runCount: 1,
      lastRunAt: INITIAL_HISTORY[0]!.meta.startedAt,
      source: 'projectsDir',
    },
    {
      name: '研究笔记',
      path: '~/AgentHub/projects/研究笔记',
      isGit: true,
      isClean: false,
      hasProjectMd: true,
      hasLocalConfig: true,
      lastOpenedAt: new Date(Date.now() - 1000 * 60 * 60 * 16).toISOString(),
      runCount: 1,
      lastRunAt: INITIAL_HISTORY[1]!.meta.startedAt,
      source: 'projectsDir',
    },
    {
      name: 'Agent-Hub',
      path: '~/Desktop/My Programs/Agent-Hub',
      isGit: true,
      isClean: true,
      hasProjectMd: false,
      hasLocalConfig: false,
      lastOpenedAt: new Date(Date.now() - 1000 * 60 * 60 * 2).toISOString(),
      runCount: 0,
      source: 'recent',
    },
  ];

  const runs: HistoricalRunDetail[] = clone(INITIAL_HISTORY);

  const statuses: AgentSnapshot[] = [
    {
      id: 'claude',
      name: 'Claude Code',
      installed: true,
      version: '2.1.4 (Claude Code)',
      auth: 'ok',
      detail: '演示状态 · 可正常作为 Lead 与前端 Worker 调用',
      strengths: '前端、UI 与视觉审美、交互设计、复杂推理、代码审查与整合',
      installCommand: 'curl -fsSL https://claude.ai/install.sh | bash',
      loginHint: '会直接启动 Claude 官方登录流程（打开浏览器授权）。完成后回到这里会自动刷新状态。',
      loginCommandText: 'claude auth login',
    },
    {
      id: 'codex',
      name: 'Codex',
      installed: true,
      version: 'codex-cli 0.42.0',
      auth: 'ok',
      detail: 'Logged in using ChatGPT (演示模式)',
      strengths: '后端、API、数据库、脚本与自动化、测试、数据处理、部署配置',
      installCommand: 'npm install -g @openai/codex',
      loginHint: '会打开浏览器，选择“用 ChatGPT 登录”，登录后回到这里。',
      loginCommandText: 'codex login',
    },
    {
      id: 'gemini',
      name: 'Gemini (Antigravity)',
      installed: true,
      version: 'agy 1.2.0',
      auth: 'unknown',
      detail: '已安装，建议点击「测试连接」确认登录状态',
      strengths: '全栈开发、前后端代码与脚本、数据处理、测试、调研文档与执行总结',
      installCommand: 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
      loginHint: '会打开 Antigravity CLI。第一次运行会让你用 Google 账号登录，登录后输入 /quit 回来。',
      loginCommandText: 'agy',
    },
    {
      id:'dsh', name:agentMeta('dsh').name, installed:true,auth:'ok',version:'0.3.0-rc.4',
      detail:'演示账号，实际使用需单独配置 DeepSeek API Key。', strengths:agentMeta('dsh').strengths,
      installCommand:'npm install -g '+DSH_PACKAGE,loginCommandText:'~/.dsh/.env',loginHint:'使用 DeepSeek API 单独计费。',
    },
    {
      id:'kimi',name:agentMeta('kimi').name,installed:true,auth:'unknown',version:'2.10.1',
      detail:'演示状态 · 文字规划与评审',strengths:agentMeta('kimi').strengths,
      installCommand:'npm install -g '+KIMI_PACKAGE,loginCommandText:'kimi login',loginHint:'使用官方 Kimi Code 登录。',
    },
  ];

  const connections: ConnectionSettings = {api:undefined,providers:{},ollama:{port:11434},lmstudio:{port:1234}};
  const books = new Map<string, MemoryBook>();
  const usage = new Map<string, UsageSettings>();
  const teams = new Map<string, import('../shared/types.js').TeamSettings>();
  const buildConfig = (dir?: string): ConfigSnapshot => {
    const pRaw = dir && projectRaws.has(dir) ? clone(projectRaws.get(dir)!) : null;
    const merged = deepMerge(deepMerge(clone(DEFAULT_CONFIG) as unknown as Record<string, unknown>, globalRaw), pRaw ?? {});
    return {
      team: dir ? teams.get(dir) : undefined,
      effective: deepMerge(merged, dir ? teams.get(dir) ?? {} : {}) as unknown as HubConfig,
      globalEffective: deepMerge(clone(DEFAULT_CONFIG) as unknown as Record<string, unknown>, globalRaw) as unknown as HubConfig,
      globalRaw: clone(globalRaw),
      projectRaw: pRaw,
      globalPath: '~/.agent-hub/config.json',
      projectPath: dir ? `${dir}/.agent-hub.json` : null,
    };
  };

  const paused = new Set<import('../shared/types.js').ProviderId>();
  const connectionListeners = new Set<Parameters<NonNullable<HubClient['onConnectionChange']>>[0]>();
  function visibleAccounts() {
    const result = clone(statuses);
    for (const id of paused) {
      const off = { id, name: agentMeta(id).name, installed:false, auth:'missing' as const, disabled:true,
        strengths:agentMeta(id).strengths, loginHint:'', installCommand:'', loginCommandText:'' };
      const i = result.findIndex(s => s.id === id);
      if (i < 0) result.push(off);
      else result[i] = off;
    }
    return result;
  }
  const client: HubClient = {
    onConnectionChange(fn) {
      connectionListeners.add(fn);
      return () => { connectionListeners.delete(fn); };
    },
    async connectionAction(id, action) {
      const account = statuses.find(s=>s.id === id);
      if (action === 'install' && account) account.installed = true;
      if ((action === 'login' || action === 'dshKey') && account) account.auth = 'ok';
      if (action === 'disable' || action === 'enable') {
        if (action === 'disable') paused.add(id);
        else paused.delete(id);
        connectionListeners.forEach(fn => fn(id, paused.has(id)));
      }
      return { ok:true, message: '演示模式，未操作真实账号。', status: account && clone(account) };
    },
    async testAgent(id) {
      if (paused.has(providerId(id))) throw Error('请先打开连接。');
      const account = statuses.find(s=>s.id === providerId(id));
      if (!account) throw Error('请在桌面版测试已保存的连接。');
      return { ...account, id, auth:'ok', pingTarget:id, pingPassed:true, detail:'模拟测试通过。' };
    },
    async getMeta(): Promise<DesktopMeta> {
      return {
        mode: 'mock',
        platform: navigator.platform || 'MacIntel',
        hubHome: '~/.agent-hub',
        projectsDir: '~/AgentHub/projects',
        enrichedPath: '/opt/homebrew/bin:/usr/local/bin:~/.local/bin:/usr/bin:/bin',
      };
    },

    async listProjects() {
      return clone(projects);
    },

    async openProject(dir: string): Promise<OpenProjectResult> {
      const workspace = session(dir).state;
      let proj = projects.find((p) => p.path === dir);
      if (!proj) {
        const name = dir.split('/').filter(Boolean).pop() ?? dir;
        proj = {
          name,
          path: dir,
          isGit: true,
          isClean: true,
          hasProjectMd: false,
          hasLocalConfig: false,
          lastOpenedAt: new Date().toISOString(),
          runCount: 0,
          source: 'recent',
        };
        projects.unshift(proj);
      }
      return {
        project: clone(proj),
        statuses: memberStatuses(visibleAccounts(), buildConfig(dir).effective.enabledAgents),
        config: buildConfig(dir),
        workspace,
        leadReady: true,
      };
    },

    async pickFolder() {
      return '~/AgentHub/projects/我的网站';
    },

    async gitAvailable() { return true; },
    async createProject(input: string | CreateProjectInput, team): Promise<ProjectEntry> {
      const opts: CreateProjectInput = typeof input === 'string' ? { name: input } : input;
      const name = opts.name.trim();
      if (!/^[\w.\- \u4e00-\u9fff]+$/.test(name)) {
        throw new Error('项目名只能包含字母、数字、中文、空格和 . _ -');
      }
      const path = opts.existingDir?.trim() || `~/AgentHub/projects/${name}`;
      if (!opts.existingDir && projects.some((p) => p.path === path)) throw new Error(`已存在：${path}`);
      const existing = projects.find((p) => p.path === path);
      if (existing) {
        existing.name = name;
        existing.hasProjectMd = existing.hasProjectMd || !!opts.context?.trim();
        existing.isGit = existing.isGit || opts.initGit !== false;
        existing.lastOpenedAt = new Date().toISOString();
        return clone(existing);
      }
      const proj: ProjectEntry = {
        name,
        path,
        isGit: opts.initGit !== false,
        isClean: true,
        hasProjectMd: true,
        hasLocalConfig: false,
        lastOpenedAt: new Date().toISOString(),
        runCount: 0,
        source: opts.existingDir ? 'recent' : 'projectsDir',
      };
      if (team && !opts.existingDir) {
        const { compactContext, parallelWorkers, review, concurrency } = buildConfig().effective;
        teams.set(path, { ...team, reviewer:team.lead, compactContext, parallelWorkers, review, concurrency });
      }
      projects.unshift(proj);
      return clone(proj);
    },

    async updateProject(input: UpdateProjectInput): Promise<ProjectEntry> {
      const target = projects.find((p) => p.path === input.dir);
      if (!target) throw new Error(`项目不存在：${input.dir}`);
      if (input.name !== undefined) {
        const trimmed = input.name.trim();
        if (!trimmed) throw new Error('项目名称不能为空');
        target.name = trimmed;
      }
      if (input.context !== undefined) {
        target.context = input.context.trim();
        target.hasProjectMd = true;
      }
      return clone(target);
    },

    async deleteProject(dir: string, moveToTrash = false): Promise<DeleteProjectResult> {
      if (sessions.get(dir)?.busy) throw new Error('项目仍在执行，无法移除。');
      sessions.delete(dir);
      if (moveToTrash) {
        localStorage.removeItem('agent-hub-ws:' + dir);
        localStorage.removeItem(archiveKey(dir));
      }
      const idx = projects.findIndex((p) => p.path === dir);
      if (idx >= 0) projects.splice(idx, 1);
      return { removed: true, trashed: moveToTrash };
    },

    async detectAgents(ping = false, dir?: string): Promise<AgentSnapshot[]> {
      await sleep(ping ? 850 : 280);
      if (ping) {
        for (const s of statuses) {
          s.auth = 'ok';
          s.detail = '测试调用成功（演示模式）';
        }
      }
      const enabled = buildConfig(dir).effective.enabledAgents;
      const detected = visibleAccounts();
      if (ping) for (const account of detected) {
        if (account.auth === 'ok' && enabled.some(id => providerId(id) === account.id)) account.pingPassed = true;
      }
      return memberStatuses(detected, enabled);
    },

    async getRouting() {
      const active: NonNullable<RoutingSignals['active']> = {};
      for (const ws of sessions.values()) {
        for (const t of ws.state.liveTasks) {
          if (t.status === 'running') active[t.agent] = (active[t.agent] ?? 0) + 1;
        }
      }
      const quotas = await this.getQuotas();
      return {active, remaining: Object.fromEntries(quotas.map(q => [q.id, Math.min(...q.buckets.map(b => b.remainingFraction * 100))]))};
    },

    async getQuotas(): Promise<AgentQuota[]> {
      return [
        {
          id: 'claude',
          supported: true,
          available: true,
          buckets: [
            {
              id: 'claude-5h',
              label: '5h',
              window: '5h',
              remainingFraction: 0.58,
              resetTime: new Date(Date.now() + 1000 * 60 * 60 * 2.2).toISOString(),
            },
            {
              id: 'claude-weekly',
              label: '周',
              window: 'weekly',
              remainingFraction: 0.81,
              resetTime: new Date(Date.now() + 1000 * 60 * 60 * 24 * 3).toISOString(),
            },
          ],
        },
        {
          id: 'codex',
          supported: true,
          available: true,
          buckets: [
            {
              id: 'codex-primary',
              label: '5h',
              window: '5h',
              remainingFraction: 0.64,
              resetTime: new Date(Date.now() + 2 * 60 * 60_000).toISOString(),
            },
            {
              id: 'codex-secondary',
              label: '周',
              window: 'weekly',
              remainingFraction: 0.43,
              resetTime: new Date(Date.now() + 4 * 24 * 60 * 60_000).toISOString(),
            },
          ],
        },
        {
          id: 'gemini',
          supported: true,
          available: true,
          buckets: [
            {
              id: 'gemini-5h',
              label: '5h',
              window: '5h',
              remainingFraction: 0.76,
              resetTime: new Date(Date.now() + 1000 * 60 * 60 * 4.5).toISOString(),
            },
            {
              id: 'gemini-weekly',
              label: '周',
              window: 'weekly',
              remainingFraction: 0.77,
              resetTime: new Date(Date.now() + 1000 * 60 * 60 * 24 * 6).toISOString(),
            },
          ],
        },
      ];
    },

    async listModels(): Promise<AgentModelCatalog[]> {
      return [
        {id:'dsh',models:DSH_MODELS,efforts:effortOptions('dsh'),allowCustomModel:true},
        {
          id: 'claude',
          models: [
            { id: 'opus', label: 'Opus（最强推理）' },
            { id: 'sonnet', label: 'Sonnet（均衡主力）' },
            { id: 'haiku', label: 'Haiku（快速轻量）' },
            { id: 'fable', label: 'Fable' },
          ],
          efforts: [
            { id: 'low', label: '低' },
            { id: 'medium', label: '中' },
            { id: 'high', label: '高' },
            { id: 'xhigh', label: '超高' },
            { id: 'max', label: '最大' },
          ],
          allowCustomModel: true,
        },
        {
          id: 'codex',
          models: [{ id: 'gpt-6.3-astra', label: 'gpt-6.3-astra（当前默认）' }],
          efforts: [
            { id: 'low', label: '低' },
            { id: 'medium', label: '中' },
            { id: 'high', label: '高' },
            { id: 'xhigh', label: '超高' },
          ],
          allowCustomModel: true,
        },
        {
          id: 'gemini',
          models: [
            { id: 'gemini-helium-high', label: 'Gemini Helium (High)' },
            { id: 'gemini-helium-xhigh', label: 'Gemini Helium (XHigh)' },
            { id: 'gemini-helium-medium', label: 'Gemini Helium (Medium)' },
            { id: 'gemini-helium-low', label: 'Gemini Helium (Low)' },
            { id: 'gemini-4-hydrogen-high', label: 'Gemini Hydrogen (High)' },
            { id: 'gemini-4-hydrogen-medium', label: 'Gemini Hydrogen (Medium)' },
          ],
          efforts: [
            { id: 'none', label: '关' },
            { id: 'low', label: '低' },
            { id: 'medium', label: '中' },
            { id: 'high', label: '高' },
            { id: 'xhigh', label: '超高' },
            { id: 'max', label: '最大' },
          ],
          allowCustomModel: true,
        },
      ];
    },

    async launchInstall(): Promise<ActionFeedback> {
      return { ok:false, message:'请在桌面版安装官方工具。' };
    },
    async launchLogin(): Promise<ActionFeedback> {
      return { ok:false, message:'请在桌面版登录官方账号。' };
    },

    async listConversations(dir, query) { return session(dir).conversations(query); },

    async setPermissionMode(dir, mode) {
      if (mode === 'full' && !window.confirm('开启完全访问权限的界面演示？预览模式不会操作本机。')) return;
      session(dir).setPermissionMode(mode);
    },
    async respond(dir,cid,input) {
      const ws=session(dir);
      ws.assertConversation(cid);
      ws.closeRequest(input.id,'已处理演示请求');
    },
    async direct(dir, message, cid) {
      const ws = session(dir);
      ws.assertConversation(cid);
      if (ws.state.permissionMode !== 'full') throw new Error('请先开启完全访问权限。');
      return ws.chat(message, undefined, async () => ({
        reply: '这是界面预览，没有执行命令或改动文件。', plan: null, planErrors: [], totalCostUsd: ws.state.totalCostUsd,
      }), { direct: true });
    },
    async chat(dir, message, reviseId, conversationId) {
      const ws = session(dir);
      ws.assertConversation(conversationId);
      return ws.chat(message, reviseId, async ({meeting:meetingEnabled, signal, emit:emitMeeting}): Promise<LeadTurnResponse> => {
        await sleep(500, signal);
        signal.throwIfAborted();
        const cost = 0.0082 + Math.random() * 0.012;
        const totalCostUsd = ws.state.totalCostUsd + cost;
        const lower = message.toLowerCase();

        if (message.includes('修改计划') || lower.includes('简化') || lower.includes('不要测试') || lower.includes('无障碍')) {
          return {
            reply: '已根据你的意见调整计划：移除了单独的测试任务，并在前端任务里补上键盘导航与 WCAG AA 对比度验证。确认后点「执行计划」即可开始。',
            plan: clone(DEMO_PLAN_REVISED),
            planErrors: [],
            costUsd: cost,
            totalCostUsd,
            sessionId: `mock-sess-${dir}`,
          };
        }

        if (lower.includes('?') || lower.includes('？') || lower.includes('你好') || lower.includes('介绍')) {
          return {
            reply:
              '你好，我是 Claude（当前项目的 Lead）。你可以直接告诉我你想做什么——例如「帮我做一个个人作品集首页，带 API 和双语简介」，我会先读项目文件、召集 Codex 和 Gemini 开会评审分工，再给你最终计划卡片。',
            plan: null,
            planErrors: [],
            costUsd: cost,
            totalCostUsd,
            sessionId: `mock-sess-${dir}`,
          };
        }

        const proposal = '我已看完项目上下文，初步建议把「API 接口」与「双语简介」并行交给 Codex 和 Gemini，再由 Claude Code 整合首页并补上 API 单测。先拉上团队过一遍方案。';
        if (meetingEnabled) {
          emitMeeting({
            type: 'meeting-start',
            goal: message,
            participants: ['claude', 'codex', 'gemini'],
            proposal,
          });
          const leadEntry: MeetingEntry = {
            agent: 'claude',
            role: 'Lead · 前端 / 设计与统筹',
            status: 'ok',
            message: proposal,
            durationMs: 1120,
          };
          emitMeeting({ type: 'meeting-speaker-done', entry: leadEntry });
          emitMeeting({ type: 'meeting-speaker-start', agent: 'codex', role: '后端 / 架构与测试' });
          emitMeeting({ type: 'meeting-speaker-start', agent: 'gemini', role: '文档 / 调研与文案' });

          await sleep(700, signal);
          signal.throwIfAborted();
          const codexEntry: MeetingEntry = {
            agent: 'codex',
            role: '后端 / 架构与测试',
            status: 'ok',
            message:
              '- 我负责 `api` 和 `test`，建议先在 `shared/api.ts` 固定 Zod schema 与返回类型，方便前端直接复用。\n- 风险提醒：测试与前端依赖同一份类型契约，尽量避免同时改 `package.json`。\n- 接口字段约定：`profile` 返回 `name/title/bio/links`，`projects[]` 返回 `id/title/summary/tags`。',
            durationMs: 2450,
          };
          emitMeeting({ type: 'meeting-speaker-done', entry: codexEntry });

          await sleep(550, signal);
          signal.throwIfAborted();
          const geminiEntry: MeetingEntry = {
            agent: 'gemini',
            role: '文档 / 调研与文案',
            status: 'ok',
            message:
              '- 我负责 `bio`，输出 `content/profile.md`（中英双语结构，含 Hero 标题、3 个案例摘要与 SEO Meta）。\n- 建议统一字段命名，直接与 `shared/api.ts` 对齐，方便首页渲染零返工。',
            durationMs: 1980,
          };
          emitMeeting({ type: 'meeting-speaker-done', entry: geminiEntry });

          emitMeeting({ type: 'meeting-synthesizing' });
          await sleep(600, signal);
          signal.throwIfAborted();
          const summary =
            '评审会结论：三方已对齐契约。**Codex** 负责 `shared/api.ts` 接口与单测，**Gemini** 并行产出双语 `content/profile.md`，两者完成后由 **Claude Code** 整合前端首页；并行任务文件边界已完全错开，避免合并冲突。';
          const meeting: MeetingResult = {
            goal: message,
            proposalSummary: proposal,
            entries: [leadEntry, codexEntry, geminiEntry],
            summary,
            plan: clone(DEMO_PLAN_WEBSITE),
            planErrors: [],
            totalCostUsd,
          };
          emitMeeting({ type: 'meeting-done', result: meeting });
          return {
            reply: summary,
            plan: clone(DEMO_PLAN_WEBSITE),
            planErrors: [],
            costUsd: cost,
            totalCostUsd,
            sessionId: `mock-sess-${dir}`,
            meeting,
          };
        }

        return {
          reply:
            '我已看完项目上下文，建议把「API 接口」与「双语简介」并行交给 Codex 和 Gemini，等它们完成后再由 Claude Code 整合首页，并同步补上 API 单测。你可以直接执行，或者告诉我哪里想调整。',
          plan: clone(DEMO_PLAN_WEBSITE),
          planErrors: [],
          costUsd: cost,
          totalCostUsd,
          sessionId: `mock-sess-${dir}`,
        };
      });
    },

    async workspaceAction(dir, action) { session(dir).action(action, () => {}); },

    async executePlan(dir, messageId) {
      const ws = session(dir);
      const plan = ws.pendingPlan(messageId);
      const cfg = buildConfig(dir).effective;
      let totalCostUsd = ws.state.totalCostUsd;
      const members = memberStatuses(visibleAccounts(), cfg.enabledAgents);
      return ws.execute(messageId, plan, cfg, members, async ({signal, emit, signals, overrides}): Promise<ExecuteResponse> => {
        const avail = availableAgentSet(members);
        const runId = `20261219-${String(new Date().getHours()).padStart(2, '0')}${String(new Date().getMinutes()).padStart(2, '0')}${String(new Date().getSeconds()).padStart(2, '0')}-${Math.random().toString(16).slice(2, 6)}`;
        const logDir = `~/.agent-hub/runs/${runId}`;
        const startSha = 'f3a90c12d84e77b29c452ea81f0b3c7d6e920a11';

        emit({ type: 'run-start', runId, mode: 'worktree', logDir, startSha });
        const waves = groupPlanWaves(plan);
        const preview = previewAssignments(waves, cfg, avail, signals, overrides);
        const resultsMap = new Map<string, TaskResult>();
        const logs: Record<string, string> = {};

        for (const [wIdx, wave] of waves.entries()) {
          const assigned = wave.map((task) => ({
            task,
            ...preview.get(task.id)!,
          }));
          emit({
            type: 'wave-start',
            index: wIdx,
            total: waves.length,
            tasks: assigned.map((j) => ({ id: j.task.id, title: j.task.title, agent: j.agent })),
          });

          await Promise.all(
            assigned.map(async ({ task, agent, reason }) => {
              const logKey = `${task.id}-${agent}.log`;
              if (signal.aborted) {
                const r: TaskResult = {
                  task,
                  agent,
                  assignReason: reason,
                  ok: false,
                  status: 'cancelled',
                  text: '',
                  error: '已取消',
                  durationMs: 0,
                  filesChanged: [],
                };
                resultsMap.set(task.id, r);
                emit({ type: 'task-done', result: r });
                return;
              }
              const startedAt = Date.now();
              emit({ type: 'task-start', taskId: task.id, title: task.title, agent, reason });
              const lines = [
                `[${agent}] Worktree ready: agent-hub/${runId}/${task.id}\n`,
                `[${agent}] Reading project context & dependencies (${task.dependsOn.join(', ') || 'none'})...\n`,
                `[${agent}] Executing: ${task.title}\n`,
                task.type === 'backend'
                  ? `[codex] Wrote shared/api.ts & server/routes/profile.ts\n`
                  : task.type === 'writing'
                    ? `[gemini] Drafted bilingual content/profile.md (ZH/EN)\n`
                    : task.type === 'testing'
                      ? `[codex] Running vitest: 12 passed (12)\n`
                      : `[claude] Built responsive components with light/dark tokens\n`,
                `[${agent}] Verifying acceptance criteria...\n`,
                `[${agent}] Committed changes to task branch.\n`,
              ];
              let acc = '';
              for (const line of lines) {
                await sleep(360 + Math.random() * 260, signal);
                if (signal.aborted) break;
                acc += line;
                emit({ type: 'task-output', taskId: task.id, agent, chunk: line, stream: 'stdout' });
              }
              logs[logKey] = acc;
              const filesChanged =
                task.type === 'backend'
                  ? ['shared/api.ts', 'server/routes/profile.ts']
                  : task.type === 'writing'
                    ? ['content/profile.md']
                    : task.type === 'testing'
                      ? ['test/profile.test.ts']
                      : ['src/pages/Home.tsx', 'src/components/ProjectDrawer.tsx'];

              const r: TaskResult = signal.aborted
                ? {
                    task,
                    agent,
                    assignReason: reason,
                    ok: false,
                    status: 'cancelled',
                    text: '',
                    error: '已取消',
                    durationMs: Date.now() - startedAt,
                    filesChanged: [],
                  }
                : {
                    task,
                    agent,
                    assignReason: reason,
                    ok: true,
                    status: 'done',
                    text: `做了什么：完成「${task.title}」。\n改动的文件：${filesChanged.join(', ')}\n需要注意：无`,
                    durationMs: Date.now() - startedAt,
                    filesChanged,
                  };
              resultsMap.set(task.id, r);
              emit({ type: 'task-done', result: r });
            }),
          );

          for (const { task } of assigned) {
            const r = resultsMap.get(task.id);
            if (r?.ok) {
              await sleep(160, signal);
              emit({ type: 'merge', taskId: task.id, ok: true, detail: '已合并' });
            }
          }
        }

        const ordered = plan.tasks.map((t) => resultsMap.get(t.id)!);
        const run: RunResult = {
          runId,
          mode: 'worktree',
          startSha,
          results: ordered,
          logDir,
          ok: !signal.aborted && ordered.every((r) => r.ok),
          delivery: {
            outcome: signal.aborted ? 'cancelled' : 'completed',
            published: false,
            verification: {
              status: signal.aborted ? 'cancelled' : 'unverified',
              files: ordered.flatMap(r => r.filesChanged), baseline: [], repairs: [],
              checks: [{ name: '演示模式', state: 'skipped', detail: '仅模拟任务，未写入文件或运行验收命令。' }],
            },
          },
        };
        emit({ type: 'run-done', result: run });

        let review: string | undefined;
        const reviewer: AgentId = cfg.reviewer ?? 'gemini';
        if (cfg.review !== false && !signal.aborted) {
          await sleep(320, signal);
          totalCostUsd += 0.004;
          const doneItems = ordered.filter((r) => r.ok);
          const failItems = ordered.filter((r) => !r.ok);
          review = `## 做了什么\n- 本轮已完成 ${doneItems.length}/${ordered.length} 项任务，演示模式未改动本地项目。\n\n## 分工与改动\n${ordered.map((r) => `- **${r.agent}** 完成 \`${r.task.id}\`「${r.task.title}」${r.filesChanged.length ? `，改动：${r.filesChanged.join(', ')}` : ''}`).join('\n')}\n\n## 还没做什么 / 存在的问题\n${failItems.length ? failItems.map((r) => `- \`${r.task.id}\` 未完成（${r.error ?? r.status}）`).join('\n') : '- 本轮演示任务均已完成。'}\n\n## 建议下一步\n- 在本地检查页面与接口联调效果，如需继续迭代直接告诉我下一步目标。`;
        }

        const projectName = dir.split('/').filter(Boolean).pop() ?? dir;
        runs.unshift({
          meta: {
            runId,
            cwd: dir,
            projectName,
            goal: plan.goal,
            summary: plan.summary,
            mode: 'worktree',
            startSha,
            ok: run.ok,
            totalTasks: ordered.length,
            doneTasks: ordered.filter((r) => r.ok).length,
            failedTasks: ordered.filter((r) => !r.ok).length,
            startedAt: new Date().toISOString(),
            logDir,
            hasReview: !!review,
            reviewer: review ? reviewer : undefined,
          },
          plan: clone(plan),
          result: clone(run),
          review,
          logs,
        });

        const proj = projects.find((p) => p.path === dir);
        if (proj) {
          proj.runCount += 1;
          proj.lastRunAt = new Date().toISOString();
        }

        return { run, review, reviewer: review ? reviewer : undefined, totalCostUsd };
      }, () => this.getRouting(dir));
    },

    async listRuns(filterCwd?: string): Promise<HistoricalRun[]> {
      const list = filterCwd ? runs.filter((r) => r.meta.cwd === filterCwd) : runs;
      return clone(list.map((r) => r.meta));
    },

    async getRunDetail(runId: string): Promise<HistoricalRunDetail | null> {
      const found = runs.find((r) => r.meta.runId === runId);
      return found ? clone(found) : null;
    },

    async previewFile(){throw new Error('请使用桌面版查看项目文件。');},
    async revealFile(){},
    async getConnections(){return clone(connections)},
    async saveApi(){throw new Error('请在桌面版配置自定义 API，演示页面不接收密钥。')},
    async localAction(action){
      return {models:[],status:{provider:action.provider,status:'offline',message:'请在桌面版连接本机服务。'}};
    },
    async getMemory(dir) { return clone(books.get(dir) ?? emptyBook()); },
    async changeMemory(dir, change) {
      const next = changeBook(books.get(dir) ?? emptyBook(), change, () => crypto.randomUUID());
      books.set(dir, next);
      return clone(next);
    },
    async getStorage() {
      return { totals: { logs: 0, snapshots: 0, media: 0, chats: 0, records: 0 }, candidates: [], incomplete: false };
    },
    async cleanStorage() { return { moved: 0, bytes: 0, failed: 0 }; },
    async getUsage(dir) {
      return {
        settings: usage.get(dir) ?? DEFAULT_USAGE,
        records: [],
        projects: [{ path: dir, calls: 0, reported: 0 }],
        today: 0,
      };
    },
    async saveUsage(dir, settings) { usage.set(dir, clone(settings)); },
    async saveTeam(dir, team) {
      // Match desktop JSON persistence: absent overrides must not erase inherited settings.
      if (team) teams.set(dir, clone(team));
      else teams.delete(dir);
      return buildConfig(dir);
    },
    async getConfig(projectDir?: string) {
      return buildConfig(projectDir);
    },

    async saveConfig(scope, data, projectDir) {
      if (scope === 'global') {
        globalRaw = clone(data);
      } else {
        if (!projectDir) throw new Error('请先打开项目。');
        const key = projectDir;
        projectRaws.set(key, clone(data));
        const proj = projects.find((p) => p.path === key);
        if (proj) proj.hasLocalConfig = Object.keys(data).length > 0;
      }
      return buildConfig(projectDir);
    },

    async getOpenWorkspaces() {
      return [...sessions.values()].map(ws => ws.state);
    },

    async openPath() {
      // No-op in browser preview mode.
    },

    onWorkspace(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };

  return client;
}
