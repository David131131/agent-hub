import { useState } from 'react';
import { tr } from '../../i18n';
import type { CoordinationRecord } from '../../shared/coordination';
import { Button } from '../ui/Button';

// The plan was already in this conversation. Never reinsert tool logs,
// assistant replies, raw patches or private native thread identifiers.
export function nextGoalDraft(record: CoordinationRecord) {
  const progress = record.progress!;
  const rows = record.grant.tasks.map(({ taskId, title }, i) => {
    const task = record.tasks[i];
    const r = task?.round;
    const checks = r?.verification;
    const label = !progress.done.includes(taskId)
      ? tr('未完成')
      : task?.evidence !== 'current'
        ? tr('需核对版本')
        : r?.phase === 'published'
          ? tr('已采纳')
          : tr('候选已生成');
    const evidence =
      !r?.head || task.evidence !== 'current'
        ? ''
        : ' · ' +
          r.head.slice(0, 10) +
          ' · ' +
          (checks === 'passed' ? tr('检查通过') : checks === 'failed' ? tr('检查失败') : tr('需人工验证'));
    return i + 1 + '. ' + title + ' · ' + label + evidence;
  });
  return [
    tr('请对照原目标和当前项目，判断哪些要求仍未满足。'),
    tr('目标') + ' · ' + record.grant.goal.slice(0, 500),
    ...rows,
    tr('仅为剩余工作提出下一份计划，保留验收条件。如果已经完成，请说明依据。候选不代表已采纳，先等我确认。'),
  ].join('\n');
}

export function GoalFollowup({
  record,
  append,
  disabled,
}: {
  record: CoordinationRecord;
  append: (text: string) => void;
  disabled: boolean;
}) {
  const [added, setAdded] = useState(false);
  const [error, setError] = useState('');
  return (
    <div className="px-4 py-3 flex flex-wrap gap-2 items-center border-t border-line">
      <Button
        size="sm"
        variant="secondary"
        disabled={disabled || added}
        onClick={() => {
          try {
            append(nextGoalDraft(record));
            setAdded(true);
            setError('');
          } catch (e) {
            setError(String(e));
          }
        }}
      >
        {added ? tr('已填入主线草稿') : tr('规划下一步')}
      </Button>
      <span className="text-ink-secondary">{tr('只整理进度到草稿，发送后再由 Lead 判断。')}</span>
      {!!error && (
        <span className="text-err" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}
