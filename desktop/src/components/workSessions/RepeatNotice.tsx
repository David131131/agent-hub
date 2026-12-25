import { useState } from 'react';
import type { WorkSession } from '../../shared/workSessions';
import { tr } from '../../i18n/index.js';
import { Button } from '../ui/Button';
import { repeatWork } from './repeatWork';

export function RepeatNotice({session, text, hasEvidence}: {
  session: WorkSession; text: string; hasEvidence: boolean;
}) {
  const [ignored, setIgnored] = useState<string[]>([]);
  const notice = repeatWork(session, text, hasEvidence);
  if (!notice) return null;
  const id = notice.kind + ':' + notice.id;
  if (ignored.includes(id)) return null;
  return <div role="status" className="flex items-center gap-2 px-2 text-xs text-ink-secondary bg-hover rounded-lg">
    <span className="flex-1">{notice.label}</span>
    <Button size="sm" variant="ghost" className="shrink-0" onClick={() => setIgnored(prev => [...prev, id])}>
      {tr("忽略提醒")}
    </Button>
  </div>;
}
