import { tr } from '../i18n/index.js';
import { useReviewRecovery } from './useReviewRecovery';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  FileDiff,
  GitCompareArrows,
  Loader2,
  RotateCcw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type { ChangeFile, ChangeList, FilePatch } from '../../electron/diff';
import type { ReviewAction } from '../../../src/core/review';
import type { Delivery } from '../shared/types';
import { agentShortName } from '../shared/routing';
import { diffLines } from '../shared/diffLines';
import { Button } from './ui/Button';
import { checkEvidence } from './briefs/result';
import { matchesPatch } from './inspection/model';

const label = { get A() { return tr("新增"); }, get D() { return tr("删除"); }, get M() { return tr("修改"); }, get T() { return tr("类型"); } };
function Counts({ files }: { files: ChangeFile[] }) {
  const plus = files.reduce((n, f) => n + f.added, 0);
  const minus = files.reduce((n, f) => n + f.removed, 0);
  return (
    <span className="inline-flex gap-2 font-mono tabular-nums text-[11.5px] shrink-0">
      <span className="text-ok">+{plus}</span>
      <span className="text-err">−{minus}</span>
    </span>
  );
}

export function FilePatchView({ id, file, task, client=window.agentHub, range, onMismatch }: {
  id: string; file: ChangeFile; task?: string;
  onMismatch?:()=>void;
  range?: Pick<ChangeList, 'base' | 'head'>;
  client?: Pick<import('../shared/client').HubClient, 'filePatch'>;
}) {
  const scope = JSON.stringify([id, task, file.name, range?.base, range?.head]);
  const [result, set] = useState<{scope: string; patch?: FilePatch; error?: string}>();
  const patch = result?.scope === scope ? result.patch : undefined;
  const error = result?.scope === scope ? result.error : undefined;
  useEffect(() => {
    if (file.binary || file.restricted) return;
    let alive = true;
    void client!.filePatch!(id, file.name, task)
      .then((p) => {
        if (!alive) return;
        if (matchesPatch(range, p)) set({ scope, patch:p });
        else {
          onMismatch?.();
          set({ scope, error: tr("版本已变化，请刷新后重新核对。") });
        }
      })
      .catch((e) => {
        if (alive) set({ scope, error: e.message });
      });
    return () => {
      alive = false;
    };
  }, [id, file.name, task, file.binary, file.restricted, client, scope]);
  const note = file.restricted
    ? tr("此路径可能含有敏感信息，已隐藏内容。")
    : file.binary
      ? tr("二进制文件没有逐行差异，可在成果预览中检查支持的文件。")
      : error;
  if (note || !patch)
    return (
      <div
        role="status"
        className={'flex items-center justify-center flex-1 text-[13px] p-6 ' + (error ? 'text-err' : 'text-ink-muted')}
      >
        {note || tr("正在读取改动…")}
      </div>
    );
  const rows = diffLines(patch.text);
  const truncated = patch.truncated || patch.text.split('\n').length > 3001;
  return (
    <>
      {truncated && (
        <div className="bg-warn-soft text-warn px-4 py-2 text-xs">
          {tr("内容过长，仅显示开头部分。采纳将包含整个文件，请先核对完整改动。")}
        </div>
      )}
      <div className="flex-1 overflow-auto select-text py-2" tabIndex={0} aria-label={tr("逐行差异")}>
        <div data-file-material="" className="w-full font-mono text-[12.5px] leading-[22px]">
          {rows.map(({ line, before, after, kind }, i) => (
            <div
              key={i}
              className={
                'flex whitespace-pre-wrap break-all pr-4 ' +
                (kind === 'add'
                  ? 'bg-ok-soft'
                  : kind === 'remove'
                    ? 'bg-err-soft'
                    : kind === 'meta'
                      ? 'text-ink-muted bg-hover'
                      : '')
              }
            >
              <div
                className="select-none shrink-0 flex text-ink-muted text-[11px] text-right mr-3 border-r border-line pr-3"
                aria-hidden="true"
              >
                <span className="w-[6ch]">{before}</span>
                <span className="w-[6ch]">{after}</span>
              </div>
              <span className={kind === 'add' ? 'text-ok' : kind === 'remove' ? 'text-err' : ''}>
                {line === '\\ No newline at end of file' ? tr("文件末尾没有换行符") : line}
              </span>
            </div>
          ))}
        </div>
      </div>
    </>
  );
}

interface Props {
  id: string;
  delivery: Delivery;
  initialTask?: string;
  initialFile?: string;
  unconfirmedWork?: boolean;
  close: () => void;
  onChanged?: () => void;
}
export function ReviewDialog(props: Props) {
  const { id, delivery: d } = props;
  return <ReviewContent key={JSON.stringify([id, d.comparison?.base, d.comparison?.head, d.outcome])} {...props} />;
}

function ReviewContent({ id, delivery: d, initialTask, initialFile, unconfirmedWork, close, onChanged }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [task, setTask] = useState(initialTask);
  const [selected, setSelected] = useState(initialFile);
  const [query, setQuery] = useState('');
  const [visible, setVisible] = useState(200);
  const [list, setList] = useState<ChangeList>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = d.outcome === 'pending';
  const checks = checkEvidence(d.verification.checks ?? [], d.verification.status);
  const [mismatch,markMismatch]=useState(false);
  const deciding = useRef(false);
  const { recovery, recheck } = useReviewRecovery(id, pending || d.published);
  const range = d.comparison!;
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    let alive = true;
    setError('');
    setList(undefined);
    void window.agentHub!.changeList!(id, task)
      .then((result) => {
        if (!alive) return;
        if (!task && (range.head !== result.head || range.base !== result.base))
          throw new Error(tr("候选版本已变化，请重新打开记录。"));
        setList(result);
      })
      .catch((e) => {
        if (alive) setError(e.message);
      });
    return () => {
      alive = false;
    };
  }, [task, id, range.head, range.base]);
  const files = list?.files.filter((f) => f.name.toLowerCase().includes(query.trim().toLowerCase())) ?? [];
  const missing = !!(selected && list && !list.files.some((f) => f.name === selected));
  const historical = !!unconfirmedWork && pending && !recovery;
  const blocked=historical || checks.failed || mismatch || missing;
  const current = files.find((f) => f.name === selected) ?? (missing && !query ? undefined : files[0]);
  const position = current ? files.indexOf(current) : -1;
  const activeFile = useRef<HTMLButtonElement>(null);
  const visibleCount = Math.max(visible, position + 1);
  useEffect(() => {
    activeFile.current?.scrollIntoView({ block: 'nearest' });
  }, [current, position]);
  const switchTask = (value?: string) => {
    setSelected(undefined);
    setVisible(200);
    setQuery('');
    setList(undefined);
    setTask(value);
  };
  const decide = async (action: ReviewAction) => {
    if (busy || deciding.current || (action==='accept' && blocked)) return;
    deciding.current = true;
    setBusy(true);
    setError('');
    try {
      const next = await window.agentHub!.decideReview!(id, range.head, action);
      if (next && dialog.current?.isConnected) {
        onChanged?.();
        close();
      }
    } catch (e) {
      recheck();
      setError((e as Error).message);
    } finally {
      deciding.current = false;
      setBusy(false);
    }
  };
  return createPortal(
    <dialog
      ref={dialog}
      aria-labelledby="review-heading"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
      onKeyDown={(e) => e.stopPropagation()}
      className="app-no-drag fixed m-auto p-0 w-[94vw] max-w-[1280px] h-[86vh] max-h-[960px] overflow-hidden rounded-2xl border border-line shadow-2xl text-ink bg-surface backdrop:bg-black/30 backdrop:backdrop-blur-[3px]"
    >
      <div className="h-full flex flex-col text-[12.5px]">
        <header className="flex items-center gap-3 px-5 py-4 border-b border-line">
          <GitCompareArrows size={19} />
          <div className="mr-auto">
            <h2 id="review-heading" className="text-[15px] font-semibold">
              {pending ? tr("审阅改动") : tr("查看改动")}
            </h2>
            <div className="text-[11px] font-mono text-ink-muted mt-0.5 select-text">
              {id} · {(list ?? range).base.slice(0, 8)} → {(list ?? range).head.slice(0, 8)}
            </div>
          </div>
          <select
            aria-label={tr("按任务查看")}
            className="max-w-[40%] truncate bg-hover text-ink rounded-lg px-2 py-1.5 border border-line"
            value={task ?? ''}
            disabled={busy}
            onChange={(e) => switchTask(e.target.value || undefined)}
          >
            <option value="">{tr("全部改动 · 最终版本")}</option>
            {list?.tasks.map((t) => (
              <option key={t.id} value={t.id}>
                {t.id} · {agentShortName(t.agent)} · {t.title}
              </option>
            ))}
          </select>
          <Button variant="ghost" size="sm" aria-label={tr("关闭改动对比")} onClick={close} disabled={busy}>
            <X size={16} />
          </Button>
        </header>
        <div className="flex flex-1 min-h-0">
          <aside className="w-[29%] min-w-[220px] max-w-[340px] bg-canvas border-r border-line flex flex-col">
            <div className="p-3 border-b border-line space-y-3">
              <div className="flex justify-between items-center px-1">
                <b>{tr("改动文件 ")}{list?.files.length ?? '…'}</b>
                {list && <Counts files={list.files} />}
              </div>
              <label className="flex gap-2 items-center bg-surface border border-line px-2.5 rounded-lg focus-within:border-line-strong">
                <Search className="text-ink-muted" size={14} />
                <input
                  aria-label={tr("搜索文件")}
                  placeholder={tr("搜索文件")}
                  value={query}
                  onChange={(e) => {
                    setVisible(200);
                    setQuery(e.target.value);
                  }}
                  className="py-1.5 min-w-0 flex-1 outline-none"
                />
              </label>
            </div>
            <nav aria-label={tr("改动文件")} className="flex-1 min-h-0 overflow-auto p-2 space-y-1">
              {list && !files.length && <div className="p-3 text-ink-muted">{tr("没有匹配的文件")}</div>}
              {files.slice(0, visibleCount).map((f) => (
                <button
                  key={f.name}
                  ref={current === f ? activeFile : undefined}
                  aria-pressed={current === f}
                  title={f.name}
                  onClick={() => setSelected(f.name)}
                  className={
                    'w-full flex items-center gap-2 px-2 py-2.5 cursor-pointer rounded-lg text-left ' +
                    (current === f ? 'bg-active' : 'hover:bg-hover')
                  }
                >
                  <span
                    className={
                      'text-[10px] font-medium px-1 py-0.5 rounded shrink-0 ' +
                      (f.status === 'A'
                        ? 'bg-ok-soft text-ok'
                        : f.status === 'D'
                          ? 'bg-err-soft text-err'
                          : 'bg-surface text-ink-secondary border border-line')
                    }
                  >
                    {label[f.status]}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{f.name.split('/').at(-1)}</span>
                    {f.name.includes('/') && (
                      <span className="block truncate text-ink-muted text-[11px] mt-0.5">
                        {f.name.slice(0, f.name.lastIndexOf('/'))}
                      </span>
                    )}
                  </span>
                  {f.binary ? <span className="text-[10px] text-ink-muted">{tr("二进制")}</span> : <Counts files={[f]} />}
                </button>
              ))}
              {files.length > visibleCount && (
                <Button size="sm" className="w-full" onClick={() => setVisible(visibleCount + 200)}>
                  {tr("显示更多文件（剩余 ")}{files.length - visibleCount}）
                </Button>
              )}
            </nav>
          </aside>
          <main className="flex flex-col min-w-0 flex-1">
            {current ? (
              <>
                <div className="flex items-center gap-2 py-2 px-4 border-b border-line">
                  <FileDiff size={15} className="shrink-0" />
                  <span className="font-mono truncate select-text" title={current.name}>
                    {current.name}
                  </span>
                  <div className="ml-auto flex shrink-0 items-center gap-1">
                    <span className="text-[11.5px] text-ink-muted tabular-nums mr-1">
                      {position + 1} / {files.length}
                    </span>
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={tr("上一个文件")}
                      title={tr("上一个文件")}
                      disabled={position === 0}
                      onClick={() => setSelected(files[position - 1].name)}
                    >
                      <ChevronLeft size={15} />
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={tr("下一个文件")}
                      title={tr("下一个文件")}
                      disabled={position === files.length - 1}
                      onClick={() => setSelected(files[position + 1].name)}
                    >
                      <ChevronRight size={15} />
                    </Button>
                  </div>
                </div>
                <FilePatchView key={JSON.stringify([id, task, current.name])} id={id} file={current} task={task} range={list} onMismatch={()=>markMismatch(true)} />
              </>
            ) : (
              <div className="m-auto text-ink-muted">
                {!list && !error ? (
                  <Loader2 size={18} className="animate-spin" />
                ) : missing ? (
                  tr("该文件没有单独的合并差异，请从左侧选择文件。")
                ) : (
                  tr("请选择文件")
                )}
              </div>
            )}
          </main>
        </div>
        {error && (
          <div role="alert" className="bg-err-soft text-err px-5 py-2 select-text break-all">
            {error}
          </div>
        )}
        <footer className="flex gap-2 items-center px-5 py-3.5 border-t border-line">
          <div className="flex-1 text-ink-secondary">
            {task ? (
              tr("当前只显示这个任务合并时产生的改动。")
            ) : recovery ? (
              <span className="text-warn">{recovery.reason}</span>
            ) : historical ? (
              <span className="text-warn">{tr("无法确认这是最新版本。可对照改动，请回到原工作会话核对。")}</span>
            ) : pending ? (
              <>
                {mismatch && <strong className="text-err mr-2">{tr("版本已变化，请刷新后重新核对。")}</strong>}
                {!checks.passed && <strong className={checks.failed ? 'text-err mr-2' : 'text-warn mr-2'}>{checks.label}</strong>}
                {range.incomplete ? <strong className="text-warn mr-2">{tr("部分任务未完成")}</strong> : null}
                {tr("原项目尚未更新。采纳会应用全部改动。")}
              </>
            ) : d.published ? (
              tr("已采纳 · 撤销前会检查项目是否有新改动。")
            ) : d.outcome === 'reverted' ? (
              tr("已撤销 · 此处展示当时的改动。")
            ) : (
              tr("仅供查看，无法直接采纳。")
            )}
          </div>
          {task ? (
            <Button onClick={() => switchTask()}>{tr("返回全部改动")}</Button>
          ) : recovery ? (
            <>
              <Button disabled={busy} onClick={recheck}>
                {tr("重新核对")}
              </Button>
              {recovery.actions.map((action) => (
                <Button
                  key={action}
                  variant={action === 'accept' ? 'primary' : 'secondary'}
                  disabled={busy || (action==='accept' && blocked)}
                  onClick={() => void decide(action)}
                >
                  {action === 'accept'
                    ? recovery.actions.includes('undo')
                      ? tr("补记采纳")
                      : tr("重新采纳")
                    : action === 'undo'
                      ? tr("恢复原文件")
                      : tr("丢弃候选版本")}
                </Button>
              ))}
            </>
          ) : pending ? (
            <>
              <Button variant="danger" disabled={busy} onClick={() => void decide('discard')}>
                <Trash2 size={14} />
                {tr("丢弃")}
              </Button>
              <Button variant="primary" disabled={busy || !list?.files.length || blocked} onClick={() => void decide('accept')}>
                <Check size={15} />
                {busy ? tr("处理中…") : historical ? tr("此记录无法采纳") : checks.failed ? tr("检查失败，需先修正") : tr("采纳全部改动")}
              </Button>
            </>
          ) : d.published ? (
            <Button disabled={busy} onClick={() => void decide('undo')}>
              <RotateCcw size={14} />
              {tr("撤销本次改动")}
            </Button>
          ) : (
            <Button onClick={close}>{tr("关闭")}</Button>
          )}
        </footer>
      </div>
    </dialog>,
    document.body,
  );
}
