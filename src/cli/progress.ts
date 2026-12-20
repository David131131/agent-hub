import { isAgentId } from '../core/registry.js';
import { closeSync, existsSync, lstatSync, openSync, readdirSync, readFileSync, readSync } from 'node:fs';
import { basename, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { hubHome } from '../core/config.js';
import type { Checkpoint } from '../core/recovery.js';
import type { Plan } from '../core/types.js';
import type { TaskStatus } from '../core/executor.js';

const idPattern = /^\d{8}-\d{6}-[a-f0-9]+$/;
const statusNames: Record<TaskStatus, string> = {
  done: '已完成',
  failed: '失败',
  'merge-failed': '合并失败',
  held: '待处理',
  skipped: '跳过',
  cancelled: '已取消',
};
const safe = (text: string) => text.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').slice(0, 96);
function alive(pid: number) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return undefined;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ESRCH' ? false : undefined;
  }
}

// Older releases checkpoint a whole batch at once. A final log marker is only evidence
// of an agent response, never proof that the task passed or its changes were merged.
function logEvidence(dir: string, file: string, taskId:string) {
  const path = join(dir, file);
  const stat = lstatSync(path);
  if (!stat.isFile()) return;
  const fd = openSync(path, 'r');
  try {
    const buf = Buffer.alloc(65536 + 384);
    // The filename keeps the first agent's name even after a handoff. Scan
    // bounded chunks, retaining enough raw bytes to join a split marker.
    let agent = file.slice(taskId.length + 1, -4);
    let reported = false;
    let offset = 0;
    let carry = 0;
    while (offset < stat.size) {
      const n = readSync(fd, buf, carry, Math.min(65536, stat.size - offset), offset);
      if (!n) break;
      offset += n;
      const text = buf.toString('utf8', 0, carry + n);
      const markers = /\n## (?:Handoff: \S+ → (\S+)|开始重试|Final message \(\S+\))/g;
      for (const match of text.matchAll(markers)) {
        if (isAgentId(match[1])) agent = match[1];
        reported = match[0].startsWith('\n## Final message');
      }
      if (offset < stat.size) carry = buf.copy(buf, 0, Math.max(0, carry + n - 384), carry + n);
    }
    return { reported, agent, updated: stat.mtimeMs };
  } finally {
    closeSync(fd);
  }
}

export function readProgress(id?: string) {
  const root = join(hubHome(), 'runs');
  const runId =
    id ??
    (existsSync(root)
      ? readdirSync(root)
          .filter((v) => idPattern.test(v) && existsSync(join(root, v, 'plan.json')))
          .sort()
          .at(-1)
      : undefined);
  if (!runId || !idPattern.test(runId) || !existsSync(join(root, runId, 'plan.json')))
    throw new Error('找不到运行记录，请检查运行编号。');
  const dir = join(root, runId);
  const { cwd, plan } = JSON.parse(readFileSync(join(dir, 'plan.json'), 'utf8')) as { cwd: string; plan: Plan };
  const done = existsSync(join(dir, 'result.json'));
  const record = join(dir, done ? 'result.json' : 'checkpoint.json');
  const data: Checkpoint | undefined = existsSync(record) ? JSON.parse(readFileSync(record, 'utf8')) : undefined;
  if (data?.runId !== undefined && data.runId !== runId) throw new Error('运行编号与记录不符。');
  const live = done ? false : data ? alive(data.pid) : undefined;
  const files = readdirSync(dir);
  const tasks = (data?.effectivePlan ?? plan).tasks.map((task) => {
    const result = data?.results.find((r) => r.task.id === task.id);
    const filename = files.find((file) =>
      file.startsWith(task.id+'-') && file.endsWith('.log') && isAgentId(file.slice(task.id.length+1,-4)),
    );
    const log = !result && filename ? logEvidence(dir, filename,task.id) : undefined;
    const state = result
      ? statusNames[result.status]
      : done
        ? '未记录'
        : live === false
          ? '中断'
          : log?.reported
            ? '已返回，待确认'
            : log
              ? '已启动，等待结果'
              : '等待';
    return {
      id: safe(task.id),
      title: safe(task.title),
      agent: safe(result?.agent ?? log?.agent ?? ''),
      updated: log?.updated,
      state,
    };
  });
  const phase = done
    ? data?.ok
      ? '执行完成'
      : '执行结束，请检查验收报告'
    : live === false
      ? '执行进程已退出，未发现最终报告'
      : [live ? '进程存在' : '进程状态待确认', data?.phase ?? '正在初始化'].join(' · ');
  return {
    runId,
    project: safe(basename(cwd)),
    phase: safe(phase),
    mode: data?.mode,
    tasks,
    finished: done || live === false,
  };
}

export async function printProgress(id: string | undefined, watch: boolean) {
  let previous = '';
  for (;;) {
    const state = readProgress(id);
    id = state.runId;
    const text = [
      `${state.project} · ${id} · ${state.mode === 'in-place' ? '原目录串行' : state.mode === 'snapshot' ? '快照并行' : state.mode === 'worktree' ? '独立工作区' : '准备中'}`,
      state.phase,
      ...state.tasks.map(
        (t) =>
          `${t.id}  ${t.state}  ${t.agent ?? ''}  ${t.title}` +
          (t.updated ? `  · 日志更新 ${new Date(t.updated).toLocaleTimeString()}` : ''),
      ),
    ].join('\n');
    if (watch && process.stdout.isTTY) {
      console.log(
        '\x1b[2J\x1b[H' + text + '\n\n' + new Date().toLocaleTimeString() + ' · 每 3 秒刷新，Ctrl+C 只退出查看',
      );
    } else if (text !== previous) console.log(text);
    if (!watch || state.finished) return;
    previous = text;
    await delay(3000);
  }
}
