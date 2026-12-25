import { tr } from '../../i18n/index.js';
import { ShieldCheck } from 'lucide-react';
import type { LocalModelsPanelProps } from '../../shared/localModels';
import { LocalServiceCard } from './LocalServiceCard';

export function LocalModelsPanel(props: LocalModelsPanelProps) {
  return (
    <section aria-label={tr("本地模型")} className="app-no-drag min-w-0 text-ink space-y-4">
      <div className="flex flex-wrap gap-2 items-center justify-between">
        <h2 className="text-[17px] font-semibold tracking-tight">{tr("本地模型")}</h2>
        <span className="inline-flex items-center gap-1.5 text-xs text-ink-secondary">
          <ShieldCheck size={14} className="text-ok" />{tr(" 仅本机 · 默认只读")}
        </span>
      </div>
      <p className="-mt-2 text-[13px] leading-5 text-ink-secondary">
        {tr("先检测连接，再选择并测试模型。选择后会保存端口与默认模型。没有官方 Agent 的独立模型可在项目团队中验证并启用 Hub 工具。")}
      </p>
      {props.services.map((state) => (
        <LocalServiceCard key={state.service.provider} state={state} controls={props} />
      ))}
    </section>
  );
}
