import { tr } from '../i18n/index.js';
import { useEffect, useState } from 'react';
import type { WorkSessionProps, WorkState } from '../shared/workSessions';
import { Panel } from './deliverables/Panel';
import { Button } from './ui/Button';

export type Evidence = NonNullable<WorkSessionProps['evidence']>;
export function recipients(state: WorkState, runId: string, owner?:{id:string;head:string}) {
  if (owner) {
    const s = state.sessions.find(row=>row.id===owner.id);
    const round = s?.rounds.at(-1);
    if (!s || s.candidateId!==runId || round?.id!==runId || !round.canReview || !round.ended ||
        round.phase!=='pending' || !round.head || round.head!==owner.head)
      throw Error(tr("工作版本已变更，请重新打开对应候选。"));
    const member = state.members.find(m=>m.id===s.member.id && m.fingerprint===s.member.fingerprint);
    return [{id:s.id, head:round.head, projectKey:state.projectKey, runId,
      label:s.member.label+' · '+s.title,
      reason:!member?.images || !s.member.images ? tr("此成员暂不支持截图") : s.blocked || member.blocked}];
  }
  const group = state.groups?.find((g) => g.combination?.id === runId);
  const c = group?.combination;
  if (!group || !c?.head || c.stale || !c.canReview || !['pending', 'failed'].includes(c.phase))
    throw Error(tr("组合版本已变更，请重新打开对应候选。"));
  return group.ids.map((id, index) => {
    const s = state.sessions.find((item) => item.id === id);
    const member = state.members.find((m) => m.id === s?.member.id && m.fingerprint === s.member.fingerprint);
    return {
      id,
      head: c.head!,
      projectKey: state.projectKey,
      runId,
      label: (index === 0 ? 'A' : 'B') + ' · ' + (s?.member.label ?? tr("已停用")) + ' · ' + (s?.title ?? tr("未找到")),
      reason: !member?.images ? tr("此成员暂不支持截图") : s?.blocked || member.blocked,
    };
  });
}

export function WorkScreenshot({
  file,
  targets,
  close,
  choose,
}: {
  file: File;
  targets: ReturnType<typeof recipients>;
  close: () => void;
  choose: (item: Evidence) => void;
}) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    const objectURL = URL.createObjectURL(file);
    setUrl(objectURL);
    return () => URL.revokeObjectURL(objectURL);
  }, [file]);
  return (
    <Panel title={tr("把截图带回哪个工作会话？")} close={close}>
      {url && <img src={url} alt={tr("候选版本截图")} className="w-full max-h-[30vh] object-contain rounded-lg bg-hover" />}
      <p className="text-xs text-ink-secondary">
        {targets.length===1?tr("工作版本"):tr("组合版本")} {targets[0].head.slice(0, 10)}{tr(" · 暂存在所选成员的草稿，执行前仍需确认。切换项目或主对话会清除暂存截图。")}
      </p>
      {targets.map(({ label, reason, ...target }) => (
        <Button key={target.id} disabled={!!reason} onClick={() => choose({ ...target, file })}>
          <span className="truncate">
            {label}
            {reason && ' · ' + reason}
          </span>
        </Button>
      ))}
    </Panel>
  );
}
