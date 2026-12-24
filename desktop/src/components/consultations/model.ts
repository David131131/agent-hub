import { byTask, requestStatus } from '../assistance/displayState.js';
import { controlWait, pendingRetry } from '../taskProgress.js';
import { inputKind, validateSelection } from '../../../../src/core/mediaTypes.js';
import type { ConsultationMember, ConsultationState, ConsultationTopic } from '../../shared/consultations.js';
import type { WorkspaceState } from '../../shared/types.js';

export const textLimit = 16_000;
export const phaseLabel = {
  idle: '', queued: '排队中', running: '回答中', stopping: '正在停止',
  stopped: '已停止', failed: '咨询失败', interrupted: '已中断',
};
export const engineLabel = { native: '原生 CLI', api: '云端 API', local: '本地模型' };

export function busy(topic: ConsultationTopic) {
  return ['queued', 'running', 'stopping'].includes(topic.phase);
}

export function matches(topic: ConsultationTopic, query: string) {
  const q = query.trim().toLowerCase();
  const contains = (v?: string) => v?.toLowerCase().includes(q);
  const { member } = topic;
  return !q || contains(topic.title) || contains(member.name) || contains(member.model) ||
    contains(member.id) || topic.messages.some(m => contains(m.text));
}

export function binding(topic: ConsultationTopic, state: ConsultationState) {
  const member = state.members.find(m => m.id === topic.member.id);
  const obsolete = !member || member.fingerprint !== topic.member.fingerprint;
  const uncertain = !member && !!state.warning;
  const reason = uncertain ? '暂不能确认原成员的状态。请检查上方提示，刷新后再试。'
    : !member ? '原成员已移除，旧话题仅供查阅。'
    : obsolete ? '成员配置已变更。请另开话题，原对话不会带入。'
    : member.blocked;
  const badge = uncertain ? '待核对' : obsolete ? '旧话题' : undefined;
  return { member, obsolete, reason, badge };
}

export function workers(workspace: WorkspaceState) {
  if (workspace.activity !== 'running' && workspace.activity !== 'reviewing') return [];
  return workspace.liveTasks.filter(t => ['running', 'merging', 'queued'].includes(t.status));
}

export function memberDetail(member: ConsultationMember) {
  return [engineLabel[member.engine], member.service, member.model,
    member.continuation === 'native' ? '原生续接' : '按历史续接'].filter(Boolean).join(' · ');
}

export function checkFiles(files: Pick<File, 'name' | 'size'>[], images: boolean) {
  if (files.length > 4) throw Error('每次最多添加 4 个附件。');
  validateSelection(files, 'chat');
  for (const f of files) {
    const kind = inputKind(f.name);
    if (kind !== 'text' && !(images && kind === 'image')) {
      throw Error(images ? '独立问问仅支持文本文件和图片。' : '这位成员仅支持文本文件。');
    }
  }
}

// A project can be replaced at the same path. Only a fresh list may cross that boundary.
export function acceptState(previous: ConsultationState | undefined, next: ConsultationState,
  list: boolean, olderRequest: boolean) {
  if (!previous || previous.projectKey !== next.projectKey) return list && !olderRequest;
  return next.revision > previous.revision || (next.revision === previous.revision && !olderRequest);
}

export function attribution(member: ConsultationMember, dir: string) {
  const project = dir.split(/[/\\]/).filter(Boolean).at(-1) || '当前项目';
  return '【独立咨询 · ' + member.name + ' · ' + (member.model || '模型未记录') + ' · 原项目 ' + project + '】';
}

export function taskSources(workspace: WorkspaceState) {
  const requests = byTask(workspace.requests, workspace.runId);
  const label = {
    queued: '等待调度', running: '执行中', merging: '合并中', done: '已完成', failed: '失败',
    skipped: '已跳过', 'merge-failed': '合并失败', cancelled: '已取消', held: '暂缓交付',
  };
  return workspace.liveTasks.map(t => {
    const request = requests.get(t.task.id);
    const status = request ? requestStatus(request).label : controlWait(t) ||
      (pendingRetry(t) ? '等待重试' : label[t.status]);
    return {
      id: 'task-' + workspace.runId + '-' + t.task.id,
      name: '任务 · ' + t.task.title,
      text: ['任务　' + t.task.title, '状态　' + status, '运行号　' + (workspace.runId || '未记录')].join('\n'),
      task: true,
    };
  });
}
