import { tr } from '../i18n/index.js';
import { useEffect, useRef, useState } from 'react';
import { Check, Copy, FileCode2, GitBranch, Terminal, X } from 'lucide-react';
import { TaskActivity } from './TaskActivity';
import { ReviewDialog } from './ReviewDialog';
import type { LiveTaskRecord, Delivery } from '../shared/types';
import { AgentBadge, TaskStatusPill, TaskTypeBadge } from './ui/Badge';
import { Button } from './ui/Button';

interface LogDrawerProps {
  record: LiveTaskRecord | null;
  waiting?: string;
  runId?: string;
  delivery?: Delivery;
  onClose: () => void;
}

export function LogDrawer({ record, waiting, onClose, runId, delivery }: LogDrawerProps) {
  const [diffFile, setDiffFile] = useState<string>();
  const canDiff = !!(
    record?.mergedRange &&
    delivery?.comparison &&
    delivery.outcome !== 'discarded' &&
    window.agentHub?.changeList
  );
  const [tab, setTab] = useState<'output' | 'detail' | 'steps'>('output');
  const [copied, setCopied] = useState(false);
  const [autoScroll, setAutoScroll] = useState(true);
  const preRef = useRef<HTMLPreElement>(null);

  useEffect(() => {
    if (autoScroll && tab === 'output' && preRef.current) {
      preRef.current.scrollTop = preRef.current.scrollHeight;
    }
  }, [record?.output, autoScroll, tab]);

  useEffect(() => {
    if (!record || diffFile) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, !!record, diffFile]);

  if (!record) return null;

  const copyOutput = () => {
    void navigator.clipboard.writeText(record.output || record.text || '');
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  return (
    <div className="app-no-drag fixed inset-0 z-50 flex justify-end">
      <div className="app-no-drag flex-1 bg-black/15 backdrop-blur-[1px]" onClick={onClose} />
      {canDiff && runId && delivery && diffFile && (
        <ReviewDialog
          id={runId}
          delivery={delivery}
          initialTask={record.task.id}
          initialFile={diffFile}
          close={() => setDiffFile(undefined)}
        />
      )}
      <aside className="app-no-drag w-[560px] max-w-[90vw] h-full bg-surface border-l border-line flex flex-col animate-slide-in elevated-panel">
        {/* Header */}
        <div className="app-no-drag px-5 py-4 border-b border-line flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2 mb-1.5">
              <span className="font-mono text-[11px] font-semibold text-ink-muted bg-hover px-1.5 py-0.5 rounded">
                {record.task.id}
              </span>
              <AgentBadge agent={record.agent} pulse={!waiting && record.status === 'running'} />
              {waiting ? <span className="text-xs text-warn">{waiting}</span> : <TaskStatusPill status={record.status} />}
              <span className="font-mono text-[11px] text-ink-muted tabular-nums ml-auto">
                {!waiting && <TaskActivity record={record} />}
              </span>
            </div>
            <h3 className="text-[15px] font-semibold text-ink leading-snug">{record.task.title}</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="app-no-drag w-8 h-8 rounded-lg flex items-center justify-center text-ink-muted hover:text-ink hover:bg-hover cursor-pointer shrink-0"
            aria-label={tr("关闭抽屉")}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Sub-nav tabs */}
        <div className="px-5 pt-2 border-b border-line flex items-center gap-4">
          <button
            onClick={() => setTab('output')}
            className={`pb-2.5 text-[12.5px] font-medium border-b-2 transition-colors cursor-pointer flex items-center gap-1.5 ${
              tab === 'output' ? 'border-accent text-ink' : 'border-transparent text-ink-muted hover:text-ink'
            }`}
          >
            <Terminal className="w-3.5 h-3.5" />
            {tr("实时输出")}
          </button>
          <button
            onClick={() => setTab('detail')}
            className={`pb-2.5 text-[12.5px] font-medium border-b-2 transition-colors cursor-pointer flex items-center gap-1.5 ${
              tab === 'detail' ? 'border-accent text-ink' : 'border-transparent text-ink-muted hover:text-ink'
            }`}
          >
            <FileCode2 className="w-3.5 h-3.5" />
            {tr("任务详情 & 改动 (")}{record.filesChanged.length})
          </button>
          <button
            onClick={() => setTab('steps')}
            className={
              'cursor-pointer pb-2.5 text-[12.5px] border-b-2 ' +
              (tab === 'steps' ? 'border-accent' : 'border-transparent text-ink-muted')
            }
          >
            {tr("活动与交接")}
          </button>
        </div>

        {/* Warnings / Merge status */}
        {record.error || record.keptBranch ? (
          <div className="px-5 py-3 bg-err-soft border-b border-line space-y-1.5 text-[12px]">
            {record.error ? <div className="text-err font-medium">{record.error}</div> : null}
            {record.keptWorktree && <div className="break-all select-text">{tr("保留目录 · ")}{record.keptWorktree}</div>}
            {record.keptBranch ? (
              <div className="flex items-center gap-2 text-ink-secondary font-mono text-[11px]">
                <GitBranch className="w-3.5 h-3.5 shrink-0 text-warn" />
                <span className="truncate">{tr("保留分支：")}{record.keptBranch}</span>
              </div>
            ) : null}
          </div>
        ) : null}

        {/* Content */}
        {tab === 'steps' ? (
          <div className="flex-1 p-5 overflow-auto text-xs space-y-3 select-text">
            <div className="font-semibold">{tr("前置任务 · ")}{record.task.dependsOn.join('、') || tr("无")}</div>
            {record.promptChars !== undefined && (
              <div className="text-ink-muted">
                {tr("任务提示共 ")}{record.promptChars.toLocaleString()}{tr(" 字符，含重试和接力，不含工具返回与模型内部上下文。")}
              </div>
            )}
            {record.steps?.length ? (
              <ol className="border-l border-line ml-1 pl-4 space-y-3">
                {record.steps.map((s, i) => (
                  <li key={i} className="relative">
                    <span
                      className="absolute -left-[20px] top-1 size-2 rounded-full"
                      style={{ background: 'var(--agent-' + s.agent + ')' }}
                    />
                    <span className="font-mono text-ink-muted">
                      {new Date(s.time).toLocaleTimeString()} · {s.agent}
                    </span>
                    　{s.label}
                    {s.files?.map((f) => (
                      <div key={f} className="font-mono text-ink-secondary break-all">
                        {f}
                      </div>
                    ))}
                  </li>
                ))}
              </ol>
            ) : (
              <p className="text-ink-muted">{tr("尚无分步记录")}</p>
            )}
            {record.text && (
              <div className="rounded-xl border border-line p-3 whitespace-pre-wrap leading-relaxed">
                <b>{tr("交接汇报")}</b>
                {'\n'}
                {record.text}
              </div>
            )}
          </div>
        ) : tab === 'output' ? (
          <div className="flex-1 min-h-0 flex flex-col p-4 gap-2.5">
            <div className="flex items-center justify-between text-[11px] text-ink-muted">
              <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={autoScroll}
                  onChange={(e) => setAutoScroll(e.target.checked)}
                  className="accent-current"
                />
                {tr("自动滚动到底部")}
              </label>
              <Button variant="ghost" size="sm" onClick={copyOutput}>
                {copied ? <Check className="w-3.5 h-3.5 text-ok" /> : <Copy className="w-3.5 h-3.5" />}
                {copied ? tr("已复制") : tr("复制日志")}
              </Button>
            </div>
            <pre
              ref={preRef}
              className="terminal-surface flex-1 min-h-0 overflow-auto rounded-xl p-4 font-mono text-[12px] leading-[1.65] whitespace-pre-wrap break-words m-0"
            >
              {record.output || waiting ||
                (record.status === 'queued'
                  ? tr("等待调度…")
                  : record.status === 'running'
                    ? tr("任务已启动，等待 Agent 输出。部分工具会在结束时集中返回结果。")
                    : record.text || tr("（暂无原始输出日志）"))}
            </pre>
            {record.text ? (
              <div className="max-h-[35%] shrink-0 overflow-auto rounded-xl border border-line bg-canvas p-3 text-[12px]">
                <div className="text-[10px] font-medium uppercase tracking-[0.05em] text-ink-muted mb-1">
                  {tr("Agent 最终汇报")}
                </div>
                <p className="m-0 text-ink-secondary whitespace-pre-wrap leading-relaxed">{record.text}</p>
              </div>
            ) : null}
          </div>
        ) : (
          <div className="flex-1 min-h-0 overflow-y-auto p-5 space-y-5 text-[13px]">
            <div className="flex flex-wrap gap-2">
              <TaskTypeBadge type={record.task.type} />
              <span className="text-[11px] text-ink-muted bg-hover px-2 py-0.5 rounded">
                {tr("分配原因：")}
                {record.reason === 'routing' ? tr("类型路由表") : record.reason === 'lead' ? tr("Lead 建议") : record.reason}
              </span>
              <span className="text-[11px] text-ink-muted bg-hover px-2 py-0.5 rounded font-mono">
                Wave {record.waveIndex + 1}
              </span>
            </div>

            <div>
              <div className="text-[11px] font-medium uppercase tracking-[0.05em] text-ink-muted mb-1.5">{tr("执行说明")}</div>
              <p className="m-0 text-ink-secondary leading-relaxed whitespace-pre-wrap">{record.task.instructions}</p>
            </div>

            {record.check && <div className="text-[12px] text-ink-secondary">{tr("任务初检 · ")}{record.check.detail}</div>}
            {record.task.acceptance ? (
              <div>
                <div className="text-[11px] font-medium uppercase tracking-[0.05em] text-ink-muted mb-1.5">
                  {tr("完成标准")}
                </div>
                <p className="m-0 text-ink-secondary leading-relaxed">{record.task.acceptance}</p>
              </div>
            ) : null}

            {record.task.dependsOn.length > 0 ? (
              <div>
                <div className="text-[11px] font-medium uppercase tracking-[0.05em] text-ink-muted mb-1.5">
                  {tr("依赖任务")}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {record.task.dependsOn.map((d) => (
                    <span key={d} className="font-mono text-[11px] px-2 py-0.5 rounded bg-hover text-ink-secondary">
                      ← {d}
                    </span>
                  ))}
                </div>
              </div>
            ) : null}

            <div>
              <div className="text-[11px] font-medium uppercase tracking-[0.05em] text-ink-muted mb-1.5">
                {tr("改动文件 (")}{record.filesChanged.length})
              </div>
              {record.filesChanged.length ? (
                <ul className="m-0 p-0 list-none space-y-1">
                  {record.filesChanged.map((f) => (
                    <li key={f} className="font-mono text-[12px] text-ink-secondary bg-hover px-2.5 py-1.5 rounded-lg">
                      {canDiff ? (
                        <button
                          className="w-full flex items-center justify-between text-left gap-2 hover:text-ink cursor-pointer"
                          title={f}
                          onClick={() => setDiffFile(f)}
                        >
                          <span className="truncate">{f}</span>
                          <span className="shrink-0 text-[11px]">{tr("查看改动")}</span>
                        </button>
                      ) : (
                        f
                      )}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="m-0 text-ink-muted text-[12px]">{tr("尚无记录到的文件变动。")}</p>
              )}
            </div>

            {record.retries?.length ? (
              <div className="space-y-1.5">
                <div className="text-[11px] font-medium text-ink-muted">{tr("自动重试记录")}</div>
                {record.retries.map((r) => (
                  <div key={r.number} className="p-2.5 rounded-lg bg-hover text-[12px] text-ink-secondary break-words">
                    <div>
                      {r.agent} · {r.reason}{tr(" · 第 ")}{r.number}/{r.limit}{tr(" 次")}
                    </div>
                    <div>
                      {r.started
                        ? tr("等待 {0} 秒后已重试", r.delayMs / 1000)
                        : record.status === 'running'
                          ? tr("等待重试")
                          : tr("未启动重试")}
                    </div>
                    {r.partialFiles.length > 0 && <div>{tr("保留改动 · ")}{r.partialFiles.join('、')}</div>}
                  </div>
                ))}
              </div>
            ) : null}
            {record.handoffHistory?.length ? (
              <div>
                <div className="text-[11px] font-medium uppercase tracking-[0.05em] text-ink-muted mb-1.5">
                  {tr("额度接力记录")}
                </div>
                <div className="space-y-1.5">
                  {record.handoffHistory.map((h, i) => (
                    <div
                      key={i}
                      className="rounded-lg px-3 py-2 text-[12px] space-y-1"
                      style={{ color: 'var(--status-warn)', backgroundColor: 'var(--status-warn-soft)' }}
                    >
                      <div className="font-medium font-mono">
                        {h.fromAgent} → {h.toAgent}
                      </div>
                      <div className="text-[11.5px] opacity-90">{h.reason}</div>
                      {h.partialFiles.length > 0 ? (
                        <div className="text-[11px] font-mono opacity-85">
                          {tr("保留已改动文件：")}{h.partialFiles.join(', ')}
                        </div>
                      ) : null}
                    </div>
                  ))}
                </div>
              </div>
            ) : null}

            {record.mergeDetail ? (
              <div>
                <div className="text-[11px] font-medium uppercase tracking-[0.05em] text-ink-muted mb-1.5">
                  {tr("合并状态")}
                </div>
                <p className={`m-0 text-[12.5px] ${record.mergeOk ? 'text-ok' : 'text-warn'}`}>{record.mergeDetail}</p>
              </div>
            ) : null}
          </div>
        )}
      </aside>
    </div>
  );
}
