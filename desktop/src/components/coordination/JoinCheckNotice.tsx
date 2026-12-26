import type { JoinCheck } from '../../shared/coordination.js';
import { tr } from '../../i18n/index.js';

export function JoinCheckNotice({check}:{check:JoinCheck}) {
  return <div className="mx-4 my-2 rounded-lg border border-line px-3 py-2 text-xs space-y-1" data-join-check="">
    <details>
      <summary className="cursor-pointer font-medium">{tr('组合验收清单')} · {check.title}</summary>
      <div className="whitespace-pre-wrap select-text text-ink-secondary mt-1">
        <p>{check.instructions}</p>
        {check.acceptance && <p>{tr("验收要求　")}{check.acceptance}</p>}
      </div>
    </details>
    <p className="text-ink-secondary">{tr('仅运行已配置的检查，不派发第三项。其余要求需人工核对。')}</p>
  </div>;
}
