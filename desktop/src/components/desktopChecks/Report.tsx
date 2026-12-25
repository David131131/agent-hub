import { tr } from '../../i18n/index.js';
import { useEffect, useState } from 'react';
import { ChevronDown, FilePenLine } from 'lucide-react';
import type { DesktopCheck, DesktopStep } from '../../shared/desktopChecks';
import type { DeliverablesProps } from '../../shared/artifacts';
import { Button } from '../ui/Button';
import { selectStyle } from '../deliverables/Panel';
import { draftText, expectation, goal, isActive, matches, phases, states, version } from './model';
import type { useDesktopCheck } from './useDesktopCheck';

type Props = Pick<DeliverablesProps, 'client' | 'onFeedback'> & {
  report: DesktopCheck;
  previous: DesktopCheck[];
  session: ReturnType<typeof useDesktopCheck>;
  historical: boolean;
  selected?: number[];
  toggle: (index: number) => void;
};

export function reportName(r: DesktopCheck) {
  return version(r) + ' · ' + new Date(r.startedAt).toLocaleString() + ' · ' + phases[r.phase];
}
function details(s: DesktopStep) {
  return states[s.state] + (s.elapsedMs == null ? '' : ' · ' + s.elapsedMs + ' ms') + ' · ' + (s.actual || tr("实际结果未记录"));
}
function Result({ report, index, session, client, onFeedback, historical, selected, toggle }: Props & { index: number }) {
  const [preview, setPreview] = useState<{ file: File; url: string }>();
  const [attach, setAttach] = useState(false);
  const s = report.steps[index];
  const shot = !historical && report.capture && s.shot;
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview.url); }, [preview]);
  if (isActive(report)) return null;
  const issue = s.state === 'failed' || s.state === 'attention';
  if (!shot && !issue) return null;
  return <div className="flex items-center gap-3 flex-wrap mt-2">
    {selected && s.state === 'failed' && <label className="flex gap-1.5 items-center cursor-pointer">
      <input type="checkbox" checked={selected.includes(index)} disabled={!!session.busy}
        aria-label={tr("选择第 ") + (index + 1) + tr(" 步修复")} onChange={() => toggle(index)}/>{tr("选择修复")}
    </label>}
    {shot && client.desktopCheckShot && !preview &&
      <Button size="sm" disabled={!!session.busy} onClick={() => void session.act(tr("读取截图"), async () => {
        const bytes = await client.desktopCheckShot!(report.id, shot);
        if (!session.live.current) return;
        const file = new File([new Uint8Array(bytes)], 'desktop-check.png', { type: 'image/png' });
        setPreview({ file, url: URL.createObjectURL(file) });
      })}>{tr("查看截图")}</Button>}
    {preview && <>
      <img src={preview.url} alt={tr("第 ") + (index + 1) + tr(" 步的窗口截图")} className="rounded-lg max-w-full max-h-56 object-contain"/>
      {issue && <label className="flex gap-1.5 items-center"><input type="checkbox" checked={attach}
        onChange={e => setAttach(e.target.checked)}/>{tr("随草稿附带这张截图")}</label>}
    </>}
    {issue && <>
      <Button size="sm" disabled={!!session.busy} onClick={() => void session.act(tr("生成草稿"), () =>
        onFeedback({ text: draftText(report, index), ...(attach && preview ? { attachment: preview.file } : {}) }))}>
        <FilePenLine size={13}/>{tr("起草修复")}
      </Button>
      <span className="text-ink-muted">{tr("返回对话，不自动发送")}</span>
    </>}
  </div>;
}

export function Report(props: Props) {
  const { report, previous } = props;
  const [compare, setCompare] = useState(previous[0]?.id || '');
  const before = previous.find(r => r.id === compare);
  const done = !isActive(report);
  const passed = report.steps.filter(s => s.state === 'passed').length;
  return <div className="space-y-2">
    <div className="flex gap-2 items-center">
      <h3 className="font-semibold text-[13px]">{done ? tr("验收报告") : tr("实时步骤")}</h3>
      <span className="text-ink-secondary">{tr("通过 ")}{passed} / {report.steps.length}</span>
      <span className="flex-1 truncate text-ink-muted" title={reportName(report)}>
        {version(report)} · {new Date(report.startedAt).toLocaleString()}
        {report.endedAt != null && ' · ' + (report.endedAt - report.startedAt) + ' ms'}
      </span>
      {done && previous.length > 0 && <label className="flex items-center gap-2 min-w-0">{tr("对比")}
        <select className={selectStyle + ' max-w-72'} aria-label={tr("对比报告")} value={compare} onChange={e => setCompare(e.target.value)}>
          <option value="">{tr("不对比")}</option>
          {previous.map(r => <option key={r.id} value={r.id}>{reportName(r)}</option>)}
        </select>
      </label>}
    </div>
    {report.phase === 'passed' && report.steps.length === 1 && !report.message && <p className="text-warn">{tr("本次仅检查窗口，功能尚未验证。")}</p>}
    <ol className="divide-y divide-line border border-line rounded-xl">
      {report.steps.map((s, i) => {
        const old = before && matches(before.steps, report.steps, i);
        const important = ['attention', 'running', 'failed'].includes(s.state) || old?.state === 'failed';
        return <li key={i} className="px-3 py-1.5 leading-5">
          <details open={important || report.steps.length === 1} className="group break-all">
            <summary className="flex items-baseline gap-2 cursor-pointer list-none">
              <span className="text-ink-muted">{i + 1}</span>
              <strong className="font-medium">{goal(s)}</strong>
              <span className={'shrink-0 ' + (s.state === 'passed' ? 'text-ok' : s.state === 'failed' ? 'text-err'
                : s.state === 'attention' ? 'text-warn' : 'text-ink-secondary')}>{states[s.state]}</span>
              {done && old && old.state !== s.state && <span className="text-ink-muted">{tr("对照版本")}{states[old.state]}</span>}
              <span className="ml-auto text-ink-muted tabular-nums shrink-0">{s.elapsedMs == null ? done && tr("耗时未记录") : s.elapsedMs + ' ms'}</span>
              <ChevronDown size={14} className="self-center text-ink-muted group-open:rotate-180"/>
            </summary>
            <p className="text-ink-secondary">{tr("预期　")}{expectation(s)}</p>
            <p className="text-ink-secondary">{tr("实际　")}{s.actual || (done ? tr("未记录") : tr("等待结果"))}</p>
            {done && before && <p className="text-ink-muted">{tr("对照　")}{old ? details(old) : tr("没有可对应的检查项")}</p>}
            {done && <Result {...props} index={i}/>}
          </details>
        </li>;
      })}
    </ol>
  </div>;
}
