import { tr } from '../../i18n/index.js';
import type { ConsultationTopic, ReviewSource } from '../../shared/consultations';
import type { WorkSession } from '../../shared/workSessions';
import { olderVersion, reviewDestination } from '../../shared/reviewTransfer';
import { active } from '../workSessions/model';
import { PatchExcerpt } from '../workSessions/PatchExcerpt';
import { safeReviewFile } from '../workSessions/recovery';
import { useGroupAction } from '../workSessions/useGroupAction';
import { returnToDraft } from '../workSessions/useWorkDrafts';
import { failure, type Channel } from '../workSessions/useWorkState';
import { Excerpt, type Source } from './Excerpt';

function Versions({ session, origin, channel }: { session: WorkSession; origin: ReviewSource; channel: Channel }) {
  const old = session.rounds.find((r) => r.id === origin.candidateId && r.head === origin.head);
  const latest = session.rounds.find((r) => r.id === session.candidateId);
  const read = channel.patch;
  if (!old || !latest?.head || !read) return null;
  return (
    <details className="text-xs">
      <summary className="cursor-pointer">{tr("查看两版差异")}</summary>
      <p className="mt-2 text-ink-muted">{tr("按各自的起点查看。仅在选择文件后读取。")}</p>
      {[old, latest].map((r, i) => (
        <div className="mt-2" key={r.id + ':' + r.head}>
          <strong>
            {i ? tr("当前版") : tr("复核版")} · {r.head?.slice(0, 10)}
          </strong>
          {r.canReview && r.files.some(safeReviewFile) ? (
            <PatchExcerpt
              runId={r.id}
              files={r.files.filter(safeReviewFile)}
              read={async (id, file) => {
                const result = await read(id, file);
                const current = channel.current.current;
                const row = current?.sessions.find((s) => s.id === session.id);
                if (
                  !current ||
                  current.projectKey !== origin.projectKey ||
                  row?.member.fingerprint !== origin.fingerprint ||
                  row.candidateId !== latest.id ||
                  !row.rounds.some((v) => v.id === id && v.head === r.head && v.canReview)
                )
                  throw Error(tr("工作版本已变化，请重新选择。"));
                return result;
              }}
            />
          ) : (
            <p>{tr("这版没有可查看的文件差异。")}</p>
          )}
        </div>
      ))}
    </details>
  );
}

export function ReviewReturn({
  topic,
  origin,
  source,
  initial,
  channel,
  onOpenWork,
  close,
  recipient,
  lead,
  verifyLead,
  blocked,
  live,
}: {
  topic: ConsultationTopic;
  origin: ReviewSource;
  source: Source;
  initial: string;
  channel?: Channel;
  onOpenWork?: (id: string) => void;
  close: () => void;
  recipient: string;
  lead: (text: string) => void;
  verifyLead: (text: string) => Promise<void>;
  blocked?: string;
  live: () => boolean;
}) {
  const action = useGroupAction();
  const state = channel?.state;
  const original =
    state?.projectKey === origin.projectKey ? state.sessions.find((s) => s.id === origin.sessionId) : undefined;
  let target: WorkSession | undefined;
  let issue = blocked;
  if (!state || !channel?.ready || !onOpenWork) issue = tr("暂时无法核对原工作，请重新连接后再试。");
  if (state && !issue) {
    try {
      target = reviewDestination(state, origin);
    } catch (error) {
      issue = failure(error);
    }
  }
  const label = original ? original.member.label + ' · ' + original.title : tr("原工作");
  return (
    <Excerpt
      sources={[source]}
      initial={initial}
      recipient={recipient}
      credit={source.name}
      limit={16000}
      close={close}
      accept={(text) => {
        if (!live()) return;
        void action.run(
          () => verifyLead(text),
          () => {
            if (live()) lead(text);
          },
        );
      }}
      work={{
        label: original ? tr("带回 ") + label : tr("带回原工作"),
        blocked: !target || !!issue,
        pending: action.pending,
        info: (
          <div className="space-y-2 text-xs [overflow-wrap:anywhere]">
            {target && (
              <p className="text-ink-secondary">
                {tr("原工作 · ")}{label} · {origin.head.slice(0, 10)}
                {active(target.rounds.at(-1)) ? tr(" · 正在工作，意见留给下一轮") : tr(" · 保留已有草稿")}
              </p>
            )}
            <p className="text-ink-secondary">{recipient}</p>
            {issue && (
              <p role="alert" className="text-warn">
                {issue}
              </p>
            )}
            {issue === olderVersion && original && channel && (
              <Versions session={original} origin={origin} channel={channel} />
            )}
            {action.error && action.error !== issue && (
              <p role="alert" className="text-err">
                {action.error}
              </p>
            )}
          </div>
        ),
        append: (part) => {
          if (!target || !channel || !onOpenWork || !live()) return;
          const valid = () => action.alive.current && live();
          void action.run(async () => {
            try {
              await returnToDraft(channel, origin, topic.id, source.id, part, valid);
            } catch (error) {
              // Catch a candidate switch for which the renderer hasn't received the notification yet.
              if (valid()) void channel.refresh();
              throw error;
            }
            if (!valid()) return;
            const snapshot = channel.current.current;
            if (!snapshot) throw Error(tr("已保存到草稿，请重新打开原工作。"));
            reviewDestination(snapshot, origin);
            close();
            onOpenWork(target.id);
          });
        },
      }}
    />
  );
}
