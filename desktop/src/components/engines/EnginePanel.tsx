import { tr } from '../../i18n/index.js';
import { LoaderCircle, ShieldCheck } from 'lucide-react';
import { agentMeta, supportsRole, type AgentId, type TeamSettings } from '../../shared/types';
import { Button } from '../ui/Button';
import { AgentDot } from '../ui/Icons';
import { engineAction, memberEngine, type EngineMap } from './model';

export function EngineBadge({ id, engines }: { id: AgentId; engines: EngineMap }) {
  const { kind, reason } = memberEngine(id, engines);
  const label = kind === 'native' ? (supportsRole(id, 'worker') ? tr("原生") : tr("原生 · 只读"))
    : kind === 'reserved' ? tr("厂商 · 只读") : kind === 'hub' ? tr("Hub · 隔离") : tr("只读");
  return <span title={reason} className={'shrink-0 rounded-md px-1.5 py-0.5 text-[10.5px] font-normal ' +
    (kind === 'hub' ? 'bg-activity-soft text-activity' : 'bg-hover text-ink-secondary')}>{label}</span>;
}

export function EnginePanel({ engines, saved, enabled, pending, dirty, change }: {
  engines: EngineMap;
  saved: TeamSettings;
  enabled: AgentId[];
  pending?: { id: AgentId; enabling: boolean };
  dirty: boolean;
  change: (id: AgentId) => void;
}) {
  const members = enabled.filter(id => engineAction(id, saved, engines));
  if (!members.length) return null;
  return (
    <section aria-label={tr("Hub 引擎")} className="rounded-xl border border-line px-3">
      <div className="py-2.5">
        <h3 className="flex items-center gap-1.5 font-medium">
          <ShieldCheck size={15} className="text-activity"/>{tr("Hub 引擎")}
          <span className="ml-auto text-[11px] text-ink-muted font-normal">{tr("仅限隔离任务")}</span>
        </h3>
        <p className="mt-1 text-[11.5px] leading-[18px] text-ink-secondary">
          {tr("请先确认模型没有官方 Agent。系统确认权限并通过工具测试后立即启用。云端模型会收到任务所需的文件内容。")}
        </p>
        {dirty && <p role="status" className="text-xs mt-1.5 text-warn">{tr("团队有未保存的更改，保存后可调整引擎。")}</p>}
      </div>
      {members.map(id => {
        const { model, reason, kind } = memberEngine(id, engines);
        const name = agentMeta(id).name;
        const enabling = kind === 'candidate';
        const waiting = pending?.id === id;
        const action = waiting ? (pending.enabling ? tr("验证中…") : tr("撤销中…")) : enabling ? tr("验证并启用") : tr("撤销");
        return (
          <div key={id} className="border-t border-line py-2 flex gap-3 items-center">
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-1.5">
                <AgentDot agent={id}/>
                <span className="font-medium truncate" title={name}>{name}</span>
                <span className={'text-[11px] shrink-0 ' + (enabling ? 'text-ink-muted' : 'text-ok')}>
                  {enabling ? tr("当前只读") : tr("已启用")}
                </span>
              </div>
              {model && <p title={model} className="truncate pl-3.5 text-[11px] mt-0.5 text-ink-secondary">{model}</p>}
              {reason && <p title={reason} className="pl-3.5 text-[11px] mt-0.5 text-ink-muted break-all line-clamp-2">{reason}</p>}
            </div>
            <Button type="button" size="sm" aria-label={action + tr(" Hub 引擎 · ") + name}
              variant={enabling ? 'secondary' : 'ghost'} className="shrink-0"
              disabled={dirty || !!pending} onClick={() => change(id)}>
              {waiting && <LoaderCircle size={13} className="motion-safe:animate-spin"/>}
              {action}
            </Button>
          </div>
        );
      })}
    </section>
  );
}
