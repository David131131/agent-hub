import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { ArrowRight, Clock3, ExternalLink, GitBranch, Hand, Loader2, RotateCcw, ShieldAlert } from 'lucide-react';
import { agentMeta } from '../shared/routing';
import { shortcut } from '../shared/platform';
import { AgentSprite } from './pixel/AgentSprite';
import { useMascotMode } from './pixel/registry';
import { Button } from './ui/Button';
import { AnswerEditor, optionsFor, readAttachment, toggleChoice } from './assistance/AnswerEditor';
import { labels, recoveryScope, requestStatus, toneClass, type Action, type Card } from './assistance/displayState';
import { RequestQueue } from './assistance/RequestQueue';
import { hasInput, type Assistance } from './assistance/useAssistance';

type Props = {
  ui: Assistance;
  full: boolean;
  recoverable: boolean;
  taskDecision?: { label: string; extras: React.ReactNode };
};

function Elapsed({ created }: { created: number }) {
  const [time, tick] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => tick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.floor((time - created) / 1000));
  return (
    <span className="inline-flex items-center gap-1 text-ink-muted tabular-nums text-[11px]">
      <Clock3 size={12} />
      {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
    </span>
  );
}

function Request({ card, ui, full, recoverable, taskDecision }: Props & { card: Card }) {
  const { query: q, phase, verification, participants } = card;
  const { draft, edit, send, pending } = ui;
  const [fileError, setFileError] = useState('');
  const [reading, setReading] = useState(false);
  const [confirm, setConfirm] = useState<Action>();
  const region = useRef<HTMLElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const readToken = useRef(0);
  const mode = useMascotMode();
  const status = requestStatus(card);
  const interrupted = phase === 'interrupted';
  const to = ui.recipient;
  const transfer = !!to?.requiresConfirmation;
  const recipientName =
    to?.candidate && [agentMeta(to.candidate).name, to.candidateModel, to.candidateService].filter(Boolean).join(' · ');
  const github = q.kind === 'github';
  const busy =
    !!pending || phase === 'checking' || phase === 'resuming' || (!interrupted && verification?.status === 'checking');
  const verified = card.verified || verification?.status === 'verified';
  const failed = !interrupted && verification?.status === 'failed';
  const scope = recoveryScope(card, ui.cards, full, recoverable);
  // A repository check may still need manual branch verification. Only an
  // account-only check accepts "answer". retryable controls automatic retries.
  const confirmAccount = verified && !card.repo;
  const mainAction = interrupted ? 'resume' : github && !confirmAccount ? 'verify' : 'answer';
  const blocked =
    busy ||
    reading ||
    (interrupted
      ? !scope.canResume || ui.recipientPending || ui.recipientFailed || (!!to && !to.candidate)
      : (q.kind === 'choice' || q.kind === 'input') && (!hasInput(draft) || (draft.custom && !draft.text.trim())));
  const mainLabel = interrupted
    ? transfer
      ? '确认接收方'
      : '恢复任务'
    : github
      ? confirmAccount
        ? '确认继续'
        : verified || (failed && !verification.retryable)
          ? '手动验证并继续'
          : failed
            ? '重新验证'
            : '验证并继续'
      : q.kind === 'permission'
        ? '查看授权范围'
        : q.kind === 'login'
          ? '已登录，继续'
          : q.kind === 'manual'
            ? taskDecision?.label ?? '已处理，继续'
            : '确认并继续';
  const dismissLabel = scope.dismissCount > 1 ? '放弃全部 ' + scope.dismissCount + ' 项恢复' : '放弃本项恢复';
  const stopLabel = participants.length > 1 ? '停止这 ' + participants.length + ' 项任务' : '停止此项';
  const agent = participants[0]?.agent;
  const Icon = interrupted ? RotateCcw : github ? GitBranch : q.kind === 'permission' ? ShieldAlert : Hand;
  const options = optionsFor(card);
  const text = ui.error || fileError || (!interrupted && (verification?.message || card.info));
  const hasDetails = q.reason || q.completed || q.nextStep;
  const autoSupported = card.autoVerify !== undefined || !!verification || !!card.stableId;
  useLayoutEffect(() => {
    if (!ui.focus) return;
    scroll.current?.scrollTo(0, 0);
    region.current?.focus({ preventScroll: true });
  }, [ui.focus]);
  useEffect(
    () => () => {
      readToken.current++;
    },
    [],
  );
  useEffect(() => {
    setConfirm(undefined);
  }, [phase, scope.allCount, scope.resumeCount, scope.dismissCount, participants.length]);

  async function attach(files: FileList) {
    if (q.kind !== 'input' || busy) return;
    const token = ++readToken.current;
    setReading(true);
    setFileError('');
    try {
      if (files.length !== 1) throw new Error('一次只能添加一份文本资料。');
      const file = await readAttachment(files[0]);
      if (token === readToken.current) edit({ file });
    } catch (error) {
      if (token === readToken.current) setFileError((error as Error).message);
    } finally {
      if (token === readToken.current) setReading(false);
    }
  }
  const submit = () => {
    if (blocked || confirm) return;
    if (interrupted) setConfirm('resume');
    else void send(mainAction);
  };
  useEffect(() => {
    // A passive request must not steal focus from another input or dialog.
    function bodyKeys(event: KeyboardEvent) {
      if (event.target === document.body && !document.querySelector('dialog[open]')) keyboard(event);
    }
    window.addEventListener('keydown', bodyKeys);
    return () => window.removeEventListener('keydown', bodyKeys);
  });
  function keyboard(e: KeyboardEvent | ReactKeyboardEvent<HTMLElement>) {
    if (e.target instanceof Element && e.target.closest('dialog')) return;
    if (('nativeEvent' in e ? e.nativeEvent.isComposing : e.isComposing) || e.repeat || e.altKey) return;
    if (e.key === 'Escape') {
      if (!confirm && e.target === document.body) return;
      e.preventDefault();
      setConfirm(undefined);
      region.current?.focus();
      return;
    }
    if (confirm || busy || reading) return;
    if (e.metaKey || e.ctrlKey) {
      if (e.key === 'Enter') {
        e.preventDefault();
        submit();
      }
      return;
    }
    const target = e.target as HTMLElement;
    if (!options.length || target.closest('textarea, [contenteditable], input:not([data-choice])')) return;
    if (/^[1-7]$/.test(e.key) && +e.key <= options.length + 1) {
      e.preventDefault();
      edit(toggleChoice(card, draft, +e.key - 1));
      if (+e.key === options.length + 1 && !draft.custom) region.current?.querySelector('textarea')?.focus();
      else region.current?.querySelector<HTMLInputElement>('[data-choice="' + (+e.key - 1) + '"]')?.focus();
    } else if (
      ['ArrowUp', 'ArrowDown'].includes(e.key) &&
      (target === document.body || target === region.current || target.hasAttribute('data-choice'))
    ) {
      e.preventDefault();
      const from = target.dataset.choice;
      const next =
        from === undefined ? 0 : (+from + (e.key === 'ArrowDown' ? 1 : -1) + options.length + 1) % (options.length + 1);
      region.current?.querySelector<HTMLInputElement>('[data-choice="' + next + '"]')?.focus();
    }
  }
  const confirmation =
    confirm === 'resume'
      ? transfer
        ? '确认把这次规划转交给 ' + recipientName + '？恢复后会再次显示问题，回答和附件需另行提交。'
        : '恢复' +
          (scope.resumeCount > 1 ? '这 ' + scope.resumeCount + ' 项请求' : '此任务') +
          '？将先核对现场，之前的临时授权不会恢复。'
      : confirm === 'decline'
        ? stopLabel + '？相关任务将停止，其他独立任务可以继续。'
        : (confirm === 'dismissAll' ? '放弃本次运行全部 ' + scope.allCount + ' 项恢复' : dismissLabel) +
          '？确认后将关闭相应的恢复入口。';
  return (
    <article
      tabIndex={-1}
      ref={region}
      aria-label={labels[q.kind]}
      aria-busy={busy}
      className="min-h-0 flex flex-col focus:outline-none"
      onKeyDown={keyboard}
      onDragOver={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (e.dataTransfer.files.length) void attach(e.dataTransfer.files);
      }}
    >
      <div ref={scroll} className="min-h-0 overflow-y-auto px-5 py-3 space-y-2.5 [overflow-wrap:anywhere]">
        <header className="flex gap-2.5 items-center">
          {agent && mode !== 'off' ? (
            <AgentSprite agent={agent} state={failed ? 'error' : 'thinking'} size={38} />
          ) : (
            <Icon className="text-ink-muted shrink-0" size={18} />
          )}
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="text-[13px] font-semibold truncate">
                {[...new Set(participants.map((p) => agentMeta(p.agent).shortName))].join('、')}
              </span>
              <span className="text-xs text-ink-muted shrink-0">{labels[q.kind]}</span>
            </div>
            {participants.length === 1 && <p className="text-xs text-ink-secondary mt-0.5">{participants[0].title}</p>}
          </div>
          <span
            role="status"
            className={
              'shrink-0 inline-flex gap-1.5 items-center text-[11.5px] font-medium px-2 py-1 rounded-md ' +
              toneClass[status.tone]
            }
          >
            {busy && <Loader2 size={12} className="animate-spin" />}
            {status.label}
          </span>
          {!interrupted && <Elapsed created={card.created} />}
        </header>
        {participants.length > 1 && (
          <details className="text-xs text-ink-secondary">
            <summary className="cursor-pointer">涉及 {participants.length} 项任务，共用一次处理</summary>
            {participants.map((p, i) => (
              <p className="mt-1" key={i}>
                {agentMeta(p.agent).shortName} · {p.title}
              </p>
            ))}
          </details>
        )}
        <h3 className="text-[15px] leading-snug font-semibold whitespace-pre-wrap">{q.question}</h3>
        {card.repairId && <p className="text-xs leading-5 text-ink-secondary">
          当前工作已暂停，改动留在本次工作目录中。等待和登录验证不消耗调用次数。再次调用成员前会单独确认。
        </p>}
        {hasDetails ? (
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs leading-relaxed whitespace-pre-wrap text-ink-secondary">
            {q.reason && (
              <>
                <dt className="text-ink-muted">需要确认</dt>
                <dd>{q.reason}</dd>
              </>
            )}
            {q.completed && (
              <>
                <dt className="text-ink-muted">已完成</dt>
                <dd>{q.completed}</dd>
              </>
            )}
            {q.nextStep && (
              <>
                <dt className="text-ink-muted">下一步</dt>
                <dd>{q.nextStep}</dd>
              </>
            )}
          </dl>
        ) : (
          q.summary && <p className="whitespace-pre-wrap text-xs text-ink-secondary leading-relaxed">{q.summary}</p>
        )}
        {card.repo && (
          <div className="flex gap-1.5 text-xs text-ink-secondary font-mono">
            <GitBranch className="shrink-0" size={14} />
            github.com/{card.repo}
          </div>
        )}
        {interrupted ? (
          <div className="rounded-xl bg-hover p-3 text-xs text-ink-secondary leading-relaxed">
            <p className="font-medium text-ink">
              上次任务已中断 · {scope.taskCount} 项任务 · {scope.resumeCount} 项请求
            </p>
            <p>
              {scope.reason ||
                (scope.canResume
                  ? '恢复时将核对工作目录和原任务，再重新显示待处理的问题。'
                  : '暂时无法自动恢复，请在项目历史中检查保留的现场。')}
            </p>
            {ui.recipientPending && <p role="status">正在核对接收方…</p>}
            {(ui.recipientFailed || (to && !to.candidate)) && (
              <p role="status">
                暂时无法确认可接收的成员。可以稍后恢复，也可以放弃。
                <button className="ml-2 underline" disabled={busy} onClick={ui.checkRecipient}>
                  重新核对
                </button>
              </p>
            )}
            {to && recipientName && (
              <p className="mt-1 break-words">
                {transfer && (
                  <>
                    原提问方 · {agentMeta(to.original).name} {to.originalModel}
                    <br />
                  </>
                )}
                {transfer ? '待确认的接收方' : '接收方'} · <strong>{recipientName}</strong>
                {transfer && '。确认前不会交给其他成员。'}
              </p>
            )}
            {card.recovery?.taskIds.length ? (
              <p className="font-mono mt-1">{card.recovery.taskIds.join(' · ')}</p>
            ) : null}
          </div>
        ) : (
          <>
            {github && (
              <div className="space-y-3">
                <div className="flex gap-2 flex-wrap">
                  <Button size="sm" disabled={busy} onClick={() => send('login')}>
                    <ExternalLink size={13} />
                    打开 GitHub 登录
                  </Button>
                  <Button size="sm" disabled={busy} onClick={() => send('switch')}>
                    切换账号
                  </Button>
                </div>
                {autoSupported && (
                  <label className="flex items-center gap-2 text-[13px] cursor-pointer">
                    <input
                      className="accent-accent"
                      type="checkbox"
                      checked={!!card.autoVerify}
                      disabled={!!pending || phase === 'resuming' || (busy && !card.autoVerify)}
                      onChange={(e) => send(e.target.checked ? 'watch' : 'unwatch')}
                    />
                    验证通过后自动继续
                    {!card.repo && <span className="text-xs text-ink-muted">未识别目标仓库，仍需手动确认</span>}
                  </label>
                )}
              </div>
            )}
            {!taskDecision && <AnswerEditor
              {...{ card, draft, edit, reading, attach }}
              disabled={busy}
              remove={() => {
                ++readToken.current;
                setReading(false);
                setFileError('');
                edit({ file: undefined });
              }}
            />}
            {!taskDecision && q.kind !== 'choice' && (
              <p className="text-[11.5px] text-ink-muted leading-relaxed">
                {github
                  ? '请在官方登录流程中操作。登录仅验证身份，不会增加推送授权。'
                  : q.kind === 'permission'
                    ? '需要系统二次确认，仅对下一次调用生效，可能访问项目外的文件。'
                    : q.kind === 'login'
                      ? '请在对应的官方客户端登录，再回来继续。'
                      : '回答和资料将发给当前成员。请勿提供密码、密钥或验证码。'}
              </p>
            )}
          </>
        )}
      </div>
      {text && (
        <p
          role={failed || ui.error || fileError ? 'alert' : 'status'}
          className={
            'mx-4 mb-2 rounded-lg px-3 py-2 text-xs max-h-[12vh] overflow-auto [overflow-wrap:anywhere] ' +
            (failed || ui.error || fileError ? toneClass.err : verified ? toneClass.ok : 'bg-hover text-ink-secondary')
          }
        >
          {text}
        </p>
      )}
      <footer className="flex items-center flex-wrap gap-1 border-t border-line px-4 py-2.5 shrink-0">
        {confirm ? (
          <>
            <p role="alert" className="flex-1 min-w-[180px] text-xs text-ink-secondary">
              {confirmation}
            </p>
            <Button
              size="sm"
              autoFocus
              variant="ghost"
              onClick={() => {
                setConfirm(undefined);
                region.current?.focus();
              }}
            >
              {confirm === 'resume' && transfer ? '暂不转交' : '取消'}
            </Button>
            <Button
              size="sm"
              variant={confirm === 'resume' ? 'primary' : 'danger'}
              disabled={busy || (confirm === 'resume' && blocked)}
              onClick={() => {
                setConfirm(undefined);
                void send(confirm);
              }}
            >
              {confirm === 'resume'
                ? transfer
                  ? '确认转交'
                  : '确认恢复'
                : confirm === 'decline'
                  ? '确认停止'
                  : '确认放弃'}
            </Button>
          </>
        ) : (
          <>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => setConfirm(interrupted ? 'dismiss' : 'decline')}
            >
              {interrupted ? dismissLabel : stopLabel}
            </Button>
            {!busy && taskDecision?.extras}
            {interrupted && scope.allCount > 1 && (
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirm('dismissAll')}>
                放弃全部 {scope.allCount} 项恢复
              </Button>
            )}
            {github && !interrupted && (
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => send('skip')}>
                仅保留本地成果
              </Button>
            )}
            <Button
              variant="primary"
              className="ml-auto"
              disabled={blocked}
              onClick={submit}
              aria-keyshortcuts="Meta+Enter Control+Enter"
            >
              {busy && <Loader2 size={14} className="animate-spin" />}
              {busy
                ? pending === 'resume'
                  ? '正在核对现场'
                  : phase === 'resuming'
                    ? '恢复执行中'
                    : phase === 'checking'
                      ? status.label
                      : '处理中…'
                : mainLabel}
              {!busy && (
                <>
                  <kbd className="font-sans text-[10px] opacity-70">{shortcut}Enter</kbd>
                  <ArrowRight size={13} />
                </>
              )}
            </Button>
          </>
        )}
      </footer>
    </article>
  );
}

export function AssistancePanel(props: Props) {
  const { ui } = props;
  if (!ui.card) return null;
  return (
    <section
      aria-label="待处理请求"
      className="help-panel min-h-0 px-5 pb-3 pt-2"
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      <div className="surface-card rounded-2xl overflow-hidden mx-auto max-w-[780px] flex flex-col max-h-full">
        <div className="shrink-0">
          <RequestQueue ui={ui} selected={ui.card} />
        </div>
        <Request key={ui.card.id} card={ui.card} {...props} />
      </div>
    </section>
  );
}
