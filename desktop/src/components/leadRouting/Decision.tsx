import { useRef, useState } from 'react';
import { ArrowRight, ChevronRight, CornerUpLeft } from 'lucide-react';
import { tr } from '../../i18n';
import type { GoalUsage } from '../../shared/coordination';
import type { LeadRoute } from '../../shared/leadRouting';
import { agentDisplay } from '../../shared/routing';
import { AgentDot } from '../ui/Icons';
import { Button } from '../ui/Button';
import { RequestUsage } from '../strategy/RequestUsage';

type Restore = () => void | Promise<void>;

function RestoreButton({ onRestore, disabled }: { onRestore: Restore; disabled?: boolean }) {
  const lock = useRef(false);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  async function restore() {
    if (disabled || lock.current) return;
    lock.current = true;
    setPending(true);
    setFailed(false);
    try {
      await onRestore();
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
      lock.current = false;
    }
  }
  return <>
    <Button type="button" size="sm" disabled={disabled || pending} onClick={event=>{
      if (event.detail <= 1) void restore();
    }}>
      <CornerUpLeft size={13}/>{pending ? tr("正在恢复…") : tr("恢复原需求到草稿")}
    </Button>
    {failed && <p className="w-full text-err" role="alert">{tr("草稿恢复失败。请确认当前对话后重试。")}</p>}
  </>;
}

interface RouteProps {
  route: LeadRoute;
  onOpen: () => void;
  onRestore?: Restore;
  disabled?: boolean;
}

export function RouteCard({ route, onOpen, onRestore, disabled }: RouteProps) {
  if (route.level !== 'local') return null;
  const member = route.member;
  const reason: Record<LeadRoute['reason'], string> = {
    specified: tr("已按你的要求选择成员。"),
    document: tr("文档任务可由一位成员完成。"),
    edit: tr("这项修改可交给一位成员。"),
    uncertain: tr("请先核对任务范围和负责人。"),
    complex: tr("建议先核对依赖和验收要求。"),
    manual: tr("请核对你指定的分工。"),
  };
  return <section data-lead-route="" className="app-no-drag surface-card mt-3 rounded-2xl text-xs leading-relaxed text-ink [overflow-wrap:anywhere]">
    <div className="space-y-2 px-4 py-3">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {member && <AgentDot agent={member}/>}
        <strong className="text-sm">{member ? agentDisplay(member).name : tr("待选择成员")}</strong>
        <span className="text-ink-secondary">{tr("本地推荐 · 额外规划调用 0 次")}</span>
      </div>
      <p>{reason[route.reason]} {tr("可调整分工，授权后才会在项目副本中执行。")}</p>
      <details className="group">
        <summary className="flex cursor-pointer items-center gap-1 text-ink-secondary hover:text-ink">
          <ChevronRight size={13} className="group-open:rotate-90"/>{tr("查看原始需求")}
        </summary>
        <p tabIndex={0} className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap rounded-lg bg-canvas p-2.5 select-text">{route.request}</p>
      </details>
    </div>
    <footer className="flex flex-wrap items-center gap-2 border-t border-line px-4 py-2.5">
      <Button type="button" size="sm" variant="primary" disabled={disabled} onClick={onOpen}>
        {tr("核对分工与授权")}<ArrowRight size={13}/>
      </Button>
      {onRestore && <>
        <RestoreButton onRestore={onRestore} disabled={disabled}/>
        <span className="text-ink-secondary">{tr("恢复后可改用深度规划，不会自动发送。")}</span>
      </>}
    </footer>
  </section>;
}

export function PlanningRecovery({ usage, onRestore, disabled }: {
  usage?: GoalUsage; onRestore: Restore; disabled?: boolean;
}) {
  return <section data-planning-recovery="" className="app-no-drag mt-2 space-y-2 text-xs leading-relaxed text-ink [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-center gap-2">
      <RestoreButton onRestore={onRestore} disabled={disabled}/>
      <p className="text-ink-secondary">{tr("可切换负责人后再规划。恢复只写入草稿，不会自动重发。")}</p>
    </div>
    {usage ? <RequestUsage usage={usage}/> :
      <p className="text-ink-secondary">{tr("此次规划用量未报告。失败的调用也可能产生用量。")}</p>}
  </section>;
}
