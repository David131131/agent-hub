import { tr } from '../../i18n/index.js';
import { quietAfterMs } from '../taskProgress';
import { requestStatus, statusColor, toneClass } from '../assistance/displayState';
import { providerId } from '../../shared/types';
import { formatDuration, agentMeta } from '../../shared/routing';
import { AgentSprite } from './AgentSprite';
import { getMascotProfile, type MascotVisualState } from './registry';
import { deskRequestLabel, type DeskSlot } from './studioState';

interface PixelDeskProps {
  slot: DeskSlot;
  bubble?: string;
  bubbleAlign?: 'left' | 'center' | 'right';
  celebrating: boolean;
  pokeKind?: 'hop' | 'spam';
  pokeNonce: number;
  now: number;
  onPoke: () => void;
  onOpenTask: () => void;
}

export function PixelDesk({
  slot,
  bubble,
  bubbleAlign = 'center',
  celebrating,
  pokeKind,
  pokeNonce,
  now,
  onPoke,
  onOpenTask,
}: PixelDeskProps) {
  const { agent, task, seated, status, activeCount, totalTasks, doneCount, waitingText, quietSeconds } = slot;
  const help = slot.request && requestStatus(slot.request);
  const profile = getMascotProfile(agent);
  const { name, shortName } = agentMeta(agent);
  const persona = profile?.persona ?? name;

  const isRunning = status === 'running';
  const isDone = status === 'done';
  const interrupted = status === 'interrupted';
  const isError = interrupted || status === 'failed' || status === 'held' || status === 'merge-failed';
  const isMerging = status === 'merging';
  const isQuiet = isRunning && quietSeconds !== undefined && quietSeconds * 1000 >= quietAfterMs;

  let displayState: MascotVisualState = slot.visualState;
  if (help || slot.waitLabel) { displayState = slot.visualState; } else if (pokeKind === 'spam') {
    displayState = 'error';
  } else if (pokeKind === 'hop') {
    displayState = isRunning ? 'working' : 'done';
  } else if (isDone && !celebrating) {
    // Settle calmly after the celebration finishes (clicking replays happy hop + line).
    displayState = 'idle';
  } else if (isQuiet) {
    displayState = 'thinking';
  }

  // Seated behind the right side of the desk so her knees tuck behind the desk front
  // while BOTH typing hands and the compact keyboard rest cleanly on the tabletop!
  const charTransform = seated
    ? 'translate(18px, 3px)'
    : isMerging
      ? 'translate(22px, 2px)'
      : isDone
        ? 'translate(18px, 3px)'
        : isError
          ? 'translate(18px, 4px)'
          : 'translate(22px, 4px)';

  const elapsedMs = isRunning && task?.startedAt !== undefined ? Math.max(0, now - task.startedAt) : undefined;
  const elapsed =
    elapsedMs !== undefined
      ? elapsedMs < 1000
        ? '0s'
        : formatDuration(elapsedMs)
      : isDone && task?.durationMs !== undefined
        ? formatDuration(task.durationMs)
        : undefined;

  const statusTag = !slot.task ? slot.label : slot.waitLabel || (isQuiet ? tr("长时静默") : help ? (slot.requestCount!>1 ? slot.requestCount+tr(" 项请求") : help.label) : isRunning
    ? elapsed
      ? `${elapsed}`
      : tr("工作中")
    : isMerging
      ? tr("待合并")
      : isDone
        ? tr("已完成")
        : isError
          ? tr("异常")
          : tr("待轮到"));

  const badge = help && (!task || slot.requestCount===1) ? tr("查看请求")
    : !task && statusTag===tr("等待你处理") ? tr("等你处理") : statusTag;
  const bubblePositionClass =
    bubbleAlign === 'left'
      ? 'left-6 translate-x-0'
      : bubbleAlign === 'right'
        ? 'right-6 translate-x-0'
        : 'left-1/2 studio-bubble-pos';

  const monitorScreenColor = isRunning
    ? `var(--agent-${agentMeta(agent).color}-soft)`
    : isDone
      ? 'var(--status-ok-soft)'
      : isError
        ? 'var(--status-err-soft)'
        : 'var(--bg-hover)';

  const monitorAccentColor = isRunning
    ? `var(--agent-${agentMeta(agent).color})`
    : isDone
      ? 'var(--status-ok)'
      : isError
        ? 'var(--status-err)'
        : 'var(--text-muted)';

  const step=task?.steps?.at(-1)?.label;
  const lastAction=step ? tr(step) : undefined;
  const tooltip = [
    `${name} · ${persona}`,
    task && `${task.task.id} · ${task.task.title}`,
    waitingText || (isQuiet ? tr("{0} 分钟无输出", Math.floor((quietSeconds ?? 0) / 60)) : statusTag),
    interrupted ? tr("查看 {0} 的中断记录", name) : !task && slot.status==='queued' ? tr("定位 {0} 的等待事项",name) : !task ? tr("点击名字打开会话") : help ? tr("点击查看协助请求") : slot.waitLabel ? tr("点击查看日志") : tr("点击角色互动，点击下方标签看日志"),
  ]
    .filter(Boolean)
    .join('\n');

  return (
    <div data-desk-agent={agent} className="relative flex flex-col items-center w-[144px] shrink-0 select-none">
      {/* Stage scene */}
      <div className="relative w-[138px] h-[98px] flex items-end justify-center">
        {/* Speech bubble */}
        {help && slot.request ? <button type="button" onClick={onOpenTask} className={'absolute -top-2 z-50 rounded-full text-[11px] font-medium py-1 px-2.5 cursor-pointer '+toneClass[help.tone]}>
            {deskRequestLabel(slot.request)} →
          </button> : !slot.waitLabel && bubble ? (
          <div
            role="status"
            aria-live="polite"
            className={`absolute -top-2 z-50 px-2.5 py-1 rounded-full bg-elevated border border-line shadow-sm text-[11px] font-medium text-ink whitespace-nowrap max-w-[208px] truncate pointer-events-none ${
              bubbleAlign === 'center' ? 'studio-bubble-pop' : ''
            } ${bubblePositionClass}`}
          >
            {bubble}
          </div>
        ) : null}

        {/* Celebration sparkles */}
        {!help && !slot.waitLabel && (celebrating || (pokeKind === 'hop' && !isRunning)) && (
          <div className="absolute top-6 right-1 z-35 pointer-events-none flex flex-col gap-1.5" aria-hidden="true">
            <span className="studio-sparkle text-[11px] leading-none" style={{ color: `var(--agent-${agentMeta(agent).color})` }}>
              ✦
            </span>
            <span
              className="studio-sparkle text-[9px] leading-none ml-2"
              style={{ color: 'var(--status-ok)', animationDelay: '220ms' }}
            >
              ✦
            </span>
          </div>
        )}

        {/* Chair back behind right side of desk (z-0) */}
        <div
          className="absolute bottom-[10px] left-[66px] z-0 w-[34px] h-[34px] rounded-t-md border border-line bg-hover/80"
          aria-hidden="true"
        />

        {/* Character button (behind desk z-10 when seated, in front z-30 when standing) */}
        <button
          type="button"
          onClick={onPoke}
          title={tooltip}
          aria-label={interrupted ? tr("查看 {0} 的中断记录", name) : !task && slot.status==='queued' ? tr("定位 {0} 的等待事项", name) : help ? tr("处理 ")+name+tr(" 的协助请求") : slot.waitLabel ? tr("查看 ") + name + tr(" 的任务日志") : tr("与 {0}（{1}）互动", name, persona)}
          className={`studio-character absolute bottom-[6px] left-1/2 -ml-[32px] cursor-pointer rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-line-strong ${
            seated ? 'z-10' : 'z-30'
          }`}
          style={{ transform: charTransform }}
        >
          <span
            key={`${pokeNonce}-${pokeKind ?? 'none'}`}
            className={`inline-flex ${
              pokeKind === 'spam' ? 'studio-poke-spam' : pokeKind === 'hop' ? 'studio-poke-hop' : ''
            }`}
          >
            <AgentSprite
              agent={agent}
              state={displayState}
              size={64}
              seatedTyping={seated && !isQuiet}
              shadow={!seated}
            />
          </span>
        </button>

        {/* Minimalist pixel workstation desk (z-20: monitor on left, seated character fully visible on right!) */}
        <div className="absolute bottom-[6px] left-[16px] z-20 w-[106px] pointer-events-none" aria-hidden="true">
          {/* Monitor sitting on left edge of desk top */}
          <div className="flex items-end gap-1.5 px-1.5 -mb-[1px]">
            <div className="flex flex-col items-center">
              <div
                className={`w-[36px] h-[25px] rounded-[4px] border border-line-strong bg-sidebar p-[3px] flex flex-col justify-center gap-[2px] ${
                  isRunning && !isQuiet ? 'studio-monitor-glow' : ''
                }`}
              >
                <div
                  className="w-full h-full rounded-[2px] flex flex-col items-center justify-center gap-[2px] px-1"
                  style={{ backgroundColor: monitorScreenColor }}
                >
                  {isRunning ? (
                    <>
                      <span
                        className="block w-full h-[2px] rounded-full opacity-90"
                        style={{ backgroundColor: monitorAccentColor }}
                      />
                      <span
                        className="block w-[72%] self-start h-[2px] rounded-full opacity-65"
                        style={{ backgroundColor: monitorAccentColor }}
                      />
                      <span
                        className="block w-[85%] self-start h-[2px] rounded-full opacity-45"
                        style={{ backgroundColor: monitorAccentColor }}
                      />
                    </>
                  ) : isDone ? (
                    <span className="text-[10px] font-bold leading-none" style={{ color: 'var(--status-ok)' }}>
                      ✓
                    </span>
                  ) : isError ? (
                    <span className="text-[10px] font-bold leading-none" style={{ color: 'var(--status-err)' }}>
                      !
                    </span>
                  ) : (
                    <span className="w-1.5 h-1.5 rounded-full opacity-40" style={{ backgroundColor: monitorAccentColor }} />
                  )}
                </div>
              </div>
              <div className="w-[10px] h-[3px] bg-line-strong" />
            </div>

            {/* Tiny desk mug next to monitor */}
            <div className="flex items-end pb-[1px]">
              <span
                className="w-[7px] h-[8px] rounded-[1px] border border-line-strong bg-surface"
                style={{ borderTopColor: isRunning ? monitorAccentColor : undefined }}
              />
            </div>
          </div>

          {/* Desk tabletop & subtle panel front */}
          <div className="h-[5px] w-full rounded-[2px] bg-elevated border border-line-strong" />
          <div className="mx-1 h-[14px] bg-surface border-x border-b border-line rounded-b-[2px] flex items-center justify-center">
            {activeCount > 1 ? (
              <span className="font-mono text-[9.5px] font-semibold text-ink-secondary tabular-nums leading-none">
                ×{activeCount}
              </span>
            ) : (
              <span className="w-[24px] h-[2px] rounded-full bg-line-strong/60" />
            )}
          </div>
        </div>

        {/* Hairline floor */}
        <div className="w-full h-[1px] bg-line absolute bottom-[5px] left-0" aria-hidden="true" />
      </div>

      {/* Bottom clickable task tag (opens LogDrawer) */}
      <button
        type="button"
        onClick={onOpenTask}
        aria-label={task ? undefined : tr("选择 ") + agentMeta(agent).name}
        title={tooltip}
        className="mt-1.5 max-w-full inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md hover:bg-hover text-[11px] transition-colors cursor-pointer"
      >
        <span
          className="w-1.5 h-1.5 rounded-full shrink-0"
          style={{
            backgroundColor: slot.request ? statusColor(slot.request) : interrupted ? 'var(--status-err)' : slot.waitLabel || isQuiet ? 'var(--status-warn)' : isRunning
              ? 'var(--status-active)'
              : isDone
                ? 'var(--status-ok)'
                : isError
                  ? 'var(--status-err)'
                  : 'var(--text-muted)',
          }}
        />
        <span className="font-medium text-ink truncate">{shortName}</span>
        <span title={statusTag} className={'text-[10px] text-ink-muted tabular-nums shrink-0 truncate ' +
          (task ? 'font-mono' : 'max-w-[70px]')}>{badge}</span>
      </button>
      <div title={waitingText ?? lastAction} className="text-[10px] text-ink-muted truncate max-w-[126px] leading-tight">
        {!task ? <>{agent!==providerId(agent) && <span className="font-medium text-ink-secondary">{agentMeta(providerId(agent)).shortName} · </span>}{waitingText || persona}</> : waitingText
          ? waitingText
          : isRunning
            ? isQuiet ? Math.floor(quietSeconds! / 60) + tr(" 分钟无输出") : lastAction || task.task.id
            : totalTasks > 1
              ? tr("{0}/{1} 完成", doneCount, totalTasks)
              : task.task.id}
      </div>
    </div>
  );
}
