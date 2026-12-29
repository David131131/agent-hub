import { tr } from '../i18n/index.js';
import { useEffect, useRef, useState } from 'react';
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
      member:s.member.id, fingerprint:s.member.fingerprint,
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
      member:s?.member.id, fingerprint:s?.member.fingerprint,
      projectKey: state.projectKey,
      runId,
      label: (index === 0 ? 'A' : 'B') + ' · ' + (s?.member.label ?? tr("已停用")) + ' · ' + (s?.title ?? tr("未找到")),
      reason: !member?.images ? tr("此成员暂不支持截图") : s?.blocked || member.blocked,
    };
  });
}

export function confirmRecipient(state: WorkState, selection: Evidence, before:ReturnType<typeof recipients>) {
  const expected=before.find(t=>t.id===selection.id);
  const current=recipients(state, selection.runId, before.length===1 ? selection : undefined)
    .find(t=>t.id===selection.id);
  if (!expected || expected.reason || !current || current.reason || current.projectKey!==selection.projectKey ||
      expected.projectKey!==selection.projectKey || current.head!==selection.head || expected.head!==selection.head ||
      expected.runId!==selection.runId || !current.fingerprint || current.fingerprint!==expected.fingerprint ||
      current.member!==expected.member) throw Error(tr("工作会话或版本已变化，请重新预览。"));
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
  choose: (item: Evidence) => void | Promise<void>;
}) {
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error,fail]=useState('');
  const lock=useRef(false);
  async function accept(item:Evidence) {
    if (lock.current) return;
    lock.current=true;
    setBusy(true);
    fail('');
    try { await choose(item); }
    catch(err) { fail(err instanceof Error ? err.message : tr("工作会话或版本已变化，请重新预览。")); }
    finally {lock.current=false;setBusy(false);}
  }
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
      {error && <p role="alert" className="text-sm text-err">{error}</p>}
      {targets.map(({ label, reason, id, head, projectKey, runId }) => (
        <Button key={id} disabled={!!reason || busy} onClick={() => void accept({ id, head, projectKey, runId, file })}>
          <span className="truncate">
            {label}
            {reason && ' · ' + reason}
          </span>
        </Button>
      ))}
    </Panel>
  );
}
