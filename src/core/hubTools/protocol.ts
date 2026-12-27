import { z } from 'zod/v4';

export interface ToolSessionOptions {
  cwd: string;
  signal: AbortSignal;
  approve?: (request: { title: string; detail: string; cwd: string }) => Promise<boolean>;
  mode: 'ask' | 'auto' | 'full';
}
export type Call = { name: string; arguments: unknown };
export type Result = { ok: boolean; output: string; denied?: boolean; checkCompleted?: true };

const path = z.string().min(1).max(768).describe('项目相对路径，使用 / 分隔。');
const line = z.number().int().min(1).max(1048576);
const directory = path.optional().describe('目录相对路径。省略或 . 表示项目根目录。');
const content = z.string().max(32768);
const definitions = {
  list_files: [
    '列出一层可访问的文件与目录。按名称排序，offset 从 0 开始，默认最多 80 项。',
    z.strictObject({
      path: directory,
      offset: z.number().int().min(0).max(4096).optional(),
      limit: z.number().int().min(1).max(150).optional(),
    }),
  ],
  read_file: [
    '按行读取 UTF-8 文件，行号从 1 开始，含结束行，每次最多 200 行。编辑前先读取。',
    z.strictObject({ path, startLine: line.optional(), endLine: line.optional() }),
  ],
  search_files: [
    '按字面文本递归搜索目录或单个文件。默认忽略大小写，返回文件名、行号和匹配片段。',
    z.strictObject({ query: z.string().min(1).max(160), path: path.optional(), caseSensitive: z.boolean().optional() }),
  ],
  create_file: ['新建 UTF-8 文件，按需创建父目录。不会覆盖已有文件。', z.strictObject({ path, content })],
  edit_file: [
    '精确替换最近读取的文件中唯一一处 oldText，保留缩进，不要包含显示行号。文件有变化请重读。',
    z.strictObject({ path, oldText: content.min(1), newText: content }),
  ],
  git_status: ['查看当前 Git 仓库中可访问文件的暂存、未暂存和未跟踪状态。', z.strictObject({})],
  git_diff: [
    '查看文本文件差异。默认比较工作区与暂存区，staged 为 true 时查看已暂存差异。',
    z.strictObject({ path: path.optional(), staged: z.boolean().optional() }),
  ],
  run_check: [
    '仅在用户本次明确批准后，运行标准项目测试、类型检查或构建。只接受固定任务名。',
    z.strictObject({ task: z.enum(['test', 'typecheck', 'build']) }),
  ],
} as const;

export type Name = keyof typeof definitions;
export type Request = { [K in Name]: { name: K; args: z.infer<(typeof definitions)[K][1]> } }[Name];

// Generate public declarations from the very same strict validators used at dispatch.
export const hubTools: readonly { name: string; description: string; parameters: Record<string, unknown> }[] =
  Object.entries(definitions).map(([name, [description, validator]]) => {
    const { $schema, ...parameters } = z.toJSONSchema(validator, { target: 'draft-7', io: 'input' });
    return { name, description, parameters };
  });

export function parseCall(call: Call): Request | undefined {
  if (!call || typeof call.name !== 'string' || !Object.hasOwn(definitions, call.name)) return;
  const args = call.arguments;
  if (
    !args ||
    typeof args !== 'object' ||
    Array.isArray(args) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(args))
  )
    return;
  const name = call.name as Name;
  const parsed = definitions[name][1].safeParse(args);
  if (!parsed.success || Buffer.byteLength(JSON.stringify(args)) > 32 * 1024) return;
  return { name, args: parsed.data } as Request;
}
