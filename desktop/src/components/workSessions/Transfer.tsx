import { tr } from '../../i18n/index.js';
import { useState } from 'react';
import type { WorkState } from '../../shared/workSessions';
import { Button } from '../ui/Button';
import { currentCandidate, checkName } from './model';
import { byId, draftWith, groupStamp, groupTarget, outdated, sessionName, transferReason, versionText } from './groups';
import type { PairProps } from './GroupBar';
import { useGroupAction } from './useGroupAction';
import { GroupSurface, field, hint, section } from './GroupSurface';
import { PatchExcerpt } from './PatchExcerpt';

const modes = {
  reference:['引用资料','追加到对方草稿','只追加文字，不变更负责人。'],
  offer:['转交工作','发出转交邀请','接收方确认后才接手。不会移交原生会话、账号或权限。'],
  lead:['请 Lead 拟分工','追加到 Lead 草稿','仅准备分工建议请求，仍需在主对话中发送。'],
  review:['独立评审','创建只读评审草稿','评审者使用原项目，无法直接读取组合候选。只会附上你预览过的文字。'],
  feedback:['反馈到工作草稿','加入工作草稿','失败证据仅放入选定会话，下一轮由你确认。'],
};
export type Mode = keyof typeof modes;

export function Transfer(props:PairProps & {mode:Mode;received:(message:string)=>void}) {
  const {mode,group,session,peer,channel,state,close,reviewers=[],drafts,onConsultDraft,onLeadDraft} = props;
  const [title,button,tip] = modes[mode].map(value => tr(value));
  const [original] = useState(()=>groupStamp(state,group));
  const [chosen,choose] = useState('');
  const [text,write] = useState('');
  const [preview,show] = useState(false);
  const [problem,warn] = useState('');
  const {pending,run,alive,error} = useGroupAction();
  const reviewer = reviewers.find(m => m.fingerprint===chosen);
  const row = mode==='feedback' ? [session,peer].find(s=>s.id===chosen) : peer;
  const recipient = mode==='lead' ? tr("Lead 主对话") : mode==='review' ? reviewer?.name :
    row && (group.ids[0]===row.id?'A':'B') + ' · ' + sessionName(row);
  const combined = mode==='review'||mode==='feedback';
  const result = combined ? group.combination : currentCandidate(session);
  const outdatedInput = combined && outdated(state,group);
  const changed = original!==groupStamp(state,group);
  const unavailable = changed ? tr("版本或交接已变化，请返回后重新核对。")
    : mode==='offer' ? transferReason(group,session,peer)
    : mode==='review' ? outdatedInput ? tr("组合已过期，请重新组合。") : reviewer?.blocked : undefined;
  const label = combined ? (outdatedInput?tr("历史组合"):tr("组合版本")) + ' · ' + (result?.head?.slice(0,10)||tr("未生成"))
    : sessionName(session) + ' · ' + versionText(session);
  const prefix = mode==='review' ? tr("请独立评审以下材料。你可读取原项目，组合版本仅以所附选段为准。")
    : mode==='lead' ? tr("请拟定两位成员的分工和依赖关系，先给建议。") : '';
  const payload = [prefix,label,text.trim()].filter(Boolean).join('\n');
  const enabled = !!recipient && !pending && !unavailable && channel.ready && !!text.trim() && payload.length<=8000;

  function insert(value:string) {
    const next = text ? text+'\n\n'+value : value;
    if (next.length > 8000) return warn(tr("内容过长，请减少选段。"));
    write(next);
    warn('');
  }

  function validate(now: WorkState | undefined) {
    const current = now?.groups?.find(g=>g.id===group.id);
    if (!now || !current || groupStamp(now,current)!==original) throw Error(tr("原协作版本已变化，请重新核对。"));
  }

  async function confirm() {
    if (!enabled) return;
    validate(channel.current.current);
    if (mode==='lead') {
      if (!onLeadDraft) throw Error(tr("主对话不可用。"));
      await onLeadDraft(payload);
    } else if (mode==='review') {
      if (!reviewer || !onConsultDraft) throw Error(tr("评审者不可用。"));
      await onConsultDraft(reviewer.id,payload,reviewer.fingerprint);
    } else if (row) {
      if (mode==='feedback') {
        const before = drafts.text(row);
        if (!before.endsWith(payload)) drafts.update(row.id,draftWith(before,payload));
        await drafts.flush(row.id);
        if (drafts.error(row.id)) throw Error(tr("草稿保存失败。文字已留在目标会话，请前往重新保存。"));
      } else {
        await drafts.flush(row.id);
        if (!alive.current) return;
        validate(channel.current.current);
        if (drafts.error(row.id)) throw Error(tr("接收方草稿尚未保存。"));
        await channel.change({...groupTarget(state,group,session.id),type:mode,text:payload});
      }
    }
  }

  return <GroupSurface title={title} close={close} error={unavailable || problem || error} footer={<>
    <Button variant="ghost" disabled={pending} onClick={preview?()=>show(false):close}>{preview?tr("返回编辑"):tr("取消")}</Button>
    <span className="flex-1 text-right text-xs text-ink-secondary">{tr("不会自动派发")}</span>
    <Button variant="primary" disabled={!enabled} onClick={()=>preview?void run(confirm,()=>{
        props.received(mode==='offer'?tr("已发出邀请，等待对方确认。"):tr("已放入 ") + recipient + tr(" 的草稿，未发送。"));
        close();
      }):show(true)}>
      {preview?button:tr("预览内容")}
    </Button>
  </>}>
    <div className={section}>
      <strong>{label}</strong>
      {!preview && mode==='review' ? <select aria-label={tr("选择评审成员")} className={field} value={chosen} onChange={e=>choose(e.target.value)}>
        <option value="">{tr("选择只读评审成员")}</option>
        {reviewers.map(m=><option key={m.id} value={m.fingerprint} disabled={!!m.blocked}>{m.name} · {m.blocked || m.model || m.service || m.engine}</option>)}
      </select> : !preview && mode==='feedback' ? <select aria-label={tr("选择反馈会话")} className={field} value={chosen} onChange={e=>choose(e.target.value)}>
        <option value="">{tr("选择接收会话")}</option>
        {group.ids.map((id,i)=><option key={id} value={id}>{i===0?'A':'B'} · {byId(state,id)?.title}</option>)}
      </select> : <p>{tr("接收方　")}{recipient}{mode==='review' && reviewer?.model && ' · ' + reviewer.model}</p>}
      <p className={hint}>{tip}</p>
    </div>
    {preview ? <>
      <h3 className="font-medium">{tr("将提交的完整文字")}</h3>
      <pre className="rounded-xl border border-line bg-surface p-3 whitespace-pre-wrap break-all font-sans leading-relaxed select-text">{payload}</pre>
      <p className={hint}>{tr("不附带其他对话、文件、截图或凭证。")}</p>
    </> : <>
      <label className="block">{tr("目标、要求和未决问题")}
        <textarea className={field+' mt-1 resize-y'} aria-label={tr("交接文字")} rows={5} maxLength={8000}
          value={text} onChange={e=>{write(e.target.value);warn('');}} placeholder={tr("仅填写希望对方看到的内容…")}/>
      </label>
      <p className={payload.length>8000?'text-err':hint}>{tr("含来源与说明共 ")}{payload.length}{tr(" / 8000 字，请移除凭证和敏感内容。")}</p>
      <div className="flex gap-2 flex-wrap">
        {group.tasks.map((task,i)=><Button key={i} size="sm" onClick={()=>insert(task)}>{tr("加入 ")}{i===0?'A':'B'}{tr(" 任务")}</Button>)}
        {mode==='feedback' && result?.message && <Button size="sm" onClick={()=>insert(result.message)}>{tr("加入处理结果")}</Button>}
      </div>
      {mode!=='lead' && result && !!result.checks.length && <details>
        <summary className="cursor-pointer text-ink-secondary">{tr("选择检查证据")}</summary>
        {result.checks.map((c,i)=>{
          const evidence = [c.name,checkName[c.state],c.detail].filter(Boolean).join('\n');
          return <div key={i} className={section}>
            <pre className="whitespace-pre-wrap break-all max-h-28 overflow-auto text-xs select-text">{evidence}</pre>
            <Button size="sm" onClick={()=>insert(evidence)}>{tr("加入此项检查")}</Button>
          </div>;
        })}
      </details>}
      {mode!=='lead' && result?.head && !changed && !outdatedInput && !!result.files.length && channel.patch &&
        <PatchExcerpt key={result.id} runId={result.id} files={result.files} read={channel.patch} insert={insert}/>}
    </>}
  </GroupSurface>;
}
