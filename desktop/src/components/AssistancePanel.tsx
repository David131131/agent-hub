import { useEffect, useState } from 'react';
import {
  ArrowRight,
  Check,
  Clock3,
  ExternalLink,
  GitBranch,
  Hand,
  Loader2,
  Paperclip,
  ShieldAlert,
  X,
} from 'lucide-react';
import type { HelpCard, HelpResponse } from '../shared/types';
import { agentMeta } from '../shared/routing';

const solid =
  'inline-flex items-center justify-center gap-1.5 rounded-lg px-3 h-8 bg-accent text-accent-ink text-xs font-medium cursor-pointer hover:opacity-90 disabled:opacity-50 disabled:cursor-default';
const subtle =
  'inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 h-8 text-ink-secondary text-xs cursor-pointer hover:bg-hover hover:text-ink disabled:opacity-50 disabled:cursor-default';
const labels = {
  github: 'GitHub 登录',
  login: '账号登录',
  permission: '申请操作权限',
  manual: '手动操作',
  choice: '需要你决定',
  input: '补充资料',
};

interface Props {
  cards: HelpCard[];
  respond: (answer: HelpResponse) => Promise<void>;
  full: boolean;
  recoverable: boolean;
}

function Request({ card, respond, full, recoverable }: { card: HelpCard } & Omit<Props, 'cards'>) {
  const { query: q, phase } = card;
  const [selection, select] = useState<number[]>([]);
  const [text, write] = useState('');
  const [file, attach] = useState<HelpResponse['file']>();
  const [sending, send] = useState(false);
  const [error, setError] = useState('');
  const [time, tick] = useState(Date.now);
  useEffect(() => {
    const id = setInterval(() => tick(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  const seconds = Math.max(0, Math.floor((time - card.created) / 1000));
  const busy = phase === 'checking' || phase === 'resuming' || sending;
  const github = q.kind === 'github';
  const interrupted = phase === 'interrupted';
  const canResume = card.planning || (card.direct ? full : recoverable);
  const active = q.kind === 'input' || q.kind === 'manual' || q.kind === 'choice';
  const Icon = github ? GitBranch : q.kind === 'permission' ? ShieldAlert : Hand;
  const act = async (action: HelpResponse['action']) => {
    if (busy) return;
    setError('');
    send(true);
    try {
      await respond({ id: card.id, action, ...(action === 'answer' && active ? { selection, text, file } : {}) });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      send(false);
    }
  };
  const confirm = interrupted
    ? '恢复任务'
    : github
      ? card.verified
        ? '已核对，继续'
        : '验证并继续'
      : q.kind === 'permission'
        ? '查看授权范围'
        : q.kind === 'login'
          ? '已登录，继续'
          : q.kind === 'manual'
            ? '已处理，继续'
            : '确认并继续';
  const selected = selection.length > 0 || !!text.trim() || !!file;
  return (
    <article className="surface-card rounded-2xl p-4 space-y-3" aria-label={labels[q.kind]}>
      <div className="flex items-center flex-wrap gap-2 text-xs">
        <span className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-warn bg-warn-soft font-medium">
          <Icon size={14} />
          {labels[q.kind]}
        </span>
        <span
          className="text-ink-secondary truncate max-w-[60%]"
          title={card.participants.map((p) => p.title).join(' · ')}
        >
          {[...new Set(card.participants.map((p) => agentMeta(p.agent).shortName))].join('、')} ·{' '}
          {card.participants.length === 1 ? card.participants[0].title : card.participants.length + ' 项任务'}
        </span>
        <span className="ml-auto text-ink-muted inline-flex items-center gap-1.5 tabular-nums">
          <Clock3 size={12} />
          {interrupted
            ? '上次等待时已中断'
            : phase === 'checking'
              ? '正在验证'
              : phase === 'resuming'
                ? '继续执行'
                : '等待 ' + Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')}
        </span>
      </div>
      <div className="space-y-1 break-words">
        <h3 className="font-medium text-[14px]">{q.question}</h3>
        {q.summary && <p className="text-xs text-ink-secondary leading-relaxed">{q.summary}</p>}
        {card.repo && <p className="text-xs text-ink-muted font-mono">github.com/{card.repo}</p>}
      </div>
      {interrupted ? (
        <p className="text-xs text-ink-secondary">
          {canResume
            ? '核对原任务和工作目录后，重新显示待处理的问题。不会自动恢复授权。'
            : card.direct
              ? '请先在左下角重新开启完全访问权限，再恢复直接执行。'
              : '该现场无法自动恢复。请先检查原目录或保留的副本，再根据已有成果安排续做。'}
        </p>
      ) : (
        <>
          {github && (
            <div className="flex gap-1.5 flex-wrap">
              <button disabled={busy} className={subtle + ' bg-hover'} onClick={() => act('login')}>
                <ExternalLink size={13} />
                打开 GitHub 登录
              </button>
              <button disabled={busy} className={subtle} onClick={() => act('switch')}>
                切换账号
              </button>
            </div>
          )}
          {q.kind === 'choice' && (
            <fieldset disabled={busy} className="flex flex-col gap-1.5">
              <legend className="text-xs text-ink-muted mb-1">
                {q.multiple ? '可多选' : '请选择一项，也可以直接输入其他要求'}
              </legend>
              {q.options?.map((value, index) => (
                <label
                  key={index}
                  className={
                    'flex items-center gap-2 text-[13px] px-3 py-2 rounded-lg cursor-pointer break-words ' +
                    (selection.includes(index) ? 'bg-activity-soft text-activity' : 'bg-hover')
                  }
                >
                  <input
                    className="shrink-0"
                    name={card.id}
                    type={q.multiple ? 'checkbox' : 'radio'}
                    checked={selection.includes(index)}
                    onChange={() =>
                      select(
                        q.multiple
                          ? selection.includes(index)
                            ? selection.filter((i) => i !== index)
                            : [...selection, index]
                          : [index],
                      )
                    }
                  />
                  {value}
                </label>
              ))}
            </fieldset>
          )}
          {active && (
            <div className="space-y-2">
              <textarea
                rows={2}
                maxLength={1800}
                disabled={busy}
                aria-label="回复协助请求"
                value={text}
                onChange={(e) => write(e.target.value)}
                className="w-full px-3 py-2 text-[13px] bg-canvas border border-line rounded-lg outline-none focus:border-line-strong resize-y"
                placeholder={q.kind === 'input' ? '补充必要信息，勿填写密码、密钥或验证码' : '补充要求（可选）'}
              />
              {q.kind === 'input' &&
                (file ? (
                  <button className={subtle} onClick={() => attach(undefined)}>
                    {file.name}
                    <X size={12} />
                  </button>
                ) : (
                  <label className={subtle}>
                    <Paperclip size={13} />
                    添加文本资料
                    <input
                      type="file"
                      className="sr-only"
                      disabled={busy}
                      accept=".txt,.md,.json,.csv"
                      onChange={async (e) => {
                        const f = e.target.files?.[0];
                        e.target.value = '';
                        if (!f) return;
                        try {
                          if (f.size > 8000) throw new Error('请选择 8 KB 以内的文本文件。');
                          attach({ name: f.name, text: await f.text() });
                          setError('');
                        } catch (e) {
                          setError((e as Error).message);
                        }
                      }}
                    />
                  </label>
                ))}
            </div>
          )}
          <p className="text-[11.5px] text-ink-muted leading-relaxed">
            {github
              ? '请在官方登录流程中操作。验证通过后只继续已授权的工作。'
              : q.kind === 'permission'
                ? '需要系统二次确认。仅对下一次调用生效，可能访问项目外的文件。'
                : q.kind === 'login'
                  ? '请在对应的官方客户端登录，再回来继续。'
                  : '回复和所选资料会发给当前成员。请勿提供密码、密钥或验证码。'}
          </p>
        </>
      )}
      {(card.info || error) && (
        <p className={'text-xs break-words ' + (error ? 'text-err' : 'text-ink-secondary')} role="status">
          {error || card.info}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-1">
        <button className={subtle} disabled={busy} onClick={() => act(interrupted ? 'dismiss' : 'decline')}>
          {interrupted ? '放弃本次恢复' : card.participants.length > 1 ? '停止这些任务' : '停止此项'}
        </button>
        {github && !interrupted && (
          <button className={subtle} disabled={busy} onClick={() => act('skip')}>
            仅保留本地成果
          </button>
        )}
        <button
          className={solid + ' ml-auto'}
          disabled={busy || (interrupted ? !canResume : (q.kind === 'input' || q.kind === 'choice') && !selected)}
          onClick={() => act(interrupted ? 'resume' : github && !card.verified ? 'verify' : 'answer')}
        >
          {busy ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />}
          {confirm}
          <ArrowRight size={13} />
        </button>
      </div>
    </article>
  );
}

export function AssistancePanel({ cards, ...props }: Props) {
  return (
    <section aria-label="待处理请求" className="shrink-0 px-5 pb-3 pt-2 bg-canvas max-h-[60vh] overflow-auto">
      <div className="max-w-[780px] mx-auto space-y-2.5">
        {cards.length > 1 && <p className="text-xs text-warn font-medium">有 {cards.length} 项请求等待你处理</p>}
        {cards.map((card) => (
          <Request key={card.id} card={card} {...props} />
        ))}
      </div>
    </section>
  );
}
