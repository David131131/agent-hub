import { tr } from '../i18n/index.js';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import type { CoordinationProps } from '../shared/coordination';
import type { ConsultationClient, ConsultationMember } from '../shared/consultations';
import type { ChatMessage } from '../shared/types';
import { schedule } from '../../../src/core/scheduling';
import { CoordinationCard } from './coordination';

type Host = Omit<CoordinationProps, 'messageId' | 'plan' | 'coordinationId' | 'onBack' | 'reviewers'> & {
  roster?: ConsultationClient;
  resultVersion: number;
  locate: (id: string) => void;
};
export const CoordinationContext = createContext<Host | undefined>(undefined);

function OpenPlan({ host, message, onBack, refreshRequest }: { refreshRequest?: number; host: Host; message: ChatMessage; onBack: () => void }) {
  const [reviewers, setReviewers] = useState<ConsultationMember[]>([]);
  const { roster, dir } = host;
  useEffect(() => {
    let active = true;
    if (roster)
      void roster.consultations(dir, { type: 'list' }).then(
        (s) => {
          if (active) setReviewers(s.members);
        },
        () => {
          if (active) setReviewers([]);
        },
      );
    return () => {
      active = false;
    };
  }, [dir, roster]);
  return (
    <CoordinationCard
      key={message.coordinationId ? host.resultVersion : 'plan'}
      {...host}
      refreshRequest={refreshRequest}
      messageId={message.id}
      plan={{...message.plan!, tasks:schedule(message.plan!,true).waves.flat()}}
      coordinationId={message.coordinationId}
      reviewers={reviewers}
      repairDrafts={message.repairDrafts}
      onBack={onBack}
    />
  );
}

export function LeadPlan({ message, children, refreshRequest }: { refreshRequest?: number; message: ChatMessage; children: (open?: () => void) => ReactNode }) {
  const host = useContext(CoordinationContext);
  const [open, setOpen] = useState(false);
  const pending = !message.planDecision || message.planDecision === 'pending';
  if (!message.plan) return null;
  if (message.coordinationId && !host)
    return <p className="text-xs text-ink-muted">{tr("这项计划已委托，请在原桌面项目查看。")}</p>;
  if (!host || (!pending && !message.coordinationId)) return children();
  if (message.plan.tasks.length > 2)
    return (
      <>
        {children()}
        <p className="mt-2 text-xs text-ink-muted">
          {tr("这份计划有多项分工，将沿用批量执行。Lead 工作会话支持一至两项任务。")}
        </p>
      </>
    );
  if (open || message.coordinationId) return <OpenPlan refreshRequest={refreshRequest} host={host} message={message} onBack={() => setOpen(false)} />;
  return children(() => setOpen(true));
}
