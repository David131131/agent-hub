import { tr } from '../../i18n/index.js';
import { createContext, useContext, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Delivery } from '../../shared/types';
import { Button } from '../ui/Button';
import { appendRecovery } from '../workSessions/recovery';
import type { Inspection } from './model';

export type DraftDock = { target: Inspection; head: string; text: string; node: HTMLElement; close: () => void };
export const DraftContext = createContext<DraftDock | null>(null);

// The existing editor owns the draft. Never address a member by display name,
// send automatically or use the Lead as a fallback for a missing work session.
export function WorkDraftAction({
  sessionId,
  runId,
  head,
  draft,
  update,
  disabled,
}: {
  sessionId: string;
  runId: string;
  head?: string;
  draft: string;
  update: (text: string) => void;
  disabled: boolean;
}) {
  const slot = useContext(DraftContext);
  if (!slot || slot.target.id !== sessionId || slot.target.runId !== runId || slot.head !== head) return null;
  const next = appendRecovery(draft, slot.text);
  return createPortal(
    <Button
      size="sm"
      disabled={disabled || !next}
      onClick={() => {
        if (!next || !slot.node.isConnected) return;
        update(next);
        slot.close();
      }}
    >
      {next ? tr("带回工作草稿") : draft.trimEnd().endsWith(slot.text) ? tr("已在草稿中") : tr("请先精简草稿")}
    </Button>,
    slot.node,
  );
}

export function ContinueHere({
  target,
  delivery,
  reference,
  close,
  draftDock,
  leadDraft,
}: {
  target: Inspection;
  delivery?: Delivery;
  reference: string;
  close: () => void;
  draftDock: (slot: DraftDock | null) => void;
  leadDraft: (text: string) => void;
}) {
  const [error, warn] = useState('');
  const ref = useRef<HTMLDivElement>(null);
  const head = delivery?.comparison?.head;
  const work =
    target.kind === 'work' &&
    !target.group &&
    target.runId === target.candidateId &&
    delivery?.outcome === 'pending' &&
    !!head &&
    head === target.head;
  const source = !target.runId ? tr("当前项目") : delivery?.outcome === 'pending' ? tr("待采纳版本") : tr("历史交付");
  const text =
    tr("请继续修改。参考") +
    source +
    (head ? ' ' + head.slice(0, 10) : '') +
    (target.runId ? tr("（记录 ") + target.runId + '）' : '') +
    tr("中的") +
    reference +
    '。';
  useLayoutEffect(() => {
    if (!work || !ref.current || !head) return;
    draftDock({ target, head, text, node: ref.current, close });
    return () => draftDock(null);
  }, [draftDock, target, head, text, close, work]);
  if (work) return <div ref={ref} className="empty:hidden" />;
  if (target.kind !== 'lead') return null;
  return (
    <div>
      <Button
        size="sm"
        onClick={() => {
          try {
            leadDraft(text);
            close();
          } catch (e) {
            warn(e instanceof Error ? e.message : tr("暂时无法写入草稿。"));
          }
        }}
      >
        {tr("带回主线草稿")}
      </Button>
      {error && (
        <p className="text-err" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
