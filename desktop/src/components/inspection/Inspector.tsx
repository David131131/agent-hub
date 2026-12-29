import { tr } from '../../i18n/index.js';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Browser as ProjectBrowser } from "../workSessions/ProjectFiles";
import { useWorkbench } from '../workbench';
import { useSourceQuote } from "./SourceDraft";
import { FolderTree, Activity, BookOpen, CheckCircle2, FileDiff, History, RefreshCw, X } from 'lucide-react';
import type { Delivery } from '../../shared/types';
import { Button } from '../ui/Button';
import { selectStyle } from '../deliverables/Panel';
import { confirmedDelivery, versionName, type Section } from './model';
import { Changes, Checks, Preview, type InspectionProps } from './VersionPanels';

const sections = [
  ['changes', '改动', FileDiff],
  ['checks', '检查', CheckCircle2],
  ['preview', '预览', BookOpen],
] as const;

export function Inspector(props: InspectionProps) {
  const { target, client, close, history } = props;
  const files = useWorkbench()?.editor;
  const isWork=target.kind==='work' && !target.group && !target.tab && !!target.runId;
  const hasProgress=isWork || (target.live && target.kind==='lead');
  const [tab, choose] = useState<Section|'progress'|'files'>(target.tab ?? (hasProgress && (target.live || !target.head) ? 'progress' : target.runId ? 'changes' : 'preview'));
  const [current, project] = useState(!target.runId);
  const wasRunning = useRef(target.live);
  useEffect(()=>{
    if (wasRunning.current && !target.live && target.head && isWork && !current && tab==='progress') {
      choose('changes');
    }
    wasRunning.current=target.live;
  },[target.live,target.head,isWork,current,tab]);
  const [tick, refresh] = useState(0);
  const [version, set] = useState<{ d?: Delivery; error?: string }>();
  const id = target.runId;
  const slot=useRef<HTMLDivElement>(null);
  useLayoutEffect(()=>{
    if(tab!=='progress' || !slot.current || !props.progressDock || !isWork)return;
    props.progressDock({id:target.id,runId:id,node:slot.current,close});
    return ()=>props.progressDock?.(null);
  },[isWork,tab,props.progressDock,id,target.id,close]);
  const quote = useSourceQuote(target,props.leadDraft,close);
  const [visitedFiles,visitFiles]=useState(false);
  const entries=[
    ...(hasProgress && (!current || !id) ? [['progress', '进度', Activity] as const] : []),
    ...(target.live && !id ? [] : sections),
    ...(client.listArtifacts && client.getArtifact ? [['files','文件',FolderTree] as const] : []),
  ];
  const live = useMemo(() => ({ ...target, runId: undefined, head: undefined }), [target]);
  const ref = useRef<HTMLDialogElement>(null);
  const [drawer, setDrawer] = useState(() => matchMedia('(max-width: 1219px)').matches);
  useEffect(() => {
    const query = matchMedia('(max-width: 1219px)');
    const resize = () => setDrawer(query.matches);
    query.addEventListener('change', resize);
    return () => query.removeEventListener('change', resize);
  }, []);
  useLayoutEffect(() => {
    const el = ref.current!;
    const previous = document.activeElement;
    if (drawer) el.showModal();
    el.querySelector<HTMLButtonElement>('[data-close]')?.focus({ preventScroll: true });
    return () => {
      if (drawer) el.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, [drawer]);
  useEffect(() => {
    if (!id || current || target.live || tab==="progress") return;
    let alive = true;
    client.getRunDetail(id).then(
      (detail) => {
        if (!alive) return;
        const d = confirmedDelivery(target, detail);
        set(d ? { d } : { error: tr("这次工作还没有可核对的交付记录，或版本已变化。") });
      },
      () => {
        if (alive) set({ error: tr("读取失败，请重新检查当前项目。") });
      },
    );
    return () => {
      alive = false;
    };
  }, [client, target, id, current, tick, tab==='progress']);
  const d = version?.d;
  const reload = () => {
    set(undefined);
    if(current) props.refreshStatus?.();
    refresh((x) => x + 1);
  };
  const label = d ? versionName(d) : target.kind === 'work' ? tr("本轮工作") : tr("本次交付");
  const candidate = !current && id && d?.outcome==='pending' && !d.published && d.comparison?.head
    ? {runId:id,head:d.comparison.head} : undefined;
  const Container = drawer ? 'dialog' : 'aside';
  return (
    <Container
      ref={ref}
      aria-label={tr("项目检查栏")}
      data-inspector=""
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
          e.stopPropagation();
          e.preventDefault();
          close();
        }
      }}
      className={
        'app-no-drag m-0 p-0 min-h-0 max-h-none max-w-none bg-surface text-ink text-xs border-l border-line ' +
        (drawer
          ? 'fixed inset-y-0 left-auto right-0 h-screen w-[min(460px,93vw)] backdrop:bg-black/25 shadow-2xl'
          : 'relative inset-auto shrink-0 h-full w-[clamp(360px,30vw,510px)]')
      }
    >
      <div className="flex flex-col h-full min-w-0">
        <header className={'flex gap-2 items-center px-4 pb-3 ' + (drawer ? 'pt-6' : 'pt-3')}>
          <strong className="flex-1 text-[13px]">{tab==='progress'?tr("工作进度"):tr("项目检查")}</strong>
          <button
            type="button"
            data-close=""
            aria-label={tr("关闭检查栏")}
            title={tr("关闭检查栏 (Esc)")}
            onClick={close}
            className="cursor-pointer p-1.5 text-ink-secondary hover:text-ink hover:bg-hover rounded-lg"
          >
            <X size={16} />
          </button>
        </header>
        {!(tab==='progress' && !id) && <div className="flex gap-1 items-center px-4 pb-3">
          <select
            aria-label={tr("检查版本")}
            value={current ? 'current' : 'run'}
            className={selectStyle + ' flex-1'}
            onChange={(e) => {
              const v = e.target.value;
              if (v === 'history') return history(id);
              project(v === 'current');
              if (v === 'current') choose('preview');
              else if (target.live) choose('progress');
              else reload();
            }}
          >
            {id && (
              <option value="run">
                {target.group ? tr("组合 · ") : ''}
                {label}
                {d?.comparison?.head ? ' · ' + d.comparison.head.slice(0, 7) : ''}
              </option>
            )}
            <option value="current">{tr("当前项目")}</option>
            <option value="history">{tr("全部成果与历史…")}</option>
          </select>
          <Button size="sm" variant="ghost" title={tr("刷新检查栏")} aria-label={tr("刷新检查栏")} onClick={reload}>
            <RefreshCw size={14} />
          </Button>
          <Button
            size="sm"
            variant="ghost"
            title={tr("全部成果与历史")}
            aria-label={tr("全部成果与历史")}
            onClick={() => history(id)}
          >
            <History size={14} />
          </Button>
        </div>}
        <div className="flex gap-1 px-4 pb-2 border-b border-line" role="group" aria-label={tr("检查栏内容")}>
          {entries.map(([key, name, Icon]) => (
            <button
              key={key}
              type="button"
              aria-pressed={tab === key}
              onClick={() => {
                if (key==='files' && files && (current || candidate)) return files.open({candidate,projectFiles:current});
                if (key==='files' && files && isWork && target.live) return files.open();
                if(key==='files')visitFiles(true);
                choose(key);
              }}
              className={
                'flex-1 flex justify-center items-center gap-1.5 py-1.5 rounded-lg cursor-pointer ' +
                (tab === key ? 'bg-active font-medium' : 'hover:bg-hover text-ink-secondary')
              }
            >
              <Icon size={13} />
              {tr(name)}
            </button>
          ))}
        </div>
        {visitedFiles && current && <div className={tab==='files'?'flex flex-1 min-h-0 flex-col gap-3 p-3':'hidden'}>
          <ProjectBrowser inline client={client} dir={target.dir} close={close} add={quote} member="" disabled={false}/>
        </div>}
        {tab==='files' && !current && <div className="p-4 space-y-3">
          {candidate && files ? <Button size="sm" onClick={()=>files.open({candidate})}>{tr("打开候选文件")}</Button> :
            <p role="status">{version?.error || (!d && !target.live ? tr("正在核对工作版本…") :
              target.live ? tr("本轮仍在进行，完成后可查看结果。") :
              tr("这里保留的是交付记录。请查看当时的成果，或切换到当前项目再打开编辑器。"))}</p>}
          {id && !target.live && <Button size="sm" onClick={()=>history(id)}>{tr("查看本次成果")}</Button>}
        </div>}
        {tab==='files' ? null : tab==='progress' ? (
          target.kind==='lead' ? props.leadProgress : <div className="flex-1 min-h-0" ref={slot} data-progress-dock=""/>
        ) : current ? (
          tab === 'preview' ? (
            <Preview key={tick} {...props} target={live} />
          ) : tab==='changes' && props.refreshStatus ? (
            <LocalChanges status={props.projectStatus} retry={props.refreshStatus}/>
          ) : (
            <div className="p-4 text-ink-secondary space-y-3">
              <p>
                {target.kind === 'consult' ? tr("这是只读咨询。") : tr("此项目暂无检查记录。")}
                {tr("请选择一次交付以查看对应的改动和检查结果。")}
              </p>
              <Button size="sm" onClick={() => history(id)}>
                {tr("查看历史交付")}
              </Button>
            </div>
          )
        ) : target.live ? <p className="text-ink-secondary p-4">{tr("本轮仍在进行，完成后可查看结果。")}</p> : !d || !id ? (
          <p className="text-ink-secondary p-4" role="status">
            {version?.error || tr("正在核对工作版本…")}
          </p>
        ) : (
          <>
            {d.error || d.reviewTaskIds?.length || d.comparison?.incomplete ? (
              <p role="alert" className="m-3 text-warn break-words max-h-24 overflow-auto">
                {d.error || tr("部分改动尚未确认，请先核对交付记录。")}
              </p>
            ) : null}
            {tab === 'changes' ? (
              <Changes {...props} id={id} d={d} />
            ) : tab === 'checks' ? (
              <Checks {...props} d={d} />
            ) : (
              <Preview {...props} d={d} />
            )}
          </>
        )}
      </div>
    </Container>
  );
}

function LocalChanges({status,retry}:{status:InspectionProps['projectStatus'];retry:()=>void}) {
  if(!status) return <p role="status" className="p-4">{tr("正在检查当前项目…")}</p>;
  if(status.kind!=='repository') return <div className="p-4 space-y-2">
    <p>{status.kind==='folder'?tr("这个文件夹没有使用 Git，无法列出本地改动。"):
       status.kind==='timeout'?tr("读取本地改动超时。"):tr("暂时无法读取本地改动。")}</p>
    <Button size="sm" onClick={retry}>{tr("重试")}</Button>
  </div>;
  return <div className="overflow-auto p-4 space-y-3">
    <p>{status.clean?tr("当前项目没有未提交的改动。"):tr("当前项目的本地改动也可能包含你自己编辑的文件。")}</p>
    {status.files.map((file,i)=><div key={i} className="flex items-baseline gap-2">
      <span className="text-ink-secondary shrink-0">{file.status==='??'?tr("新增"):['AA','DD'].includes(file.status)||file.status.includes('U')?tr("冲突"):
        file.status.includes('D')?tr("删除"):file.status.includes('A')?tr("新增"):tr("修改")}</span>
      <code className="select-text break-all">{file.name}</code>
    </div>)}
    {status.limited && <p className="text-warn">{tr("清单不完整，请在项目中核对全部改动。")}</p>}
  </div>;
}
