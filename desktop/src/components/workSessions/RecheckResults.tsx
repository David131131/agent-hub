import { tr } from '../../i18n/index.js';
import { checkDetail, checkTitle } from '../../i18n/checks914.js';
import type { WorkRound } from '../../shared/workSessions';
import { compareRecheck } from '../../shared/recheckComparison';
import { checkName } from './model';

export function RecheckResults({ round }: {round:WorkRound}) {
  const again = round.recheck;
  if (!again || !round.head || again.head !== round.head) return null;
  const { rows, samePlan, allPassed } = compareRecheck(round.checks, again.checks);
  const changed = rows.some(r=>r.changedArgs);
  const different = rows.some(r=>!r.oldState || !r.newState);
  return <section className="space-y-1.5 text-xs text-ink-secondary" aria-label={tr("两次检查对照")}>
    {round.verification==='failed' && (allPassed && samePlan
      ? <p className="text-warn">{tr("复验已通过，首次验收仍有失败项。当前候选仍不能采纳。")}</p>
      : <p className="text-warn">{tr("首次验收未通过，当前候选仍不能采纳。")}</p>)}
    <p>{samePlan ? tr("两次检查名称和顺序一致。") :
      changed ? tr("测试参数有变化，请核对单项测试的时限。") :
      different ? tr("检查项目有增减，请核对缺少和新增的项目。") :
      tr("检查顺序改变或存在重复项。")}{tr(" 补充复验仅供参考。")}</p>
    <details open={round.verification==='failed'} data-check-comparison="">
      <summary className="cursor-pointer">{tr("首次与最近复验对照 · ")}{new Date(again.at).toLocaleString()}</summary>
      <table className="w-full table-fixed text-left my-1">
        <thead><tr><th>{tr("检查")}</th><th className="w-16">{tr("首次")}</th><th className="w-16">{tr("复验")}</th></tr></thead>
        <tbody>{rows.map((r,i)=><tr key={i} className="border-t border-line">
          <td className="break-all py-1">{r.name}{r.changedArgs && <strong className="text-warn">{tr(" · 参数不同")}</strong>}</td>
          <td>{r.oldState?checkName[r.oldState]:tr("新增")}</td>
          <td>{r.newState?checkName[r.newState]:<span className="text-warn">{tr("缺少")}</span>}</td>
        </tr>)}</tbody>
      </table>
    </details>
    <details>
      <summary className="cursor-pointer">{tr("复验详情 · 通过 ")}{again.checks.filter(c=>c.state==='passed').length}/{again.checks.length}{tr(" 项")}</summary>
      {again.checks.map((c,i)=><details key={i}><summary className="cursor-pointer">{checkName[c.state]} · {checkTitle(c.name)}</summary>
        <pre className="max-h-44 overflow-auto whitespace-pre-wrap break-all select-text">{checkDetail(c) || tr("无详细记录")}</pre>
      </details>)}
    </details>
  </section>;
}
