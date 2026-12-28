import { type Ref } from 'react';
import { X } from 'lucide-react';
import type { DebugState } from '../../shared/development';
import type { Point } from '../development/usePage';
import { tr } from '../../i18n';
import { IconButton } from '../editor/Controls';
import { leaf } from '../editor/model';
import type { Comparison } from './compare';
import type { FileBook } from './book';
import { CodeSurface, type Cursor, type SurfaceHandle } from './CodeSurface';

export type PinnedPane = { id: string; left: boolean };
export function EditorPanes({
  book,
  split,
  other,
  surface,
  onCursor,
  select,
  unpin,
  debug,
  points,
  toggle,
}: {
  book: FileBook;
  split?: Comparison;
  other?: PinnedPane;
  surface: Ref<SurfaceHandle>;
  onCursor: (cursor: Cursor) => void;
  select: (id: string) => void;
  unpin: () => void;
  debug?: DebugState;
  points: Point[];
  toggle: (point: Point) => void;
}) {
  const active = book.active;
  if (!active) return null;
  const neighbor = !split && other && book.tabs.find((t) => t.id === other.id && t !== active);
  const rows = neighbor ? (other!.left ? [neighbor, active] : [active, neighbor]) : [active];
  const stopped = debug?.paused?.stack[0]?.at;
  return (
    <div className="ade-pane-pair" data-split-files={neighbor ? 'true' : undefined}>
      {rows.map((t) => {
        const here = t === active;
        const selected = points
          .filter((p) => p.path === t.path)
          .map((p) => ({
            line: p.line,
            resolved: !!debug?.breakpoints.some((m) => m.path === p.path && m.line === p.line && m.resolved),
          }));
        const mark =
          !t.origin.candidate &&
          !t.origin.live &&
          !split &&
          !!t.disk &&
          !t.conflict &&
          (!!debug || selected.length > 0) &&
          /\.(?:[cm]?[jt]sx?|html?|vue|svelte)$/i.test(t.path);
        return (
          <div
            key={t.id}
            className="ade-pane"
            onFocusCapture={(event) => {
              if (!here && (event.target as HTMLElement).closest('.cm-editor')) select(t.id);
            }}
            onPointerDownCapture={(event) => {
              if (!here && !(event.target as HTMLElement).closest('button')) select(t.id);
            }}
          >
            {neighbor && (
              <div className="ade-pane-label" aria-current={here}>
                <button className="truncate flex-1 text-left" title={t.path} onClick={() => select(t.id)}>
                  {leaf(t.path)}
                  {t.disk?.text !== t.text ? ' •' : ''}
                </button>
                {(t.origin.candidate || t.origin.live || t.disk?.readOnly) && tr('只读')}
                <IconButton
                  label={tr('取消分屏')}
                  onClick={() => {
                    if (here) select(neighbor.id);
                    unpin();
                  }}
                >
                  <X size={12} />
                </IconButton>
              </div>
            )}
            <CodeSurface
              handle={here ? surface : null}
              tab={t}
              active={here}
              onCursor={onCursor}
              book={book}
              split={split}
              markers={
                mark
                  ? {
                      enabled: true,
                      hint: tr('切换断点'),
                      points: selected,
                      toggle: (line) => toggle({ path: t.path, line }),
                      stopped: stopped?.path === t.path ? stopped.line : undefined,
                    }
                  : undefined
              }
            />
          </div>
        );
      })}
    </div>
  );
}
