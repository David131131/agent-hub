import { tr } from '../../i18n/index.js';
import { useEffect, useState } from 'react';
import type { BrowserCheck, BrowserReplay, BrowserReplayChange, CheckClient } from '../../shared/checks';
import { failureMessage } from '../deliverables/model';
import { Button } from '../ui/Button';
import { labels, problem, stepLabel } from './report';
import type { compareReplay } from './replayDiff';

export function useReplay(client: CheckClient, dir: string) {
  const [saved, setSaved] = useState<BrowserReplay>();
  const [busy, setBusy] = useState(!!client.browserReplay);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!client.browserReplay) return;
    let live = true;
    client
      .browserReplay(dir)
      .then(
        (result) => {
          if (live) setSaved(result);
        },
        (cause) => {
          if (live) setError(failureMessage(cause));
        },
      )
      .finally(() => {
        if (live) setBusy(false);
      });
    return () => {
      live = false;
    };
  }, [dir, client]);
  async function change(action: BrowserReplayChange) {
    if (!client.browserReplay || busy) return;
    setError('');
    setBusy(true);
    try {
      setSaved(await client.browserReplay(dir, action));
    } catch (cause) {
      setError(failureMessage(cause));
    } finally {
      setBusy(false);
    }
  }
  return { saved, busy, error, change };
}

function source(saved: BrowserReplay) {
  return (saved.runId ? tr("候选 ") + saved.runId : tr("当时的项目")) + ' · ' + new Date(saved.startedAt).toLocaleTimeString();
}

export function ReplayOptions({
  session,
  baseline,
  load,
}: {
  session: ReturnType<typeof useReplay>;
  baseline?: BrowserReplay;
  load: (item?: BrowserReplay) => void;
}) {
  const { saved, busy, change } = session;
  if (!saved) return null;
  return (
    <div className="text-ink-secondary rounded-lg bg-hover p-2 space-y-1.5 [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-center gap-1">
        {baseline ? (
          <>
            <b className="mr-auto">{tr("已载入原目标")}</b>
            <Button type="button" size="sm" variant="ghost" onClick={() => load()}>
              {tr("退出复验")}
            </Button>
          </>
        ) : (
          <>
            <Button type="button" size="sm" disabled={busy} onClick={() => load(saved)}>
              {tr("载入复验设置")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => void change({ clear: saved.id })}
            >
              {tr("清除")}
            </Button>
          </>
        )}
      </div>
      <p className="text-[11px]">{source(saved)}</p>
      {baseline && (
        <p role="status" className="leading-4">
          {tr("请核对当前预览页面。")}{baseline.testedInteraction && tr("原检查含交互，请重新勾选并确认。")}
          {tr("截图范围和模型授权已重置。")}
        </p>
      )}
    </div>
  );
}

export function ReplayResult({
  session,
  baseline,
  report,
  diff,
}: {
  session: ReturnType<typeof useReplay>;
  baseline?: BrowserReplay;
  report: BrowserCheck;
  diff: ReturnType<typeof compareReplay>;
}) {
  const { saved, busy, change } = session;
  const eligible = ['failed', 'incomplete'].includes(report.phase) && report.steps.some(problem);
  const recorded = saved && saved.startedAt === report.startedAt && saved.runId === report.runId;
  const missing = diff.filter((pair) => !pair.current).length;
  if (!eligible && !baseline) return null;
  return (
    <div className="mb-3 p-2 space-y-2 bg-hover rounded-lg [overflow-wrap:anywhere]">
      {baseline && (
        <>
          <p className="font-medium">{tr("复验对比 · ")}{diff.length}{tr(" 项变化或待处理")}</p>
          <p className="text-ink-muted text-[11px]">
            {source(baseline)} → {report.runId ? tr("候选 ") + report.runId : tr("当前项目")}
          </p>
          {!!missing && <p className="text-warn">{tr("原检查有 ")}{missing}{tr(" 项未匹配，不计作通过。")}</p>}
          {!!diff.length && (
            <ol aria-label={tr("复验差异")} className="max-h-36 overflow-auto divide-y divide-line">
              {diff.map(({ previous, current }, i) => {
                const s = (previous || current)!;
                return (
                  <li key={i} className="py-1.5">
                    <p>
                      {s.title} · {stepLabel(s)}
                    </p>
                    <span className="text-ink-secondary">
                      {previous ? labels[previous.state] : tr("新增")} → {current ? labels[current.state] : tr("本次缺项")}
                    </span>
                  </li>
                );
              })}
            </ol>
          )}
        </>
      )}
      {eligible && (
        <>
          {recorded ? (
            <span role="status">{tr("已保存，可在本项目新版预览中载入。")}</span>
          ) : (
            <Button type="button" size="sm" disabled={busy} onClick={() => void change({ save: report.id })}>
              {saved ? tr("替换复验设置") : tr("保存复验设置")}
            </Button>
          )}
          <p className="text-ink-muted text-[11px] leading-4">
            {tr("本项目本次会话仅保留一份设置和步骤状态，不含截图与授权。")}
          </p>
        </>
      )}
    </div>
  );
}
