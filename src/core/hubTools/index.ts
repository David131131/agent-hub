import { checkPlan, runCheck } from './checks.js';
import { listFiles, readFile, searchFiles } from './files.js';
import { gitRead } from './git.js';
import { parseCall, type ToolSessionOptions, type Call, type Request, type Result } from './protocol.js';
import { bounded, masked, ToolError } from './safety.js';
import { Workspace } from './workspace.js';

export { hubTools } from './protocol.js';
export type { ToolSessionOptions };

const denied = (output = '未获得本次操作的明确批准，未执行。'): Result => ({ ok: false, denied: true, output });
const cancel = (): Result => ({ ok: false, output: '本次操作已取消。' });
const title = {
  list_files: '列出项目文件',
  read_file: '读取项目文件',
  search_files: '搜索项目文本',
  create_file: '新建项目文件',
  edit_file: '精确编辑项目文件',
  git_status: '查看 Git 状态',
  git_diff: '查看 Git 差异',
  run_check: '运行本地项目检查',
};

function detail(request: Request, plan?: ReturnType<typeof checkPlan>) {
  const path = 'path' in request.args ? JSON.stringify(masked(request.args.path ?? '.')) : '';
  const preview = (text: string) => bounded(masked(text), 900);
  switch (request.name) {
    case 'list_files':
      return '目录 ' + path;
    case 'read_file':
      return path + ' · 第 ' + (request.args.startLine ?? 1) + ' 行起，最多 200 行';
    case 'search_files':
      return '范围 ' + path + '\n查找 ' + JSON.stringify(preview(request.args.query));
    case 'create_file':
      return path + ' · ' + Buffer.byteLength(request.args.content) + ' 字节\n' + preview(request.args.content);
    case 'edit_file':
      return path + '\n原文\n' + preview(request.args.oldText) + '\n替换为\n' + preview(request.args.newText);
    case 'git_status':
      return 'git status · 仅查看当前仓库状态，不提交改动。';
    case 'git_diff':
      return 'git diff ' + (request.args.staged ? '--cached ' : '') + (path || '全部可访问文件');
    case 'run_check':
      return [
        plan!.label,
        '运行程序 ' + plan!.exe,
        '将以当前用户身份执行项目中的代码。它可以修改文件、读取本机数据或访问网络，仅在信任该项目时批准。本次授权不会沿用。',
      ].join('\n');
  }
}

// Approval is a runtime capability only. A late answer must never resume a
// cancelled call, even if the caller's UI has not closed its prompt yet.
async function permission(
  approve: NonNullable<ToolSessionOptions['approve']>,
  request: Parameters<NonNullable<ToolSessionOptions['approve']>>[0],
  signal: AbortSignal,
) {
  if (signal.aborted) return false;
  let finish!: () => void;
  const cancelled = new Promise<false>((resolve) => {
    finish = () => resolve(false);
  });
  signal.addEventListener('abort', finish, { once: true });
  const timer = setTimeout(finish, 120_000);
  timer.unref();
  try {
    return (await Promise.race([approve(request), cancelled])) === true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', finish);
  }
}

export function createToolSession({ cwd, mode, signal, approve }: ToolSessionOptions) {
  const ws = new Workspace(cwd, signal);
  let busy = false;
  async function execute(call: Call): Promise<Result> {
    if (signal.aborted) return cancel();
    if (busy) return { ok: false, output: '前一个工具仍在执行，请按顺序调用。' };
    busy = true;
    try {
      if (!['ask', 'auto', 'full'].includes(mode)) return denied('权限设置无效，未执行。');
      const request = parseCall(call);
      if (!request)
        return { ok: false, output: '不支持该工具或参数不符合声明。请核对字段，完整 JSON 须在 32 KiB 以内。' };
      const command = request.name === 'run_check' || request.name === 'git_status' || request.name === 'git_diff';
      const needsApproval = mode === 'ask' || command;
      if (needsApproval && typeof approve !== 'function') return denied();
      ws.guard();
      const plan = request.name === 'run_check' ? checkPlan(ws, request.args.task) : undefined;
      if (needsApproval) {
        const allowed = await permission(
          approve!,
          { title: title[request.name], detail: detail(request, plan), cwd: ws.root },
          signal,
        );
        if (signal.aborted) return cancel();
        if (!allowed) return denied();
        ws.guard();
      }
      let output: string;
      switch (request.name) {
        case 'list_files':
          output = await listFiles(ws, request.args);
          break;
        case 'read_file':
          output = readFile(ws, request.args);
          break;
        case 'search_files':
          output = await searchFiles(ws, request.args);
          break;
        case 'create_file':
          ws.create(request.args.path, request.args.content);
          output = '文件已新建。';
          break;
        case 'edit_file':
          ws.edit(request.args.path, request.args.oldText, request.args.newText);
          output = '已精确替换 1 处。';
          break;
        case 'git_status':
        case 'git_diff':
          output = await gitRead(ws, request);
          break;
        case 'run_check':
          return await runCheck(ws, request.args.task, plan!);
      }
      ws.guard();
      return { ok: true, output: bounded(output) };
    } catch (error) {
      if (signal.aborted) return cancel();
      return {
        ok: false,
        output: error instanceof ToolError ? error.message : '操作失败，请核对项目身份、访问权限和文件状态。',
      };
    } finally {
      busy = false;
    }
  }
  return { execute };
}
