import { join } from 'node:path';
import { executable, invoke } from './process.js';
import { bounded, conflict, masked, ToolError } from './safety.js';
import type { Workspace } from './workspace.js';
import type { Request } from './protocol.js';

type Task = Extract<Request, { name: 'run_check' }>['args']['task'];
const unsupported = () =>
  new ToolError('只支持标准 node --test、vitest run、tsc 和 vite build。不会执行自定义脚本或安装依赖。');

export function checkPlan(ws: Workspace, task: Task) {
  const exe = executable(ws.root, 'node');
  const manifest = ws.info('package.json') ? ws.read('package.json') : undefined;
  let script: unknown;
  try {
    script = manifest ? JSON.parse(manifest.text)?.scripts?.[task] : undefined;
  } catch {
    throw new ToolError('package.json 格式无效。');
  }
  // Recognize known script shapes, never forward script text or lifecycle hooks.
  const cmd = typeof script === 'string' ? script.trim() : script;
  const base = { exe, manifest: manifest?.stamp };
  if (task === 'test' && (cmd === 'node --test' || cmd === undefined))
    return { ...base, args: ['--test'], label: 'node --test', runner: undefined };
  function local(path: Parameters<Workspace['runner']>[0], args: string[]) {
    return {
      ...base,
      runner: ws.runner(path),
      args: [join(ws.root, path), ...args],
      label: ['node', path, ...args].join(' '),
    };
  }
  if (task === 'test' && (cmd === 'vitest run' || cmd === 'vitest'))
    return local('node_modules/vitest/vitest.mjs', ['run']);
  if (task === 'typecheck' && cmd === 'tsc --noEmit') return local('node_modules/typescript/bin/tsc', ['--noEmit']);
  if (task === 'build') {
    if (cmd === 'vite build') return local('node_modules/vite/bin/vite.js', ['build']);
    if (cmd === 'tsc') return local('node_modules/typescript/bin/tsc', []);
    if (cmd === 'tsc -p tsconfig.build.json') {
      if (!ws.info('tsconfig.build.json')?.isFile()) throw unsupported();
      return local('node_modules/typescript/bin/tsc', ['-p', 'tsconfig.build.json']);
    }
  }
  throw unsupported();
}

export async function runCheck(ws: Workspace, task: Task, plan: ReturnType<typeof checkPlan>) {
  const result = await invoke(ws, plan.exe, plan.args, 90_000, () => {
    if (JSON.stringify(checkPlan(ws, task)) !== JSON.stringify(plan)) throw conflict();
  });
  const text = masked([result.stdout, result.stderr].filter(Boolean).join('\n')).replaceAll(ws.root, '<项目>');
  const summary = plan.label + ' · 退出码 ' + (result.code ?? '未知') + (result.truncated ? '（部分输出已截断）' : '');
  const empty = plan.label === 'node --test' && result.code === 0 && /^(?:#|ℹ)\s+tests\s+0\s*$/im.test(result.stdout);
  return {
    ok: result.code === 0 && !empty,
    ...(typeof result.code === 'number' ? {checkCompleted: true as const} : {}),
    output: bounded(summary + (empty ? ' · 未发现测试，未完成验证。' : '') + '\n' + text),
  };
}
