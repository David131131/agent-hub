import { tr } from '../i18n/index.js';
import { activityLabel, type ToolAction } from '../../../src/core/toolProgress.js';
import type { IsolationMode, LiveTaskRecord } from '../shared/types.js';
import { dependency, requestStatus, type Card } from './assistance/displayState.js';

// Match the desktop silence monitor. A quiet tool may still be working.
export const quietAfterMs = 5 * 60_000;

const tools = new Set<string>(['更新文件', '应用改动']);
const actions: ToolAction[] = [
  'gitStatus', 'gitDiff', 'runTest', 'typecheck', 'build',
  'read', 'searchCode', 'search', 'find', 'write', 'modify', 'command', 'edit', 'call', 'fetch', 'web', 'plan', 'tool',
];
for (const action of actions) {
  const label = activityLabel(action);
  if (label) tools.add(label);
}

export function taskControl(record: LiveTaskRecord) {
  return record.control;
}

export function controlWait(record: LiveTaskRecord) {
  if (!['queued', 'running', 'merging'].includes(record.status)) return;
  const control = taskControl(record);
  if (!control || control.phase === 'running' || control.phase === 'disabled') return;
  return { pausing: tr("暂停中"), paused: tr("已暂停"), blocked: tr("受阻"), stopping: tr("停止中") }[control.phase];
}

export function pendingRetry(record: LiveTaskRecord) {
  const retry = record.retries?.at(-1);
  return record.status === 'running' && retry?.started === false ? retry : undefined;
}

export function isWaiting(record: LiveTaskRecord) {
  return !!(controlWait(record) || pendingRetry(record));
}

export function latestActivity(record: LiveTaskRecord) {
  const step = record.steps?.at(-1)?.time;
  if (step === undefined) return record.lastOutputAt;
  return Math.max(record.lastOutputAt ?? step, step);
}

export function silentFor(record: LiveTaskRecord, now: number, waiting = false) {
  if (waiting || record.status !== 'running' || isWaiting(record)) return;
  const latest = latestActivity(record) ?? record.startedAt;
  if (latest === undefined) return;
  return Math.max(0, now - Math.max(record.startedAt ?? latest, latest));
}

export function waitingFor(
  record: LiveTaskRecord,
  tasks: LiveTaskRecord[],
  requests: Map<string, Card>,
  mode: IsolationMode | null,
  running: boolean,
) {
  const request = requests.get(record.task.id);
  if (request) return requestStatus(request).label;
  const phase = controlWait(record);
  if (phase) return [phase, taskControl(record)?.reason].filter(Boolean).join(' · ');
  const retry = pendingRetry(record);
  if (retry) return retry.reason + tr(" · 等待第 ") + retry.number + tr(" 次重试");
  if (!running || record.status !== 'queued') return;
  const deps = dependency(record, tasks);
  if (deps) return deps;
  const worker = tasks.find(t => t.status === 'running' && !requests.has(t.task.id) && !isWaiting(t));
  if (mode === 'in-place' && worker) return tr("原目录串行，等待 ") + worker.task.id + tr(" 结束");
  if (tasks.some(t => t.status === 'merging' && t.waveIndex < record.waveIndex)) return tr("等待上一批合并");
  if (worker && worker.waveIndex < record.waveIndex) return tr("等待前一批结束");
  return tr("等待调度");
}

export function activityDetails(record: LiveTaskRecord) {
  const steps = record.steps ?? [];
  const toolSteps = steps.filter(step => tools.has(step.label));
  const live = record.status === 'running';
  // Watch events are hints. The final diff supersedes them even when it is empty.
  const files = live
    ? [...new Set([...steps.slice().reverse().flatMap(step => step.files ?? []), ...record.filesChanged])]
    : record.filesChanged;
  return { steps, toolSteps, files, live, latest: steps.at(-1) };
}

export function diagnostic(record: LiveTaskRecord) {
  const issue = taskControl(record)?.issue;
  if (issue) return issue.title;
  if (record.status === 'held') return tr("交付暂缓，请核对候选改动和保留分支。");
  if (record.status === 'merge-failed' || record.mergeOk === false) return tr("合并未通过，请核对冲突和任务日志。");
  if (record.check?.state === 'failed') return tr("任务检查未通过，请查看检查记录。");
  if (record.status === 'failed') {
    const error = record.error ?? '';
    if (/超时|timed? ?out/i.test(error)) return tr("执行超时，请查看最后一次工具活动。");
    if (/限流|额度|rate limit|quota/i.test(error)) return tr("服务额度或限流异常，请检查账号。");
    if (/未登录|认证失败|unauthorized/i.test(error)) return tr("登录或认证失败，请检查账号连接。");
    return tr("任务执行失败，请打开日志查看原因。");
  }
}
