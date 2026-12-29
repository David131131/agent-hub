import { tr } from '../../i18n/index.js';
import { byTask, requestStatus } from '../assistance/displayState.js';
import { controlWait, pendingRetry } from '../taskProgress.js';
import { inputKind, validateSelection } from '../../../../src/core/mediaTypes.js';
import { memberKinds, selectionIssue } from '../references/model.js';
import type { ConsultationMember, ConsultationState, ConsultationTopic } from '../../shared/consultations.js';
import type { WorkspaceState } from '../../shared/types.js';

export const textLimit = 16_000;
export const phaseLabel = {
  idle: '', get queued() { return tr("排队中"); }, get running() { return tr("回答中"); }, get stopping() { return tr("正在停止"); },
  get stopped() { return tr("已停止"); }, get failed() { return tr("咨询失败"); }, get interrupted() { return tr("已中断"); },
};
export const engineLabel = { get native() { return tr("原生 CLI"); }, get api() { return tr("云端 API"); }, get local() { return tr("本地模型"); } };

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
  const reason = uncertain ? tr("暂不能确认原成员的状态。请检查上方提示，刷新后再试。")
    : !member ? tr("原成员已移除，旧话题仅供查阅。")
    : obsolete ? tr("成员配置已变更。请另开话题，原对话不会带入。")
    : member.blocked;
  const badge = uncertain ? tr("待核对") : obsolete ? tr("旧话题") : undefined;
  return { member, obsolete, reason, badge };
}

export function workers(workspace: WorkspaceState) {
  if (workspace.activity !== 'running' && workspace.activity !== 'reviewing') return [];
  return workspace.liveTasks.filter(t => ['running', 'merging', 'queued'].includes(t.status));
}

export function memberDetail(member: ConsultationMember) {
  return [engineLabel[member.engine], member.service, member.model,
    member.continuation === 'native' ? tr("原生续接") : tr("按历史续接")].filter(Boolean).join(' · ');
}

export function checkFiles(files: Pick<File, 'name' | 'size'>[], images: boolean, member?: ConsultationMember['id']) {
  if (member) {
    const problem = selectionIssue(files, { limit: 4, member, kinds: memberKinds(images) });
    if (problem) throw Error(problem);
    return;
  }
  if (files.length > 4) throw Error(tr("每次最多添加 4 个附件。"));
  validateSelection(files, 'chat');
  for (const f of files) {
    const kind = inputKind(f.name);
    if (kind !== 'text' && !(images && kind === 'image')) {
      throw Error(images ? tr("独立咨询仅支持文本文件和图片。") : tr("这位成员仅支持文本文件。"));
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
  const project = dir.split(/[/\\]/).filter(Boolean).at(-1) || tr("当前项目");
  return tr("【独立咨询 · ") + member.name + ' · ' + (member.model || tr("模型未记录")) + tr(" · 原项目 ") + project + '】';
}

export function taskSources(workspace: WorkspaceState) {
  const requests = byTask(workspace.requests, workspace.runId, workspace.liveTasks);
  const label = {
    queued: tr("等待调度"), running: tr("执行中"), merging: tr("合并中"), done: tr("已完成"), failed: tr("失败"),
    skipped: tr("已跳过"), 'merge-failed': tr("合并失败"), cancelled: tr("已取消"), held: tr("暂缓交付"),
  };
  return workspace.liveTasks.map(t => {
    const request = requests.get(t.task.id);
    const status = request ? requestStatus(request).label : controlWait(t) ||
      (pendingRetry(t) ? tr("等待重试") : label[t.status]);
    return {
      id: 'task-' + workspace.runId + '-' + t.task.id,
      name: tr("任务 · ") + t.task.title,
      text: [tr("任务　") + t.task.title, tr("状态　") + status, tr("运行号　") + (workspace.runId || tr("未记录"))].join('\n'),
      task: true,
    };
  });
}
