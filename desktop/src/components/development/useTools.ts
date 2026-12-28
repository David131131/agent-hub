import { useLayoutEffect, useRef, useState } from 'react';
import type { CodeLocation, ContentMatch } from '../../shared/editor';
import type { DebugState } from '../../shared/development';
import { tr } from '../../i18n';
import type { BufferTab, FileBook, Origin } from '../code/book';
import type { Cursor, SurfaceHandle } from '../code/CodeSurface';
import type { SearchStart } from './FindPanel';
import type { Point } from './usePage';
import type { ToolName } from './Tools';

type Location = { at: CodeLocation; origin: Origin };
export function useTools(
  book: FileBook,
  surface: { current: SurfaceHandle | null },
  cursor: Cursor | undefined,
  open: (path: string, origin: Origin) => Promise<BufferTab | undefined>,
) {
  const [tool, choose] = useState<ToolName>();
  const [terminals, count] = useState(0);
  const [running, onRunning] = useState(false);
  const [points, setPoints] = useState<Point[]>([]);
  const [debug, onState] = useState<DebugState>();
  const [start, request] = useState<SearchStart>({ mode: 'text', id: 0 });
  const ticket = useRef(0);
  const [trail, remember] = useState<{ back: Location[]; forward: Location[] }>({ back: [], forward: [] });
  useLayoutEffect(
    () => () => {
      ticket.current++;
    },
    [book],
  );
  async function locate({ at, origin }: Location, history?: 'back' | 'forward') {
    const before = book.active;
    const from: Location | undefined = before && {
      at: { path: before.path, line: cursor?.line ?? 1, column: cursor?.column ?? 1 },
      origin: before.origin,
    };
    const id = ++ticket.current;
    const found = await open(at.path, origin);
    if (!found || book.active !== found || id !== ticket.current) return;
    if (from)
      remember((previous) =>
        history === 'back'
          ? { back: previous.back.slice(0, -1), forward: [...previous.forward, from] }
          : {
              back: [...previous.back, from].slice(-40),
              forward: history === 'forward' ? previous.forward.slice(0, -1) : [],
            },
      );
    requestAnimationFrame(() => {
      if (book.active !== found || id !== ticket.current) return;
      // Never silently target an old search result in an edited buffer.
      if ('excerpt' in at) {
        const hit = at as ContentMatch;
        const line = found.text.split('\n', hit.line)[hit.line - 1];
        if (
          line?.slice(hit.column - 1, hit.column - 1 + hit.length) !==
          hit.excerpt.slice(hit.offset, hit.offset + hit.length)
        ) {
          book.message(tr('这个位置的内容已改变，请刷新搜索结果。'));
          return;
        }
      }
      surface.current?.jump(at.line, at.column, at.length);
    });
  }
  function toggle(point: Point) {
    if (points.some((p) => p.path === point.path && p.line === point.line))
      setPoints((all) => all.filter((p) => p.path !== point.path || p.line !== point.line));
    else if (points.length >= 24) book.message(tr('最多可以设置 24 个断点。'));
    else setPoints((all) => [...all, point]);
  }
  function show(next?: ToolName, mode: SearchStart['mode'] = 'text') {
    if (next === 'find') {
      const value =
        mode === 'outline' ? '' : mode === 'definition' ? surface.current?.word() : surface.current?.selected()?.text;
      const term = value && value.length <= 160 && !/[\r\n]/.test(value) ? value : '';
      request((previous) => ({ mode, term, id: previous.id + 1 }));
    }
    choose(next);
  }
  return {
    tool,
    show,
    terminals,
    count,
    running,
    onRunning,
    points,
    toggle,
    debug,
    onState,
    start,
    jump: (at: CodeLocation, origin: Origin = {}) => {
      void locate({ at, origin });
    },
    back: trail.back.length ? () => void locate(trail.back.at(-1)!, 'back') : undefined,
    forward: trail.forward.length ? () => void locate(trail.forward.at(-1)!, 'forward') : undefined,
  };
}
