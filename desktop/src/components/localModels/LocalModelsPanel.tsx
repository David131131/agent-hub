import { ShieldCheck } from 'lucide-react';
import type { LocalModelsPanelProps } from '../../shared/localModels';
import { LocalServiceCard } from './LocalServiceCard';

export function LocalModelsPanel(props: LocalModelsPanelProps) {
  return (
    <section aria-label="本地模型" className="app-no-drag min-w-0 text-ink space-y-4">
      <div className="flex flex-wrap gap-2 items-center justify-between">
        <h2 className="text-[17px] font-semibold tracking-tight">本地模型</h2>
        <span className="inline-flex items-center gap-1.5 text-xs text-ink-secondary">
          <ShieldCheck size={14} className="text-ok" /> 仅本机 · 只读
        </span>
      </div>
      <p className="-mt-2 text-[13px] leading-5 text-ink-secondary">
        选择用于对话的本机模型。检测连接只读取服务信息，测试模型会发送一条简短的测试消息。
      </p>
      {props.services.map((state) => (
        <LocalServiceCard key={state.service.provider} state={state} controls={props} />
      ))}
    </section>
  );
}
