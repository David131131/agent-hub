import { tr } from '../../i18n/index.js';
import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Wrench } from 'lucide-react';
import type { DeliverablesProps } from '../../shared/artifacts';
import type { DesktopCheck } from '../../shared/desktopChecks';
import type { RepairOffer, RepairRecord } from '../../shared/repairs';
import { failureMessage } from '../deliverables/model';
import { selectStyle } from '../deliverables/Panel';
import { Button } from '../ui/Button';
import { draftText, expectation, goal, version } from './model';
import { budgetText, inProgress, preflightInfo, readiness, repairBlock, repairState } from './repairs';
import { useRepairs } from './useRepairs';

type Props = Pick<DeliverablesProps, 'client' | 'conversationId' | 'onFeedback'> & {
  report: DesktopCheck;
  selected: number[];
  onOpen: (id: string) => void;
  back: () => void;
};

// The native decision may arrive after startDesktopRepair has returned an ID.
function Submitted({ started, client, conversationId, back, onOpen }: Pick<Props, 'client' | 'conversationId' | 'back' | 'onOpen'> & {
  started: RepairRecord;
}) {
  const session = useRepairs(client, { dir: started.dir, conversationId });
  const row = session.rows ? session.rows.find(r => r.id === started.id) : started;
  return <section className="flex-1 min-h-0 p-5 space-y-3 overflow-auto">
    <h3 role="status" className="font-semibold text-sm">{row ? repairState(row) : tr("原修复记录不可用")}</h3>
    <p className="break-all">{session.problem || session.error || row?.message}</p>
    {row?.candidateId && row.preflight && <p className="text-ink-secondary break-all">
      {tr("候选预检 · ")}{readiness[row.preflight.mode]}　{row.preflight.message}
    </p>}
    <p className="text-ink-secondary">{tr("可关闭试运行，稍后在成果中心的「修复记录」查看进度。复验需先结束原试运行并重新授权。")}</p>
    <div className="flex items-center gap-2">
      {row && inProgress(row) ? client.controlDesktopRepair &&
        <Button size="sm" disabled={session.busy || !!session.problem} onClick={() => void session.act(row, 'stop')}>{tr("停止修复")}</Button>
        : <Button size="sm" onClick={back}>{tr("返回报告")}</Button>}
      <Button size="sm" variant="primary" onClick={() => onOpen(started.id)}>{tr("结束试运行并查看记录")}</Button>
    </div>
  </section>;
}

export function RepairSetup(props: Props) {
  const { dir, id, runId, runtimeId } = props.report;
  const [revision, refresh] = useState(0);
  // A new scope or recheck invalidates the offer, member, consent and any pending image.
  return <OfferPanel key={JSON.stringify([dir, props.conversationId, id, runId, runtimeId, props.selected, revision])}
    {...props} recheck={() => refresh(n => n + 1)}/>;
}

function OfferPanel({ client, conversationId, report, selected, onOpen, back, onFeedback, recheck }: Props & { recheck: () => void }) {
  const { dir, id: checkId, runId } = report;
  const [offer, setOffer] = useState<RepairOffer>();
  const [agent, choose] = useState('');
  const [manualOnly, consent] = useState(false);
  const [preview, show] = useState<{ index: number; url: string }>();
  const [loaded, setLoaded] = useState(false);
  const [attach, setAttach] = useState(false);
  const [started, setStarted] = useState<RepairRecord>();
  const [error, fail] = useState('');
  const [busy, setBusy] = useState(tr("核对来源、运行环境和成员…"));
  const live = useRef(false);
  const lock = useRef(false);
  const consumed = useRef(false);
  const member = offer?.agents.find(a => a.id === agent);
  const blocked = offer && repairBlock(offer);
  const preflight = offer?.preflight;
  const manual = preflight?.mode === 'manual';
  const longPath = (preflight?.entry?.length ?? 0) > 32;
  const info = preflight && preflightInfo(preflight, !longPath);
  const allowed = !!member && !blocked && !busy && (preflight?.mode === 'automatic' || (manual && manualOnly));

  useEffect(() => {
    let current = true;
    live.current = true;
    void client.prepareDesktopRepair!({ dir, conversationId, checkId, selected }).then(result => {
      if (!current) return;
      if (!result.reason && result.preflight?.mode !== 'stale' && result.sourceRunId !== runId) throw Error(tr("来源版本已变化，请重新验收。"));
      setOffer(result);
    }).catch(e => { if (current) fail(failureMessage(e)); })
      .finally(() => { if (current) setBusy(''); });
    return () => { current = false; live.current = false; };
  }, [client, dir, conversationId, checkId, runId, selected]);

  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview.url); }, [preview]);

  async function viewShot(index: number) {
    const shot = report.steps[index].shot;
    if (blocked || !shot || !client.desktopCheckShot || lock.current) return;
    lock.current = true;
    setBusy(tr("读取截图…"));
    setAttach(false);
    setLoaded(false);
    show(undefined);
    fail('');
    try {
      const bytes = await client.desktopCheckShot(checkId, shot);
      if (live.current) show({ index, url: URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: 'image/png' })) });
    } catch (e) { if (live.current) fail(failureMessage(e)); }
    finally { lock.current = false; if (live.current) setBusy(''); }
  }

  async function draft() {
    if (lock.current || busy) return;
    lock.current = true;
    setBusy(tr("正在生成文字草稿…"));
    fail('');
    try {
      await onFeedback({ text: selected.map(i => draftText(report, i)).join('\n\n') });
    } catch (e) { if (live.current) fail(failureMessage(e)); }
    finally { lock.current = false; if (live.current) setBusy(''); }
  }

  async function submit() {
    if (!offer || !member || !allowed || lock.current || consumed.current) return;
    consumed.current = true;
    lock.current = true;
    setBusy(tr("等待系统确认…"));
    fail('');
    try {
      const result = await client.startDesktopRepair!({ dir, conversationId, token: offer.token, agent: member.id,
        ...(manual && manualOnly ? { manualOnly: true } : {}),
        ...(attach && loaded && member.images && preview ? { attachIndex: preview.index } : {}) });
      if (live.current) setStarted(result);
    } catch (e) {
      // Offers are consumed once. A refusal or error always requires a fresh preflight.
      if (live.current) { fail(failureMessage(e)); setOffer(undefined); choose(''); consent(false); }
    } finally {
      lock.current = false;
      if (live.current) { setBusy(''); setAttach(false); show(undefined); }
    }
  }

  return <div data-repairs="" className="flex flex-col flex-1 min-h-0 rounded-xl overflow-hidden border border-line text-xs">
    <header className="flex items-center gap-2 bg-canvas border-b border-line px-4 py-3">
      <Wrench size={15}/><h2 className="font-semibold text-[13px]">{tr("修复并复验")}</h2>
      <span className="text-ink-muted shrink-0">{tr("选中 ")}{selected.length}{tr(" 项")}</span>
      <span className="ml-auto text-ink-secondary truncate" title={offer?.sourceHead}>
        {version(report)}{offer?.sourceHead && ' · ' + offer.sourceHead.slice(0, 10)}
      </span>
    </header>
    {started ? <Submitted started={started} client={client} conversationId={conversationId} back={back} onOpen={onOpen}/> : <>
      <section className="flex-1 min-h-0 grid grid-cols-2 divide-x divide-line leading-5">
        <div className="p-4 space-y-3 overflow-auto">
          {selected.map(index => {
            const s = report.steps[index];
            return <div className="space-y-1 break-all" key={index}>
              <h3 className="font-medium">{index + 1}. {goal(s)}</h3>
              <p className="text-ink-secondary">{tr("预期　")}{expectation(s)}</p>
              <p className="text-err">{tr("实际　")}{s.actual || tr("未记录")}</p>
              {!blocked && report.capture && s.shot && client.desktopCheckShot && member?.images &&
                (preview?.index === index ? <>
                  <img alt={tr("第 ") + (index + 1) + tr(" 步的截图")} className="max-h-36 max-w-full rounded-lg"
                    src={preview.url} onLoad={() => setLoaded(true)} onError={() => { setLoaded(false); fail(tr("截图不可用，请使用文字修复。")); }}/>
                  <label className="flex gap-2 items-center">
                    <input type="checkbox" disabled={!!busy || !loaded} checked={attach} onChange={e => setAttach(e.target.checked)}/>
                    {tr("将这张截图发给 ")}{member.label}
                  </label>
                </> : <Button size="sm" disabled={!!busy} onClick={() => void viewShot(index)}>{tr("预览第 ")}{index + 1}{tr(" 步截图")}</Button>)}
            </div>;
          })}
          <p className="text-ink-muted">{member?.images ? tr("默认仅发文字和步骤，可另选一张已预览的截图。") :
            member ? tr("该成员仅接收文字和步骤。") : tr("默认不附截图。")}</p>
          <details className="border-t border-line pt-2 text-ink-secondary">
            <summary className="cursor-pointer">{tr("原验收共 ")}{report.steps.length}{tr(" 步，查看顺序和预期")}</summary>
            <ol>{report.steps.map((s,i) => <li key={i} className="break-all">{i+1}. {goal(s)} · {expectation(s)}</li>)}</ol>
          </details>
          {longPath && <details className="text-ink-secondary">
            <summary className="cursor-pointer">{tr("查看完整入口路径")}</summary>
            <p className="select-text break-all">{preflight?.entry}</p>
          </details>}
        </div>
        <div className="p-4 space-y-2 overflow-auto" aria-label={tr("修复预检")}>
          {preflight && <div className="space-y-1 break-all">
            <h3 className={'text-[13px] font-semibold ' + (manual ? 'text-warn' :
              preflight.mode === 'automatic' ? 'text-ok' : 'text-err')}>{readiness[preflight.mode]}</h3>
            {info && <p className="text-ink-muted">{info}</p>}
            <div className="max-h-16 overflow-auto" aria-label={tr("预检说明")}>
              <p>{preflight.message}</p>
              {!!preflight.issues?.length && <ul className="list-disc pl-4 text-warn">
                {preflight.issues.map((issue,i) => <li key={i}>{issue}</li>)}
              </ul>}
            </div>
          </div>}
          {preflight?.mode === 'stale' && <p className="border-t border-line pt-2 text-ink-secondary">
            {tr("请重新打开目标版本并验收。旧报告可用于整理文字草稿，不能直接提交修复。")}
          </p>}
          {offer && preflight?.mode !== 'stale' && <div className="border-t border-line pt-2 space-y-1.5">
            <label className="flex gap-3 items-center">{tr("执行成员")}
              <select aria-label={tr("执行成员")} title={member?.label} className={selectStyle + ' flex-1'} value={agent} disabled={!!busy || !!blocked}
                onChange={e => { choose(e.target.value); show(undefined); setAttach(false); setLoaded(false); consent(false); fail(''); }}>
                <option value="">{tr("请选择成员")}</option>
                {offer.agents.map(a => <option key={a.id} value={a.id}>{a.label}</option>)}
              </select>
            </label>
            <p>{tr("项目今日调用余量　")}<strong>{budgetText(offer)}</strong></p>
            <p className="text-ink-secondary">{tr("只修复一轮，成员可能多次调用模型。改动写入新副本，保留来源版本，采纳前按原项目审阅。")}</p>
            {!blocked && !manual && <p className="text-ink-secondary">{tr("候选生成后重新预检。复验默认检查全部步骤，需另行授权。")}</p>}
          </div>}
        </div>
      </section>
      {(error || blocked) && <p role="alert" className="bg-warn-soft text-warn px-4 py-2 break-all max-h-20 shrink-0 overflow-auto">
        {error || blocked}
      </p>}
      {manual && !blocked && <label className="flex items-center gap-2 px-4 py-2 bg-warn-soft text-warn">
        <input type="checkbox" checked={manualOnly} disabled={!member || !!busy} onChange={e => consent(e.target.checked)}/>
        {tr("仅修复，我手动验证")}
        <span className="ml-auto">{member ? tr("此选择只对当前成员和本次预检有效") : tr("请先选择执行成员")}</span>
      </label>}
      <footer className="flex items-center gap-2 shrink-0 border-t border-line px-4 py-3">
        <Button size="sm" disabled={lock.current} onClick={back}><ArrowLeft size={14}/>{tr("返回报告")}</Button>
        <Button size="sm" disabled={!!busy} onClick={recheck}>{tr("重新预检")}</Button>
        <span role="status" className="text-ink-muted flex-1">{busy || (manual || blocked || !offer
          ? tr("文字草稿不附图，不自动发送") : tr("系统确认后才会调用模型"))}</span>
        {(manual || blocked || !offer) && <Button size="sm" disabled={!!busy} variant={manualOnly ? 'secondary' : 'primary'}
          onClick={draft}>{tr("生成修改草稿")}</Button>}
        {offer && !blocked && <Button variant={manual && !manualOnly ? 'secondary' : 'primary'} size="sm"
          disabled={!allowed} onClick={submit}>{tr("继续确认")}</Button>}
      </footer>
    </>}
  </div>;
}
