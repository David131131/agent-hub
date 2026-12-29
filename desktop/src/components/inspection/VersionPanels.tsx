import { tr } from '../../i18n/index.js';
import { checkDetail, checkTitle } from '../../i18n/checks914.js';
import { checkEvidence } from '../briefs/result';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useWorkbench } from '../workbench';
import { Maximize2, Columns2 } from 'lucide-react';
import type { Delivery } from '../../shared/types';
import type { HubClient } from '../../shared/client';
import type { Artifact } from '../../shared/artifacts';
import { Button } from '../ui/Button';
import { ReviewDialog, FilePatchView } from '../ReviewDialog';
import { Reader } from '../deliverables/Reader';
import { selectStyle } from '../deliverables/Panel';
import type { ChangeList } from '../../../electron/diff';
import { filesForVersion, type Inspection } from './model';
import { ContinueHere, type DraftDock } from './ContinueHere';
import type { ActionDock } from './RoundActions';
import { checkExcerpt } from './draftVersion';
import { FileReference } from './FileReference';

export interface InspectionProps {
  projectKey?: string;
  progressDock?: (node:import('../workSessions/WorkScene').ActivityDock|null)=>void;
  leadProgress?: React.ReactNode;
  projectStatus?: import('../../shared/types').ProjectChanges;
  refreshStatus?: () => void;
  target: Inspection;
  client: HubClient;
  dock: (slot: ActionDock | null) => void;
  close: () => void;
  review: (id: string) => void;
  history: (id?: string, file?: Artifact) => void;
  preview: (runId?: string, file?: Artifact) => void;
  draftDock: (slot: DraftDock | null) => void;
  leadDraft: (text: string) => void;
  changed: () => void;
}

export function Changes({
  client,
  id,
  d,
  changed,
  review,
  ...rest
}: InspectionProps & { id: string; d: Delivery }) {
  const region=useRef<HTMLDivElement>(null);
  const editor = useWorkbench()?.editor;
  const [list, set] = useState<ChangeList>();
  const [issue, fail] = useState('');
  const [selected, pick] = useState('');
  const [diff, show] = useState(false);
  const [mismatch, markMismatch] = useState(false);
  const range = d.comparison;
  const available = range && d.outcome !== 'discarded' && client.changeList;
  useEffect(() => {
    if (!available || !range) return;
    let live = true;
    client.changeList!(id).then(
      (next) => {
        if (!live) return;
        if (next.head !== range.head || next.base !== range.base) fail(tr("版本已变化，请刷新后重新核对。"));
        else set(next);
      },
      () => {
        if (live) fail(tr("无法读取这份差异，请核对原项目和版本。"));
      },
    );
    return () => {
      live = false;
    };
  }, [id, range, client, available]);
  const file = list?.files.find((f) => f.name === selected);
  return (
    <div ref={region} className="flex flex-col min-h-0 flex-1">
      <div className="space-y-2 p-4 shrink-0">
        {issue && (
          <p className="text-warn" role="alert">
            {issue}
          </p>
        )}
        {list ? (
          <>
            <div className="flex items-center gap-2">
              <span className="flex-1">{list.files.length===1 ? tr("1 个改动文件") : list.files.length+tr(" 个改动文件")}</span>
              {file && range && d.outcome==='pending' && editor && !file.binary && !file.restricted &&
                <Button size="sm" variant="ghost" onClick={()=>editor.open({
                  path:file.name, candidate:{runId:id,head:range.head},compare:true,deleted:file.status==='D',
                })}><Columns2 size={13}/>{tr("并排对比")}</Button>}
              {client.decideReview && (
                <Button
                  size="sm"
                  variant={d.outcome === 'pending' ? 'primary' : 'secondary'}
                  onClick={() => show(true)}
                >
                  {d.outcome === 'pending' ? tr("审阅改动") : tr("完整差异")}
                </Button>
              )}
            </div>
            <div className="overflow-auto max-h-[24vh] space-y-0.5">
              {list.files.map((f) => (
                <button
                  type="button"
                  className={
                    'flex items-center w-full gap-2 rounded-md p-2 hover:bg-hover cursor-pointer ' +
                    (selected === f.name ? 'bg-active' : '')
                  }
                  aria-pressed={selected === f.name}
                  key={f.name}
                  onClick={() => pick(f.name)}
                >
                  <span className="text-ink-muted">
                    {{ A: tr("新增"), M: tr("修改"), D: tr("删除"), T: tr("类型") }[f.status]}
                  </span>
                  <span className="flex-1 truncate text-left" title={f.name}>
                    {f.name}
                  </span>
                  {!f.binary && !f.restricted && (
                    <span className="tabular-nums">
                      <span className="text-ok">+{f.added}</span> <span className="text-err">−{f.removed}</span>
                    </span>
                  )}
                </button>
              ))}
            </div>
            {!selected && !!list.files.length && <p className="text-ink-muted">{tr("选择文件查看差异。")}</p>}
          </>
        ) : !available || issue ? (
          <div className="overflow-auto max-h-[38vh] space-y-1">
            {d.verification.files.map((name) => (
              <p key={name} className="break-all select-text">
                {name}
              </p>
            ))}
            <p className="text-ink-muted">{tr("这次没有可查看的逐行差异。")}</p>
          </div>
        ) : (
          <p role="status">{tr("正在读取改动…")}</p>
        )}
        {file && !file.restricted && !mismatch && (
          <FileReference key={file.name} kind="diff" region={region} {...rest} client={client} delivery={d} reference={tr("文件 ") + JSON.stringify(file.name)} />
        )}
        <button className="text-ink-secondary hover:text-ink cursor-pointer" onClick={() => review(id)}>
          {tr("交付记录")}{d.published || d.undoKey ? tr("与撤销") : ''} →
        </button>
      </div>
      {file && client.filePatch && <FilePatchView key={file.name} id={id} file={file} client={client} range={range} onMismatch={()=>markMismatch(true)} />}
      {diff && list && (
        <ReviewDialog
          id={id}
          delivery={d}
          initialFile={file?.name}
          close={() => show(false)}
          onChanged={changed}
        />
      )}
    </div>
  );
}

export function Checks({ target, d, dock, review, ...rest }: InspectionProps & { d: Delivery }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (target.kind !== 'work' || !target.runId || !ref.current || d.outcome !== 'pending') return;
    dock({ sessionId: target.id, runId: target.runId, head: d.comparison?.head, node: ref.current });
    return () => dock(null);
  }, [target, d, dock]);
  const v = d.verification;
  const checks = v.checks ?? [];
  const failures=checks.filter(c=>c.state==='failed');
  const [selected,pick]=useState(0);
  const [withOutput,include]=useState(false);
  const chosen=failures[selected];
  const excerpt=checkExcerpt(chosen?.detail);
  const labels = { passed: tr("通过"), skipped: tr("已跳过"), failed: tr("失败"), existing: tr("已有问题") };
  return (
    <div className="p-4 space-y-3 overflow-auto">
      <h3 className="text-[13px] font-medium">{checkEvidence(checks, v.status).label}</h3>
      {!checks.length && <p className="text-ink-secondary">{tr("这个版本没有记录检查结果。")}</p>}
      {checks.map((c, i) => (
        <details key={i} className="py-1.5 border-b border-line" open={c.state === 'failed'}>
          <summary className="cursor-pointer break-words">
            <span
              className={
                'float-right pl-2 ' +
                (c.state === 'passed' ? 'text-ok' : c.state === 'failed' ? 'text-err' : 'text-warn')
              }
            >
              {labels[c.state]}
            </span>
            {checkTitle(c.name)}
          </summary>
          <pre className="p-2 whitespace-pre-wrap break-all mt-2 bg-canvas rounded-lg max-h-48 overflow-auto select-text">
            {checkDetail(c) || tr("无详细输出")}
          </pre>
        </details>
      ))}
      {chosen && (target.kind==='lead' || (target.kind==='work' && !target.group && target.runId===target.candidateId &&
        d.outcome==='pending' && d.comparison?.head===target.head)) && <div className="space-y-2">
        {failures.length>1 && <label className="flex items-center gap-2">
          <span className="shrink-0">{tr("引用失败项")}</span>
          <select aria-label={tr("引用失败项")} value={selected}
            className={selectStyle+' flex-1'} onChange={e=>{pick(+e.target.value);include(false);}}>
            {failures.map((item,i)=><option key={i} value={i}>{i+1} · {checkTitle(item.name)}</option>)}
          </select>
        </label>}
        {excerpt ? <label className="flex items-center gap-2 cursor-pointer">
          <input type="checkbox" checked={withOutput} onChange={e=>include(e.target.checked)}/>
          {tr("附上这项检查的输出（最多 1600 字）")}
        </label> : chosen.detail ? <p className="text-ink-muted">{tr("输出可能含有敏感信息，只能引用检查名称。")}</p> : null}
        <ContinueHere
          {...rest}
          target={target}
          delivery={d}
          reference={tr("失败的检查 ") + JSON.stringify(chosen.name)}
          excerpt={withOutput ? excerpt : undefined}
        />
      </div>}
      <div ref={ref} className="empty:hidden space-y-2" data-inspection-actions="" />
      <Button size="sm" onClick={() => review(target.runId!)}>
        {tr("查看完整记录")}{v.repairs?.length ? tr("与修复过程") : ''}
      </Button>
    </div>
  );
}

export function Preview({ target, client, d, preview, history, ...rest }: InspectionProps & { d?: Delivery }) {
  const region=useRef<HTMLDivElement>(null);
  const [items, set] = useState<Artifact[]>();
  const [note, warn] = useState('');
  const [chosen, pick] = useState('');
  const id = target.runId;
  const candidate = d?.outcome === 'pending';
  useEffect(() => {
    if (!client.listArtifacts) {
      set([]);
      return;
    }
    let live = true;
    const { dir, runId } = target;
    const query = { dir, runId, ...(target.kind === 'lead' ? { conversationId: target.id } : {}) };
    client.listArtifacts(query).then(
      (data) => {
        if (!live) return;
        const files = filesForVersion(target, d, data);
        if (!files) warn(tr("当前版本已变化，请重新打开检查栏。"));
        else if (data.warnings.length) warn(data.warnings[0]);
        set(files ?? []);
      },
      () => {
        if (live) {
          warn(tr("暂时无法读取对应版本。"));
          set([]);
        }
      },
    );
    return () => {
      live = false;
    };
  }, [target, d, client]);
  const item = items?.find((a) => a.id === chosen) ?? items?.[0];
  return (
    <div ref={region} className="flex-1 flex flex-col min-h-0 gap-3 py-3 px-4">
      {note && <p className="text-warn break-words max-h-20 overflow-auto">{note}</p>}
      {item && (
        <select
          className={selectStyle}
          value={item.id}
          aria-label={tr("预览文件")}
          onChange={(e) => pick(e.target.value)}
        >
          {items?.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
      )}
      {item ? (
        <div className="min-h-0 flex-1 flex overflow-hidden rounded-xl border border-line">
          <Reader key={item.id} client={client} item={item} />
        </div>
      ) : (
        <p className="text-ink-secondary">
          {!items ? tr("正在查找可预览的文件…") : !id ? tr("暂无可预览的文件。") :
            candidate ? tr("该版本没有可用的预览文件。") : tr("这次交付没有可用的历史快照。切换到当前项目可查看现有文件。")}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {item && (
          <FileReference key={JSON.stringify([item.id,item.revision])} kind="preview" region={region} {...rest} client={client} target={target} delivery={d} artifact={item} reference={tr("文件 ") + JSON.stringify(item.name)} />
        )}
        {client.projectPreviews && (!id || (candidate && item)) && (
          <Button size="sm" onClick={() => preview(id, item)}>
            <Maximize2 size={13} />
            {tr("打开")}{!id ? tr("项目") : tr("候选")}{tr("预览")}
          </Button>
        )}
        {client.listArtifacts && (
          <Button size="sm" onClick={() => history(id, item)}>
            {item ? tr("查看成果与导出") : tr("查看全部成果")}
          </Button>
        )}
      </div>
    </div>
  );
}
