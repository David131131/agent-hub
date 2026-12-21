import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Wrench } from 'lucide-react';
import type { DeliverablesProps } from '../../shared/artifacts';
import type { DesktopCheck } from '../../shared/desktopChecks';
import type { RepairOffer, RepairRecord } from '../../shared/repairs';
import { failureMessage } from '../deliverables/model';
import { selectStyle } from '../deliverables/Panel';
import { Button } from '../ui/Button';
import { expectation, goal, version } from './model';
import { inProgress, repairState } from './repairs';
import { useRepairs } from './useRepairs';

type Props = Pick<DeliverablesProps, 'client' | 'conversationId'> & {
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
    <h3 role="status" className="font-semibold text-sm">{row ? repairState(row) : '原修复记录不可用'}</h3>
    <p className="break-all">{session.problem || session.error || row?.message}</p>
    <p className="text-ink-secondary">可关闭试运行，稍后在成果中心的「修复记录」查看进度。复验需先结束原试运行并重新授权。</p>
    <div className="flex items-center gap-2">
      {row && inProgress(row) ? client.controlDesktopRepair &&
        <Button size="sm" disabled={session.busy || !!session.problem} onClick={() => void session.act(row, 'stop')}>停止修复</Button>
        : <Button size="sm" onClick={back}>返回报告</Button>}
      <Button size="sm" variant="primary" onClick={() => onOpen(started.id)}>结束试运行并查看记录</Button>
    </div>
  </section>;
}

export function RepairSetup({ client, conversationId, report, selected, onOpen, back }: Props) {
  const { dir, id: checkId, runId } = report;
  const [offer, setOffer] = useState<RepairOffer>();
  const [agent, choose] = useState('');
  const [preview, show] = useState<{ index: number; url: string }>();
  const [loaded, setLoaded] = useState(false);
  const [attach, setAttach] = useState(false);
  const [started, setStarted] = useState<RepairRecord>();
  const [error, fail] = useState('');
  const [busy, setBusy] = useState('核对来源和成员…');
  const [attempt, retry] = useState(0);
  const live = useRef(false);
  const lock = useRef(false);
  const member = offer?.agents.find(a => a.id === agent);
  const blocked = offer && (offer.reason || (offer.remaining === 0 ? '今日调用次数已用完。' :
    !offer.agents.length ? '没有可用成员，请先检查账号和授权。' : ''));

  useEffect(() => {
    let current = true;
    live.current = true;
    setBusy('核对来源和成员…');
    fail('');
    void client.prepareDesktopRepair!({ dir, conversationId, checkId, selected }).then(result => {
      if (!current) return;
      if (!result.reason && result.sourceRunId !== runId) throw Error('来源版本已变化，请重新验收。');
      setOffer(result);
    }).catch(e => { if (current) fail(failureMessage(e)); })
      .finally(() => { if (current) setBusy(''); });
    return () => { current = false; live.current = false; };
  }, [client, dir, conversationId, checkId, runId, selected, attempt]);

  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview.url); }, [preview]);

  async function viewShot(index: number) {
    const shot = report.steps[index].shot;
    if (!shot || !client.desktopCheckShot || lock.current) return;
    lock.current = true;
    setBusy('读取截图…');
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

  async function submit() {
    if (!offer?.token || !member || blocked || busy || lock.current || started) return;
    lock.current = true;
    setBusy('等待系统确认…');
    fail('');
    try {
      const result = await client.startDesktopRepair!({ dir, conversationId, token: offer.token, agent: member.id,
        ...(attach && loaded && member.images && preview ? { attachIndex: preview.index } : {}) });
      if (live.current) setStarted(result);
    } catch (e) {
      // A refusal, timeout or stale offer must never silently retry the same request.
      if (live.current) { fail(failureMessage(e)); setOffer(undefined); choose(''); }
    } finally {
      lock.current = false;
      if (live.current) { setBusy(''); setAttach(false); show(undefined); }
    }
  }

  return <div data-repairs="" className="flex flex-col flex-1 min-h-0 rounded-xl overflow-hidden border border-line text-xs">
    <header className="flex items-center gap-2 bg-canvas border-b border-line px-4 py-3">
      <Wrench size={15}/><h2 className="font-semibold text-[13px]">修复并复验</h2>
      <span className="text-ink-muted">选中 {selected.length} 项</span>
      <span className="ml-auto text-ink-secondary truncate" title={offer?.sourceHead}>
        {version(report)}{offer?.sourceHead && ' · ' + offer.sourceHead.slice(0, 10)}
      </span>
    </header>
    {started ? <Submitted started={started} client={client} conversationId={conversationId} back={back} onOpen={onOpen}/> : <>
      <section className="flex-1 min-h-0 overflow-auto grid grid-cols-2 divide-x divide-line leading-5">
        <div className="p-4 space-y-3">
          {selected.map(index => {
            const s = report.steps[index];
            return <div className="space-y-1 break-all" key={index}>
              <h3 className="font-medium">{index + 1}. {goal(s)}</h3>
              <p className="text-ink-secondary">预期　{expectation(s)}</p>
              <p className="text-err">实际　{s.actual || '未记录'}</p>
              {report.capture && s.shot && client.desktopCheckShot && member?.images &&
                (preview?.index === index ? <>
                  <img alt={'第 ' + (index + 1) + ' 步的截图'} className="max-h-36 max-w-full rounded-lg"
                    src={preview.url} onLoad={() => setLoaded(true)} onError={() => { setLoaded(false); fail('截图不可用，请使用文字修复。'); }}/>
                  <label className="flex gap-2 items-center">
                    <input type="checkbox" disabled={!!busy || !loaded} checked={attach} onChange={e => setAttach(e.target.checked)}/>
                    将这张截图发给 {member.label}
                  </label>
                </> : <Button size="sm" disabled={!!busy} onClick={() => void viewShot(index)}>预览第 {index + 1} 步截图</Button>)}
            </div>;
          })}
          <p className="text-ink-muted">{member?.images ? '默认仅发文字和步骤，可另选一张已预览的截图。' :
            member ? '该成员仅接收文字和步骤。' : '默认不附截图。'}</p>
        </div>
        <div className="p-4 space-y-3">
          <label className="flex gap-3 items-center">执行成员
            <select aria-label="执行成员" className={selectStyle + ' flex-1'} value={agent} disabled={!offer || !!busy || !!blocked}
              onChange={e => { choose(e.target.value); show(undefined); setAttach(false); setLoaded(false); fail(''); }}>
              <option value="">请选择成员</option>
              {offer?.agents.map(a => <option key={a.id} value={a.id}>{a.label}</option>)}
            </select>
          </label>
          {offer && <p>项目今日调用余量　{offer.remaining == null ? '未设上限' : offer.remaining + ' 次'}</p>}
          <p className="text-ink-secondary">只修复一轮，实际调用量以记录为准。改动写到新副本，保留来源版本。修复记录列出相对来源的改动，采纳前按原项目审阅。</p>
          <p className="text-ink-secondary">复验默认检查全部 {report.steps.length} 步，届时会再次确认运行和验收权限。</p>
        </div>
      </section>
      {(error || blocked) && <p role="alert" className="bg-warn-soft text-warn px-4 py-2 break-all max-h-20 overflow-auto">
        {error || blocked} 可返回报告起草修复。
      </p>}
      <footer className="flex items-center gap-3 border-t border-line px-4 py-3">
        <Button size="sm" disabled={lock.current} onClick={back}><ArrowLeft size={14}/>返回报告</Button>
        <span role="status" className="text-ink-muted flex-1">{busy || '系统确认后才会调用模型'}</span>
        {!busy && (!offer || blocked) ? <Button size="sm" onClick={() => { setOffer(undefined); retry(n => n + 1); }}>重新预检</Button> :
          <Button variant="primary" size="sm" disabled={!member || !offer?.token || !!busy || !!blocked} onClick={submit}>继续确认</Button>}
      </footer>
    </>}
  </div>;
}
