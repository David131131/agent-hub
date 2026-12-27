import { tr } from '../../i18n/index.js';
import { checkDetail, checkTitle } from '../../i18n/checks914.js';
import { useState } from 'react';
import type { WorkCombination, WorkSession } from '../../shared/workSessions';
import { Button } from '../ui/Button';
import { active, checkName, currentCandidate, modelLabel, verificationName } from './model';
import { badge, combinationPhase, draftWith, groupTarget, outdated, sessionName, transferReason, versionText } from './groups';
import { GroupSurface, hint, section } from './GroupSurface';
import { PatchExcerpt } from './PatchExcerpt';
import { Phase } from './RoundView';
import { useGroupAction } from './useGroupAction';
import type { PairProps } from './GroupBar';
import type { Mode } from './Transfer';

export function GroupPanel(props:PairProps & {receipt:string;edit:(mode:Mode)=>void}) {
  const {act,stoppingRound,group,session,peer,edit,state,channel,go,close,review,drafts,onPreview,onLeadDraft,onConsultDraft} = props;
  const {combination:result,transfer} = group;
  const {pending,error,run,alive} = useGroupAction();
  const [confirm,ask] = useState(false);
  const [notice,show] = useState('');
  const rows = group.ids[0]===session.id ? [session,peer] : [peer,session];
  const target = groupTarget(state,group,session.id);
  const stale = outdated(state,group);
  const busy = pending || !channel.ready;
  const combining = result?.phase==='checking';
  const moving = transfer && !transfer.accepted;
  const canCombine = !group.blocked && !moving && rows.every(s=>s.candidateId && !active(s.rounds.at(-1)));
  const reason = transferReason(group,session,peer);

  async function append(s:WorkSession, task:string) {
    const text = draftWith(drafts.text(s),task);
    drafts.update(s.id,text);
    await drafts.flush(s.id);
    if (drafts.error(s.id)) throw Error(tr("分工暂未保存，请在该会话重试。"));
    show(tr("已放入 ") + badge(group,s.id) + tr(" 的草稿，未发送。"));
  }

  function answer(accept:boolean) {
    if (!transfer || !moving || transfer.from!==peer.id) return;
    void run(async()=>{
      await drafts.flush(session.id);
      if (!alive.current) return;
      if (accept && drafts.error(session.id)) throw Error(tr("接收会话的草稿未保存，请先处理。"));
      await channel.change({...target,type:'answer',candidateId:transfer.candidateId,accept});
      show(accept?tr("已确认接手，请核对草稿后手动开始。"):tr("已拒绝转交。"));
    });
  }

  return <GroupSurface dock={props.dock} title={tr("协作详情")} close={close} error={error || props.actionError} footer={<>
    {confirm ? <>
      <span className="text-xs flex-1">{tr("仅解除协作关系，保留工作会话。")}</span>
      <Button size="sm" onClick={()=>ask(false)}>{tr("取消")}</Button>
      <Button size="sm" variant="danger" disabled={busy} onClick={()=>void run(async()=>{
        await channel.change({...target,type:'disband'});
      },close)}>{tr("确认解散")}</Button>
    </> : <>
      <Button variant="ghost" size="sm" disabled={busy || combining || rows.some(s=>active(s.rounds.at(-1)))} onClick={()=>ask(true)}>{tr("解散协作")}</Button>
      <span className="flex-1"/>
      {combining ? <Button variant="danger" disabled={busy} onClick={()=>void run(async()=>{
        await channel.change({projectKey:state.projectKey,type:'stop',id:group.ids[0],requestId:result.id});
      })}>{tr("停止组合")}</Button> :
        <Button variant="primary" disabled={busy || !canCombine} onClick={()=>void run(async()=>{
          await channel.change({...target,type:'combine'});
        })}>{result?tr("重新组合并检查"):tr("组合并检查")}</Button>}
    </>}
  </>}>
    {(notice || props.receipt) && <p role="status" className="text-ok text-xs">{notice || props.receipt}</p>}
    {rows.map((s,i)=>{
      const last = s.rounds.at(-1);
      const cand = currentCandidate(s);
      const task = group.tasks[i];
      const start = group.starting[i] || (i===1 && !group.afterFirst ? group.starting[0] : null);
      const added = drafts.text(s).split('\n\n').includes(task) || drafts.text(s).endsWith(task);
      return <section key={s.id} className={section}>
        <div className="flex items-center gap-2">
          <strong className="flex-1 min-w-0">{badge(group,s.id)}　{sessionName(s)}</strong>
          <Phase round={last}/>
        </div>
        <p className="whitespace-pre-wrap max-h-20 overflow-auto">{task}</p>
        <div className={hint}>{modelLabel(s.member)} · {versionText(s)}
          {start && <p title={start}>{tr("邀请时的版本 · ")}{start.slice(0,10)}</p>}
          {i===1 && group.afterFirst && <p>{tr("依赖 A 在邀请后产出的候选")}</p>}
          {last && <p>{tr("任务 ")}{last.taskId} · {last.message}</p>}
          {s.blocked && <p className="text-warn">{s.blocked}</p>}
        </div>
        {cand && <details className={hint}>
          <summary className="cursor-pointer">{tr("个人候选 · ")}{cand.files.length}{tr(" 个文件 · ")}{cand.verification ? verificationName[cand.verification] : tr("检查未记录")}</summary>
          <ul>{cand.files.map(file=><li key={file} className="font-mono">{file}</li>)}</ul>
          {channel.patch && !!cand.files.length && <PatchExcerpt key={cand.id} runId={cand.id} files={cand.files} read={channel.patch}/>}
          {cand.canReview && <Button size="sm" className="mt-2" disabled={busy} onClick={()=>{close();review(cand.id);}}>{tr("查看个人差异")}</Button>}
        </details>}
        <div className="flex flex-wrap items-center gap-1">
          <Button size="sm" onClick={()=>{close();go(s.id);}}>{tr("定位 ")}{badge(group,s.id)}</Button>
          <Button size="sm" disabled={busy || added} onClick={()=>void run(()=>append(s,task))}>{added?tr("已加入草稿"):tr("分工放入 ")+badge(group,s.id)+tr(" 草稿")}</Button>
          {last && active(last) && <Button size="sm" variant="danger" disabled={stoppingRound(s) || last.phase==='stopping'}
            onClick={()=>act(s.id,async()=>{
              await channel.change({type:'stop',projectKey:state.projectKey,id:s.id,requestId:last.id});
            },true)}>{tr("停止 ")}{badge(group,s.id)}{tr(" 本轮")}</Button>}
        </div>
      </section>;
    })}
    {transfer && <section className={section}>
      <strong>{transfer.accepted?tr("已接手"):tr("待确认转交")}{tr(" · 来自 ")}{badge(group,transfer.from)} · {transfer.candidateId.slice(0,10)}</strong>
      <p className="whitespace-pre-wrap max-h-36 overflow-auto">{transfer.text}</p>
      {moving && transfer.from===peer.id ? <>
        <p className={hint}>{tr("确认后由当前会话负责，交接文字追加到草稿。不会自动执行。")}</p>
        <div className="flex gap-2">
          <Button size="sm" disabled={busy} onClick={()=>answer(false)}>{tr("拒绝转交")}</Button>
          <Button size="sm" disabled={busy || peer.candidateId!==transfer.candidateId || !!session.candidateId}
            onClick={()=>answer(true)}>{tr("确认接手")}</Button>
        </div>
      </> : moving && <Button size="sm" onClick={()=>{close();go(peer.id);}}>{tr("切换到接收方")}</Button>}
    </section>}
    <div className="flex items-center flex-wrap gap-2">
      <Button size="sm" disabled={busy} onClick={()=>edit('reference')}>{tr("引用资料")}</Button>
      <Button size="sm" disabled={busy || !!reason} title={reason} onClick={()=>edit('offer')}>{tr("转交工作")}</Button>
      {onLeadDraft && <Button size="sm" disabled={busy} onClick={()=>edit('lead')}>{tr("请 Lead 拟分工")}</Button>}
    </div>
    {result ? <Combination result={result} stale={stale} review={id=>{close();review(id);}}
      preview={onPreview && (id=>{close();onPreview(id);})} disabled={busy}/> :
      <p className={hint}>{tr("各自的检查只对应个人候选。两人完成后，组合并重新检查，再审阅组合版本。")}</p>}
    {group.blocked && <p role="status" className="text-warn">{tr(group.blocked)}</p>}
    {result && <div className="flex items-center flex-wrap gap-2">
      {onConsultDraft && <Button disabled={busy || stale || !result.head || !['pending','published'].includes(result.phase)} onClick={()=>edit('review')}>{tr("独立评审")}</Button>}
      <Button disabled={busy || combining} onClick={()=>edit('feedback')}>{tr("反馈到工作草稿")}</Button>
    </div>}
  </GroupSurface>;
}

function Combination({result:r,stale,review,preview,disabled}:{
  result:WorkCombination;stale:boolean;review:(id:string)=>void;preview?: (id:string)=>void;disabled:boolean;
}) {
  return <section className={section}>
    <div className="flex justify-between gap-2">
      <strong>{combinationPhase[r.phase]}</strong>
      <span className={stale || r.verification==='failed' ? 'text-warn' : 'text-ink-secondary'}>
        {stale?tr("历史检查 · 输入已变化"):r.verification?verificationName[r.verification]:tr("未记录组合结论")}
      </span>
    </div>
    <p className={hint}>A {r.heads[0].slice(0,10)} + B {r.heads[1].slice(0,10)} → {r.head?.slice(0,10) || tr("尚无组合版本")}</p>
    <p className={r.phase==='conflict'||r.phase==='failed'?'text-err':''}>{r.message}</p>
    {!!r.overlaps.length && <div className="bg-warn-soft text-warn p-2 rounded-lg">
      {tr("重叠文件 · 请核对两边的修改")}
      {r.overlaps.map(f=><div key={f} className="font-mono text-xs">{f}</div>)}
    </div>}
    {!!r.files.length && <details><summary className="cursor-pointer">{tr("组合变更 · ")}{r.files.length}{tr(" 个文件")}</summary>
      {r.files.map(f=><div key={f} className="font-mono text-xs">{f}</div>)}</details>}
    {r.checks.map((check,i)=><details key={i} className="text-xs">
      <summary className="cursor-pointer">{checkName[check.state]} · {checkTitle(check.name)}</summary>
      {check.detail && <pre className="whitespace-pre-wrap select-text break-all p-2 bg-hover rounded-lg max-h-48 overflow-auto">{checkDetail(check)}</pre>}
    </details>)}
    {!stale && <div className="flex gap-2">
      {r.canReview && <Button size="sm" disabled={disabled} onClick={()=>review(r.id)}>{tr("审阅组合差异")}</Button>}
      {preview && (r.phase==='pending' || r.phase==='failed') && r.head && <Button size="sm" disabled={disabled} onClick={()=>preview(r.id)}>{tr("预览组合版本")}</Button>}
    </div>}
  </section>;
}
