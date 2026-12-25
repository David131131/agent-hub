import { BriefcaseBusiness, History, LockKeyhole, MessagesSquare } from 'lucide-react';
import type { QuickItem } from './index';

type Props=Pick<QuickItem,'kind'|'title'|'member'|'status'|'live'>;
export function SessionLabel({kind,title,member,status,live}:Props) {
  const past=kind==='lead' && member==='历史主线';
  const Icon=past ? History : kind==='lead' ? MessagesSquare : kind==='work' ? BriefcaseBusiness : LockKeyhole;
  const role=kind==='consult' ? '只读' : kind==='work' ? '修改' : past ? '' : '负责';
  const attention=/等你|待|失败|中断|受阻/.test(status);
  return <>
    <Icon size={12} aria-hidden className="text-ink-muted shrink-0"/>
    <span className="min-w-0 flex-1 text-left">
      <span className="truncate block font-medium leading-4">{title}</span>
      <span className="flex items-center gap-1 text-[10.5px] leading-4 text-ink-muted">
        <span className="truncate">{member}</span>
        {role && <span className="shrink-0">{role}</span>}
        {status && <span className={'truncate shrink-0 max-w-[50%] '+(attention?'text-warn':live?'text-activity':'')}>
          {status}
        </span>}
      </span>
    </span>
  </>;
}
