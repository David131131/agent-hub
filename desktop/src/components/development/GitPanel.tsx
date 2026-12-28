import { useEffect, useRef, useState } from 'react';
import { ChevronRight, FileCode2, GitBranch, GitCommitHorizontal, History, RefreshCw, Undo2 } from 'lucide-react';
import { tr } from '../../i18n';
import type { DeveloperClient, Repository, RepositoryResponse, RevisionAction } from '../../shared/development';
import { IconButton } from '../editor/Controls';
import { type FileBook } from '../code/book';

export function gitProblem(reason: Extract<RepositoryResponse, { ok: false }>['reason']) {
  switch (reason) {
    case 'busy':
      return tr('请先保存编辑，并等待当前项目任务完成。');
    case 'cancelled':
      return tr('已取消操作。');
    case 'missing':
      return tr('此文件夹不是 Git 仓库根目录。');
    case 'unsupported':
      return tr('此仓库有自定义配置、钩子或未结束的操作，请在终端核对。');
    case 'dirty':
      return tr('有本地改动或目标分支被占用。请先核对工作区。');
    case 'stale':
      return tr('仓库已改变，请刷新后重新选择。');
    case 'invalid':
      return tr('请核对所选文件、提交信息或分支。初始提交和合并提交不支持一键撤销。');
    case 'diverged':
      return tr('无法快进，请在终端核对两个分支的历史。');
    case 'identity':
      return tr('请先在 Git 配置中设置提交者姓名和邮箱。');
    default:
      return tr('Git 操作未完成。请刷新并在终端核对状态。');
  }
}

type Diff = { path: string; text: string; truncated: boolean };
export function GitPanel({
  client,
  book,
  open,
}: {
  client: DeveloperClient;
  book: FileBook;
  open: (path: string) => void;
}) {
  const [repo, set] = useState<Repository>();
  const [busy, lock] = useState(false);
  const [view, show] = useState<'changes' | 'history' | 'branches'>('changes');
  const [error, fail] = useState('');
  const [notice, notify] = useState('');
  const [files, select] = useState<string[]>([]);
  const [message, edit] = useState('');
  const [name, rename] = useState('');
  const [branch, choose] = useState('');
  const [patch, preview] = useState<Diff>();
  const nonce = useRef(0);
  const running = useRef(false);
  const ticket = useRef(0);
  async function load(command?: RevisionAction) {
    if (running.current) return;
    const seq = ++nonce.current;
    ticket.current++;
    running.current = true;
    lock(true);
    fail('');
    notify('');
    try {
      const result = await client.repository!(
        book.source,
        command && repo ? { ...command, revision: repo.revision } : { type: 'status' },
      );
      if (command && result.ok) book.invalidate();
      if (seq !== nonce.current) return;
      if (!result.ok) {
        fail(gitProblem(result.reason));
        if (result.reason === 'stale' || result.reason === 'failed' || result.reason === 'missing') {
          set(undefined);
          preview(undefined);
          select([]);
        }
        return;
      }
      if ('status' in result) {
        set(result.status);
        preview(undefined);
        select([]);
        choose('');
        if (command) {
          if (command.type === 'commit') edit('');
          if (command.type === 'create') rename('');
          notify(tr('已更新本地仓库。'));
        }
      }
    } catch {
      if (seq === nonce.current) fail(gitProblem('failed'));
    } finally {
      if (seq === nonce.current) {
        running.current = false;
        lock(false);
      }
    }
  }
  async function diff(path: string) {
    if (!repo || running.current) return;
    const req = ++ticket.current;
    fail('');
    notify('');
    if (patch?.path === path) {
      preview(undefined);
      return;
    }
    try {
      const res = await client.repository!(book.source, { type: 'diff', path, revision: repo.revision });
      if (req !== ticket.current) return;
      if (!res.ok) fail(gitProblem(res.reason));
      else if ('diff' in res) preview({ path, text: res.diff, truncated: res.truncated });
    } catch {
      if (req === ticket.current) fail(gitProblem('failed'));
    }
  }
  useEffect(() => {
    void load();
    return () => {
      nonce.current++;
      ticket.current++;
      running.current = false;
    };
  }, [book]);
  const last = useRef(book.saveCount);
  useEffect(() => {
    if (last.current !== book.saveCount) {
      last.current = book.saveCount;
      if (!running.current) void load();
    }
  }, [book.saveCount]);
  const disabled = busy || book.dirty || !repo?.writable;
  return (
    <section className="ade-tool" data-ade-git="">
      <div className="ade-actions">
        <button
          className={'ade-action min-w-0 max-w-[42%] ' + (view === 'branches' ? 'selected' : '')}
          onClick={() => show('branches')}
          title={repo?.branch}
          aria-label={tr('分支管理')}
        >
          <GitBranch size={14} />
          <span className="truncate">{repo?.branch ?? repo?.head?.slice(0, 8) ?? '—'}</span>
        </button>
        <button className={'ade-action ' + (view === 'changes' ? 'selected' : '')} onClick={() => show('changes')}>
          {tr('改动')} {repo?.changes.length ?? ''}
        </button>
        <button className={'ade-action ' + (view === 'history' ? 'selected' : '')} onClick={() => show('history')}>
          <History size={13} />
          {tr('历史')}
        </button>
        <IconButton label={tr('刷新')} className="ml-auto" onClick={() => void load()} disabled={busy}>
          <RefreshCw size={14} className={busy ? 'animate-spin' : ''} />
        </IconButton>
      </div>
      {error && (
        <p className="ade-hint text-err" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="ade-hint text-ok" role="status">
          {notice}
        </p>
      )}
      {!busy && repo && (!repo.writable || book.dirty) && (
        <p className="ade-hint text-warn">
          {book.dirty ? tr('请先保存编辑，再更改 Git 版本。') : gitProblem('unsupported')}
        </p>
      )}
      {repo && view === 'changes' && (
        <>
          {repo.clean && (
            <p className="ade-empty">
              <GitCommitHorizontal size={21} />
              {tr('工作区没有改动')}
            </p>
          )}
          {(repo.hidden > 0 || repo.hasMore) && (
            <div className="ade-hint text-ink-muted">{tr('已省略受保护或超出上限的文件。只会提交勾选的文件。')}</div>
          )}
          {!!repo.changes.length && (
            <>
              <div className="ade-list" data-git-files="">
                {repo.changes.map((item) => (
                  <div key={item.path}>
                    <div className="ade-change">
                      <input
                        type="checkbox"
                        aria-label={tr('提交 {0}', item.path)}
                        checked={files.includes(item.path)}
                        disabled={disabled || !item.selectable || (!files.includes(item.path) && files.length >= 100)}
                        title={item.selectable ? item.path : tr('部分暂存、冲突或无法安全读取的文件请在终端处理。')}
                        onChange={() =>
                          select((all) =>
                            all.includes(item.path) ? all.filter((p) => p !== item.path) : [...all, item.path],
                          )
                        }
                      />
                      <button
                        type="button"
                        title={item.path}
                        className="flex flex-1 min-w-0 items-center h-8 gap-1"
                        onClick={() => void diff(item.path)}
                        aria-expanded={item.path === patch?.path}
                      >
                        <ChevronRight
                          size={13}
                          className={'shrink-0 text-ink-muted ' + (patch?.path === item.path ? 'rotate-90' : '')}
                        />
                        <span className="truncate">{item.path}</span>
                        <code className={'ml-auto text-[11px] ' + (item.status.includes('D') ? 'text-err' : 'text-ok')}>
                          {item.status.trim()}
                        </code>
                      </button>
                      {!item.status.includes('D') && (
                        <IconButton label={tr('打开 {0}', item.path)} onClick={() => open(item.path)}>
                          <FileCode2 size={14} />
                        </IconButton>
                      )}
                    </div>
                    {item.path === patch?.path && (
                      <div className="ade-patch">
                        {patch.text.split('\n').map((line, i) => (
                          <div
                            key={i}
                            className={
                              line.startsWith('+')
                                ? 'bg-ok-soft text-ok'
                                : line.startsWith('-')
                                  ? 'bg-err-soft text-err'
                                  : line.startsWith('@@')
                                    ? 'text-activity'
                                    : ''
                            }
                          >
                            {line || ' '}
                          </div>
                        ))}
                        {patch.truncated && <span>{tr('内容已截断')}</span>}
                      </div>
                    )}
                  </div>
                ))}
              </div>
              <form
                className="ade-actions border-t border-line"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!disabled && files.length && message.trim())
                    void load({ type: 'commit', paths: files, message: message.trim() });
                }}
              >
                <input
                  className="ade-input flex-1"
                  placeholder={tr('提交信息')}
                  aria-label={tr('提交信息')}
                  value={message}
                  onChange={(e) => edit(e.target.value)}
                  disabled={busy}
                  maxLength={240}
                />
                <button className="ade-action primary" disabled={disabled || !files.length || !message.trim()}>
                  {tr('提交')} {files.length || ''}
                </button>
              </form>
            </>
          )}
        </>
      )}
      {repo && view === 'branches' && (
        <div className="ade-list p-3">
          <div className="mb-3 font-medium truncate" title={repo.branch}>
            {repo.branch} · {repo.head?.slice(0, 10)}
          </div>
          <div className="flex gap-2 mb-4">
            <input
              className="ade-input flex-1"
              maxLength={160}
              aria-label={tr('新分支名称')}
              placeholder={tr('新分支名称')}
              value={name}
              onChange={(e) => rename(e.target.value)}
            />
            <button
              className="ade-action selected"
              disabled={disabled || !repo.head || !name.trim()}
              onClick={() => void load({ type: 'create', branch: name.trim() })}
            >
              {tr('创建并切换')}
            </button>
          </div>
          <select
            className="ade-input w-full"
            aria-label={tr('本地分支')}
            value={branch}
            onChange={(e) => choose(e.target.value)}
          >
            <option value="">{tr('选择其他本地分支')}</option>
            {repo.branches
              .filter((n) => n !== repo.branch)
              .map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
          </select>
          <div className="flex gap-2 my-2 flex-wrap">
            <button
              className="ade-action selected"
              disabled={disabled || !repo.clean || !branch}
              onClick={() => void load({ type: 'switch', branch })}
            >
              {tr('切换分支')}
            </button>
            <button
              className="ade-action selected"
              disabled={disabled || !repo.clean || !branch}
              onClick={() => void load({ type: 'merge', branch })}
            >
              {tr('快进合并')}
            </button>
          </div>
          <p className="text-ink-muted leading-relaxed">
            {repo.clean
              ? tr('仅支持快进合并。需要解决冲突时请使用终端。')
              : tr('切换、合并和撤销前请先提交工作区改动。')}
          </p>
        </div>
      )}
      {repo && view === 'history' && (
        <div className="ade-list">
          {repo.commits.map((commit, i) => (
            <div className="ade-history" key={commit.id}>
              <GitCommitHorizontal size={16} className="mt-1 shrink-0 text-ink-muted" />
              <div className="min-w-0 flex-1 select-text">
                <div className="break-words">{commit.title}</div>
                <div className="text-ink-muted text-[11px] mt-1">
                  <code>{commit.id.slice(0, 9)}</code> · {new Date(commit.at).toLocaleString()}
                </div>
              </div>
              {!i && (
                <IconButton
                  label={tr('撤销最近一次提交')}
                  disabled={disabled || !repo.clean || repo.commits.length < 2}
                  onClick={() => void load({ type: 'revert' })}
                >
                  <Undo2 size={14} />
                </IconButton>
              )}
            </div>
          ))}
          {!repo.clean && <p className="ade-hint text-ink-muted">{tr('切换、合并和撤销前请先提交工作区改动。')}</p>}
          {!repo.head && <p className="ade-hint text-ink-muted">{tr('还没有提交记录。')}</p>}
        </div>
      )}
    </section>
  );
}
