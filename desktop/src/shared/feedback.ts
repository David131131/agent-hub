import { agentMeta, type AgentId } from './types.js';
import type { ArtifactFeedbackDraft } from './artifacts.js';

const names = {
  current: '当前项目',
  candidate: '待审阅候选版本',
  snapshot: '历史交付快照',
  before: '改动前版本',
  generated: '本对话生成的文件',
};
export function feedbackText({ item, text, agent }: ArtifactFeedbackDraft, agents: AgentId[], attached: boolean) {
  if (agent && !agents.includes(agent)) throw Error('所选成员已不可用，请重新选择。');
  if (!text.trim() && !attached) throw Error('请先填写修改要求。');
  const reference = !item
    ? ''
    : [
        '参考' + names[item.source] + '中的 ' + JSON.stringify(item.name),
        item.conversationId ? '来源对话 ' + item.conversationId : '',
        item.runId ? '运行 ' + item.runId : '',
        item.revision ? '版本 ' + item.revision.slice(0, 12) : '',
      ]
        .filter(Boolean)
        .join(' · ');
  return [
    text.trim(),
    reference,
    item && ['before', 'candidate', 'snapshot'].includes(item.source)
      ? '仅将该版本用作参考，修改目标是当前项目。请先核对差异，保留已有改动，不要直接更改候选目录或历史记录。'
      : '',
    item && !attached && item.source !== 'current' ? '未附原始文件。如需查看原件，请先向我确认。' : '',
    agent ? '请优先把这项修改安排给 ' + agentMeta(agent).name + '（' + agent + '），执行前让我确认分工。' : '',
  ]
    .filter(Boolean)
    .join('\n');
}
