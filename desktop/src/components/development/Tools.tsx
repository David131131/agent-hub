import { lazy, Suspense, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  GitBranch,
  PanelBottom,
  PanelRight,
  Play,
  SearchCode,
  SquareTerminal,
  X,
} from 'lucide-react';
import type { HubClient } from '../../shared/client';
import type { CodeLocation } from '../../shared/editor';
import type { DebugState } from '../../shared/development';
import { tr } from '../../i18n';
import { IconButton } from '../editor/Controls';
import type { Candidate, FileBook, Origin } from '../code/book';
import { FindPanel, type SearchStart } from './FindPanel';
import { GitPanel } from './GitPanel';
import type { Point } from './usePage';
import './dock.css';

const Terminals = lazy(() => import('./Terminals'));
const RunPanel = lazy(() => import('./RunPanel'));
export type ToolName = 'find' | 'git' | 'terminal' | 'run';
type Controls = {
  tool?: ToolName;
  choose: (name?: ToolName) => void;
  running: boolean;
  terminals: number;
  restricted?: boolean;
};
const names = () => ({
  find: tr('在项目中查找'),
  git: tr('源代码管理'),
  terminal: tr('终端'),
  run: tr('运行与调试'),
});
export function ToolBar({ tool, choose, running, terminals, restricted }: Controls) {
  const items = names();
  return (
    <div className="ade-bar">
      {(
        [
          ['find', SearchCode],
          ['git', GitBranch],
          ['terminal', SquareTerminal],
          ['run', Play],
        ] as const
      ).map(([key, Icon]) => {
        const blocked = restricted && key !== 'find' && key !== tool;
        const badge = (key === 'run' && running) || (key === 'terminal' && terminals > 0);
        return (
          <button
            type="button"
            key={key}
            className={'ade-action ' + (tool === key ? 'selected' : '') + (key === 'run' ? ' launch' : '')}
            title={blocked ? tr('请先切回当前项目文件。') : items[key]}
            aria-pressed={tool === key}
            aria-label={items[key]}
            disabled={blocked}
            data-tool={key}
            onClick={() => choose(tool === key ? undefined : key)}
          >
            <Icon size={14.5} strokeWidth={1.8} fill={key === 'run' ? 'currentColor' : 'none'} />
            {key === 'run' && <span className="ade-run-label">{tr('运行')}</span>}
            {badge && <span className="ade-dot running" />}
          </button>
        );
      })}
    </div>
  );
}

export function ToolFrame({
  children,
  client,
  book,
  candidate,
  jump,
  tool,
  choose,
  search,
  onTerminals,
  onRunning,
  addDraft,
  recipient,
  points,
  toggle,
  onState,
  restricted,
}: Omit<Controls, 'running' | 'terminals'> & {
  children: ReactNode;
  client: HubClient;
  book: FileBook;
  candidate?: Candidate;
  jump: (at: CodeLocation, origin?: Origin) => void;
  search: SearchStart;
  onTerminals: (n: number) => void;
  onRunning: (value: boolean) => void;
  recipient?: string;
  addDraft: (text: string) => void;
  points: Point[];
  toggle: (point: Point) => void;
  onState: (state?: DebugState) => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const [size, resize] = useState({ w: 0, h: 0 });
  const [position, dock] = useState<Partial<Record<ToolName, boolean>>>({});
  const [distance, setDistance] = useState<{ x?: number; y?: number }>({});
  const [warm, keep] = useState({ terminal: false, run: false });
  useLayoutEffect(() => {
    if (tool === 'terminal' || tool === 'run')
      keep((previous) => (previous[tool] ? previous : { ...previous, [tool]: true }));
  }, [tool]);
  useLayoutEffect(() => {
    const el = container.current!;
    const measure = () => resize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  const mayRight = size.w >= 754;
  const right = !!tool && mayRight && (position[tool] ?? tool !== 'terminal');
  const max = right ? size.w - 390 : Math.max(156, size.h - 155);
  const min = right ? 324 : Math.min(180, max);
  const bound = (n: number) => Math.max(min, Math.min(max, Math.round(n)));
  const width = bound(distance.x ?? size.w * 0.435);
  const height = bound(distance.y ?? size.h * (tool === 'terminal' ? 0.38 : 0.52));
  const change = (value?: number) =>
    setDistance((old) => ({ ...old, [right ? 'x' : 'y']: value === undefined ? undefined : bound(value) }));
  const shown = tool && (!restricted || tool === 'find');
  const visible = (id: ToolName) => !!shown && tool === id;
  return (
    <div className={'ade-frame ' + (right ? 'side' : 'bottom')} ref={container}>
      <div className="ade-files">{children}</div>
      <section
        className="ade-tray"
        hidden={!shown}
        aria-label={tool && names()[tool]}
        data-ade-panel={shown ? tool : undefined}
        style={right ? { width } : { height }}
      >
        <div
          className="ade-resize"
          role="separator"
          tabIndex={0}
          aria-label={tr('调整工具面板')}
          aria-orientation={right ? 'vertical' : 'horizontal'}
          aria-valuemin={min}
          aria-valuemax={max}
          aria-valuenow={right ? width : height}
          onPointerDown={(e) => {
            e.preventDefault();
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
            const box = container.current!.getBoundingClientRect();
            change(right ? box.right - e.clientX : box.bottom - e.clientY);
          }}
          onDoubleClick={() => change()}
          onKeyDown={(e) => {
            if (!['ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown'].includes(e.key)) return;
            e.preventDefault();
            change((right ? width : height) + (['ArrowLeft', 'ArrowUp'].includes(e.key) ? 24 : -24));
          }}
        />
        <header className="ade-rail">
          <strong className="font-medium shrink-0">{tool && names()[tool]}</strong>
          {tool !== 'find' && <span className="text-ink-muted truncate">{tr('当前项目')}</span>}
          <div className="ml-auto flex">
            {mayRight && tool && (
              <IconButton
                label={right ? tr('移到底部') : tr('移到右侧')}
                onClick={() => dock((s) => ({ ...s, [tool]: !right }))}
              >
                {right ? <PanelBottom size={14} /> : <PanelRight size={14} />}
              </IconButton>
            )}
            <IconButton label={tr('收起工具面板')} onClick={() => choose(undefined)}>
              <X size={14} />
            </IconButton>
          </div>
        </header>
        {visible('find') && (
          <FindPanel key={search.id} start={search} book={book} client={client} jump={jump} candidate={candidate} />
        )}
        {visible('git') && <GitPanel book={book} client={client} open={(path) => jump({ path, line: 1, column: 1 })} />}
        <Suspense fallback={<div className="ade-empty">{tr('正在加载…')}</div>}>
          {warm.terminal && (
            <div hidden={!visible('terminal')} className="ade-nested">
              <Terminals
                client={client}
                scope={book.source}
                visible={visible('terminal')}
                active={onTerminals}
                jump={jump}
              />
            </div>
          )}
          {warm.run && (
            <div hidden={!visible('run')} className="ade-nested">
              <RunPanel
                {...{ client, book, recipient, addDraft, jump, points, toggle, onState, onRunning }}
                visible={visible('run')}
                terminal={() => choose('terminal')}
              />
            </div>
          )}
        </Suspense>
      </section>
    </div>
  );
}

export function Navigate({ back, forward }: { back?(): void; forward?(): void }) {
  return (
    <>
      {(back || forward) && (
        <>
          <IconButton label={tr('上一个位置')} disabled={!back} onClick={back}>
            <ArrowLeft size={13} />
          </IconButton>
          <IconButton label={tr('下一个位置')} disabled={!forward} onClick={forward}>
            <ArrowRight size={13} />
          </IconButton>
        </>
      )}
    </>
  );
}
