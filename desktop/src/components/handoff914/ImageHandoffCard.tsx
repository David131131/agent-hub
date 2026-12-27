import { useLayoutEffect, useRef, useState } from 'react';
import { ArrowRight, CheckCircle2, ImagePlus, ImageUp, X } from 'lucide-react';
import { tr } from '../../i18n';
import { agentMeta, type ChatMessage, type CreativeReceipt } from '../../shared/types';
import { AgentDot } from '../ui/Icons';
import { Button } from '../ui/Button';
import { AgentSprite } from '../pixel/AgentSprite';
import { useMascotMode } from '../pixel/registry';
import { sizeLabel } from '../references/model';
import { canRecover, nextAction, recoveryImage, recoveryScope } from './image';

export interface ImageHandoffProps {
  message: ChatMessage;
  busy: boolean;
  onRecover?: (file: File) => Promise<void>;
}

export function ImageHandoffCard({message,busy,onRecover}: ImageHandoffProps) {
  const job = message.imageJob;
  const mascot = useMascotMode();
  if (!job) return null;
  const {flow, agent, status} = job;
  const generated = status === 'generated';
  const label = generated ? tr("已生成图片") : status === 'declined' ? tr("已取消生图") : tr("未生成图片");
  const reason = job.reason && <div role="status" className="text-xs text-warn break-words">{tr(job.reason)}</div>;
  if (!flow) return <div className="mt-2 space-y-1.5" data-image-job={status}>
    <div className="flex gap-1.5 items-center text-xs text-ink-secondary">
      <AgentDot agent={agent} size="sm" />
      <span>{agentMeta(agent).name}</span>
      <span className={status==='failed'?'text-warn':''}>{label}</span>
    </div>
    {reason}
  </div>;

  const waiting = flow.state === 'waiting';
  const recovered = flow.state === 'recovered';
  const team = [...new Set(flow.recipients)].map(id => agentMeta(id).name).join(' · ');
  return <section className="mt-2 space-y-2 rounded-xl border border-line px-3 py-2.5 text-xs leading-relaxed text-ink-secondary [overflow-wrap:anywhere]"
    data-image-job={status} data-image-flow={flow.state} aria-label={tr("图片交接")}>
    <div className="flex flex-wrap gap-x-2 gap-y-1 items-center">
      <div className="inline-flex items-center gap-1.5 min-w-0">
        {recovered ? <ImageUp size={16} className="text-ok shrink-0"/> :
          mascot === 'always' ? <AgentSprite agent={agent} size={24} state={waiting?'thinking':'done'}/> :
          <AgentDot agent={agent} size="sm"/>}
        <strong className="text-ink">{recovered ? tr("你提供的图片") : agentMeta(agent).name}</strong>
      </div>
      <span className={waiting?'text-warn':'inline-flex items-center gap-1 text-ok'}>
        {!waiting && <CheckCircle2 size={13}/>}
        {waiting ? (generated ? tr("图片尚未通过核验") : label) :
          recovered ? tr("已恢复原计划") : tr("图片已核验并加入计划")}
      </span>
      {(!!team || flow.tasks>0) && <span className="inline-flex min-w-0 items-center gap-1.5">
        <ArrowRight size={13} className="shrink-0"/>
        <span>{[team, flow.tasks === 1 ? tr("1 项任务") : flow.tasks > 0 && tr("{0} 项任务",flow.tasks)].filter(Boolean).join(' · ')}</span>
      </span>}
    </div>
    <p>{nextAction(message)}</p>
    {waiting && reason}
    <ImageEvidence job={job}/>
    {onRecover && canRecover(message) &&
      <Recovery key={recoveryScope(message)} busy={busy} onRecover={onRecover}/>}
  </section>;
}

function ImageEvidence({job}:{job:CreativeReceipt}) {
  const {finish,evidence,state} = job.flow!;
  if (!finish && !evidence && (state==='waiting' || !job.reason)) return null;
  const source = evidence === 'workspace' ? tr("工作目录中的图片") : evidence === 'tool' ? tr("工具返回的图片") : '';
  const result = finish === 'completed' ? tr("生图流程已结束") : finish === 'early' ? tr("生图流程提前结束") :
    finish === 'timeout' ? tr("生图流程超时") : finish === 'late-failure' ? tr("生图工具随后报告失败") : '';
  return <details>
    <summary className="cursor-pointer hover:text-ink">{tr("生图记录")}</summary>
    <div className="pt-1 select-text">
      <p>{[agentMeta(job.agent).name, source, result].filter(Boolean).join(' · ')}</p>
      {state !== 'waiting' && job.reason && <p className="text-warn">{tr(job.reason)}</p>}
    </div>
  </details>;
}

type RecoveryProps = {busy:boolean; onRecover:(file:File)=>Promise<void>};
type Preview = {file:File; url:string};
function Recovery({busy,onRecover}: RecoveryProps) {
  const input = useRef<HTMLInputElement>(null);
  const ticket = useRef(0);
  const sending = useRef(false);
  const localUrl = useRef<string | undefined>(undefined);
  const [preview,show] = useState<Preview>();
  const [phase,setPhase] = useState<'idle'|'reading'|'ready'|'saving'|'saved'>('idle');
  const [error,fail] = useState('');
  const locked = busy || phase==='saving' || phase==='saved';
  // A file read can finish just before a project change, before React has
  // committed the preview. Own the URL from creation, even in that gap.
  function release() {
    if (localUrl.current) URL.revokeObjectURL(localUrl.current);
    localUrl.current=undefined;
  }
  useLayoutEffect(() => () => { ++ticket.current; release(); }, []);

  function reset() {
    ++ticket.current;
    release();
    fail('');
    show(undefined);
    setPhase('idle');
  }
  function invalid() {
    reset();
    fail(tr("请选择一张可打开的 PNG、JPG 或 WebP 图片，大小不超过 20 MB。"));
  }
  async function choose(files: File[]) {
    if (locked || sending.current || !files.length) return;
    reset();
    if (files.length!==1) return invalid();
    const id=ticket.current;
    setPhase('reading');
    try {
      const file=await recoveryImage(files[0]);
      if (id!==ticket.current) return;
      localUrl.current=URL.createObjectURL(file);
      show({file,url:localUrl.current});
    } catch { if (id===ticket.current) invalid(); }
  }
  async function confirm() {
    if (locked || sending.current || !preview || preview.url!==localUrl.current || phase!=='ready') return;
    sending.current=true;
    const id=ticket.current;
    fail('');
    setPhase('saving');
    try {
      await onRecover(preview.file);
      if (id===ticket.current) setPhase('saved');
    } catch {
      if (id!==ticket.current) return;
      sending.current=false;
      setPhase('ready');
      fail(tr("未能恢复原计划。请核对当前项目、对话和图片后重试。"));
    }
  }
  return <div className="space-y-2">
    <input type="file" hidden ref={input} accept=".png,.jpg,.jpeg,.webp" disabled={locked}
      onChange={e=>{void choose(Array.from(e.currentTarget.files ?? []));e.currentTarget.value='';}}/>
    {preview && <div className="flex items-center gap-3 rounded-lg bg-canvas p-2">
      <img key={preview.url} src={preview.url} alt={preview.file.name}
        onLoad={()=>{if (preview.url===localUrl.current && !sending.current) setPhase('ready');}}
        onError={()=>{if (preview.url===localUrl.current && !sending.current) invalid();}}
        className="w-24 h-20 rounded-md object-contain bg-hover shrink-0"/>
      <div className="flex-1 min-w-0">
        <p title={preview.file.name} className="font-medium text-ink truncate">{preview.file.name}</p>
        <p>{sizeLabel(preview.file.size)}</p>
      </div>
      <Button size="sm" type="button" variant="ghost" aria-label={tr("移除所选图片")} disabled={locked}
        onClick={reset}><X size={15}/></Button>
    </div>}
    {error && <p role="alert" className="text-warn">{error}</p>}
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
      <Button type="button" size="sm" onClick={()=>input.current?.click()} disabled={locked}>
        <ImagePlus size={14}/>{preview ? tr("更换图片") : tr("选择本机图片")}
      </Button>
      {preview && <Button type="button" size="sm" variant="primary" disabled={locked || phase!=='ready'}
        onClick={()=>void confirm()}>{phase==='saving' ? tr("正在恢复计划…") :
        phase==='saved' ? tr("等待计划更新…") : tr("用此图恢复原计划")}</Button>}
      <span className="text-ink-muted">{preview ? tr("只恢复计划，执行前仍需确认。") : tr("PNG、JPG 或 WebP，最多 20 MB")}</span>
    </div>
  </div>;
}
