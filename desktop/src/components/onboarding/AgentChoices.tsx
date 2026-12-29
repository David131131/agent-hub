import { Check } from 'lucide-react';
import { useLayoutEffect, useRef, type KeyboardEvent } from 'react';
import { tr } from '../../i18n/index.js';
import { agentMeta, type AgentId, type AgentSnapshot } from '../../shared/types.js';
import { connectionState } from '../accountControls/model';
import { AgentSprite } from '../pixel/AgentSprite';
import { shouldShowMascot, useMascotMode } from '../pixel/registry';
import type { GuideStep } from './guide';

export function GuideProgress({ step }: { step: GuideStep }) {
  const labels = [tr("官方工具"), tr("账号连接"), tr("单独测试")];
  const index = ['tool', 'account', 'test', 'ready'].indexOf(step);
  return (
    <ol aria-label={tr("连接进度")} className="flex items-center justify-between text-xs" data-onboarding-step={step}>
      {labels.map((label, i) => (
        <li key={i} aria-current={i === index ? 'step' : undefined}
          className={'flex items-center gap-2 ' + (i ? 'flex-1 ' : '') +
            (i === index ? 'text-ink font-semibold' : i < index ? 'text-ok' : 'text-ink-muted')}>
          {i > 0 && <span aria-hidden="true" className="h-px mx-2 bg-line flex-1" />}
          <span aria-hidden="true" className={'size-5 inline-flex items-center justify-center rounded-full text-[11px] ' +
            (i < index ? 'bg-ok-soft' : i === index ? 'bg-accent text-accent-ink' : 'bg-hover')}>
            {i < index ? <Check size={13} strokeWidth={2.5}/> : i + 1}
          </span>
          {i < index && <span className="sr-only">{tr("已完成")}</span>}
          {label}
        </li>
      ))}
    </ol>
  );
}

interface Choices {
  agents: AgentId[];
  selected: AgentId;
  statuses: AgentSnapshot[];
  locked: boolean;
  choose: (id: AgentId) => void;
}

export function AgentChoices({ agents, selected, statuses, locked, choose }: Choices) {
  const mascots = shouldShowMascot(useMascotMode(), false);
  const columns = Math.min(5, agents.length);
  const group = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    // If the first scan changes the default, keep the keyboard cursor aligned
    // with it without pulling focus back from the language or sample controls.
    if (group.current?.contains(document.activeElement)) {
      group.current.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')?.focus();
    }
  }, [selected]);
  const move = (event: KeyboardEvent<HTMLButtonElement>, i: number) => {
    if (locked || event.metaKey || event.altKey || event.ctrlKey || event.nativeEvent.isComposing) return;
    const last = agents.length - 1;
    const key = event.key;
    const next = key === 'ArrowRight' ? i + 1 : key === 'ArrowLeft' ? i - 1 :
      key === 'ArrowUp' ? i - columns : key === 'ArrowDown' ? i + columns :
      key === 'Home' ? 0 : key === 'End' ? last : undefined;
    if (next === undefined) return;
    event.preventDefault();
    if (next < 0 || next > last || i === next) return;
    const button = event.currentTarget.parentElement?.children[next] as HTMLButtonElement | undefined;
    button?.focus();
    choose(agents[next]);
  };
  return (
    <div ref={group} role="group" aria-label={tr("选择成员")} className="grid max-h-48 gap-2 overflow-y-auto"
      style={{ gridTemplateColumns: 'repeat(' + columns + ', minmax(0, 1fr))' }}>
      {agents.map((id, i) => {
        const active = id === selected;
        const info = agentMeta(id);
        const { label } = connectionState(id, statuses);
        const color = 'var(--agent-' + info.color + ')';
        return (
          <button key={id} type="button" disabled={locked} aria-pressed={active} data-onboarding-agent={id}
            tabIndex={active ? 0 : -1} onClick={() => choose(id)} onKeyDown={e => move(e, i)}
            title={info.name+' · '+tr(label)}
            className="min-w-0 relative rounded-xl py-1.5 px-1 border border-line cursor-pointer hover:bg-hover disabled:cursor-default focus-visible:outline-offset-0 flex flex-col gap-0.5 items-center"
            style={active ? { borderColor: color, backgroundColor: 'var(--agent-' + info.color + '-soft)' } : undefined}>
            {active && <Check aria-hidden="true" size={13} strokeWidth={2.5} color={color} className="absolute right-2 top-2"/>}
            {mascots && <span aria-hidden="true" className="flex">
              <AgentSprite agent={id} size={36} state={label === '测试通过' ? 'done' : 'idle'}/>
            </span>}
            <span className="max-w-full truncate font-semibold text-[13px]">{info.shortName}</span>
            <span className="max-w-full text-ink-secondary text-[11px] leading-tight [overflow-wrap:anywhere]">{tr(label)}</span>
          </button>
        );
      })}
    </div>
  );
}
