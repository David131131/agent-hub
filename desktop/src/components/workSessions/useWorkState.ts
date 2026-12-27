import { tr } from '../../i18n/index.js';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { WorkClient, WorkState } from '../../shared/workSessions';
import { active, type Mutation } from './model';
import { useActiveRefresh, watchSessions } from './sessionRefresh';

export const failure = (e: unknown) => e instanceof Error ? e.message : tr("操作未完成，请重新读取会话。");

// A directory can be reused by a different project. Only a fresh list is allowed to change projectKey.
export function useWorkState(dir: string, client: WorkClient | undefined) {
  const [state, display] = useState<WorkState>();
  const [error, fail] = useState('');
  const [ready, setReady] = useState(false);
  const connected = useRef(false);
  const current = useMemo(() => ({ current: undefined as WorkState | undefined }), [dir, client]);
  const request = useRef(0);
  const lastRead = useRef(0);
  const accepted = useRef(0);
  const alive = useMemo(() => ({ current: false }), [dir, client]);

  const apply = useCallback((value: WorkState, ticket: number) => {
    const prev = current.current;
    if (!alive.current) return;
    if (prev?.projectKey === value.projectKey && value.revision < prev.revision) return;
    if (ticket < accepted.current && (prev?.projectKey !== value.projectKey || value.revision === prev.revision)) return;
    accepted.current = Math.max(accepted.current, ticket);
    current.current = value;
    display(value);
  }, [alive, current]);

  const refresh = useCallback(async () => {
    if (!client || !alive.current) return;
    const ticket = lastRead.current = ++request.current;
    try {
      const result = await client.workSessions(dir, {type:'list'});
      if (ticket !== lastRead.current || !alive.current) return;
      apply(result, ticket);
      fail('');
      connected.current = true;
      setReady(true);
    } catch (e) {
      if (alive.current && ticket === lastRead.current) {
        connected.current = false;
        fail(failure(e));
        setReady(false);
      }
    }
  }, [client, dir, apply]);

  useEffect(() => {
    if (!client) return;
    alive.current = true;
    const unsubscribe = watchSessions(dir, notify => client.onWorkSessions(notify), refresh);
    return () => {
      alive.current = false;
      connected.current = false;
      lastRead.current = 0;
      unsubscribe();
      setReady(false);
      fail('');
    };
  }, [alive, client, dir, refresh]);
  const visible = current.current === state ? state : undefined;
  const running = visible?.rechecking || visible?.groups?.some(g => g.combination?.phase === 'checking') ||
    visible?.sessions.some(s => active(s.rounds.at(-1)) && s.rounds.at(-1)?.ended == null);
  useActiveRefresh(running && visible, refresh);

  const change = useCallback(async (command: Mutation) => {
    // Draft cleanup may still save against its original, pinned project.
    if (!client || (!alive.current && command.type !== 'draft') || current.current?.projectKey !== command.projectKey)
      throw Error(tr("项目已切换。"));
    // A pending draft save can outlive the connection that enabled the button.
    if (!['draft','stop'].includes(command.type) && !connected.current) {
      throw Error(tr("连接已断开，请重新连接后核对目标。"));
    }
    const ticket = ++request.current;
    const result = await client.workSessions(dir, command);
    if (result.projectKey !== command.projectKey || current.current?.projectKey !== result.projectKey) {
      if (alive.current) void refresh();
      throw Error(tr("原项目已变化，请重新选择工作会话。"));
    }
    apply(result, ticket);
    return result;
  }, [client, dir, apply, refresh]);
  return { state: visible, ready: ready && !!visible, error, refresh, current, change, patch: client?.filePatch?.bind(client) };
}

export type Channel = ReturnType<typeof useWorkState>;
