import { useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown, LifeBuoy, ShieldCheck } from 'lucide-react';
import { tr } from '../../i18n';
import type { CommunityClient } from '../../shared/community';
import { Feedback } from './Feedback';
import { LocalData } from './LocalData';

export function CommunitySettings({client}:{client:CommunityClient}) {
  if (!client.communityOpen && !client.communityInfo && !client.communityStorage) return null;
  return <section data-community="" className="surface-card app-no-drag rounded-2xl divide-y divide-line/60 text-ink">
    {(client.communityOpen || client.communityInfo) && <Section key="feedback" client={client}/>}
    <Section key="privacy" client={client} privacy/>
  </section>;
}

function Section({client,privacy}:{client:CommunityClient;privacy?:boolean}) {
  const [open,toggle]=useState(false);
  const ref=useRef<HTMLDetailsElement>(null);
  // Invalidate pending responses and edited text if the host is replaced.
  useLayoutEffect(()=>{
    if (ref.current) ref.current.open=false;
    toggle(false);
  },[client]);
  const Icon=privacy ? ShieldCheck : LifeBuoy;
  return <details ref={ref} className="group/community" onToggle={e=>toggle(e.currentTarget.open)}>
    <summary className="cursor-pointer list-none flex items-center gap-3 p-4 hover:bg-hover rounded-xl">
      <Icon size={16} className="text-ink-secondary shrink-0"/>
      <span className="font-medium text-[13.5px]">
        {privacy ? tr("隐私与数据") : tr("帮助与反馈")}
      </span>
      <ChevronDown size={15} className="ml-auto shrink-0 text-ink-muted group-open/community:rotate-180"/>
    </summary>
    {open && <div className="space-y-3 px-4 pb-4 text-xs text-ink-secondary leading-relaxed [overflow-wrap:anywhere]">
      {privacy ? <LocalData client={client}/> : <Feedback client={client}/>}
    </div>}
  </details>;
}
