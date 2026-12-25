import { tr } from '../../i18n/index.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { WorkClient, WorkState } from '../../shared/workSessions';
import type { Mutation } from './model';

export const failure = (e: unknown) => e instanceof Error ? e.message : tr("操作未完成，请重新读取会话。");

// A directory can be reused by a different project. Only a fresh list is allowed to change projectKey.
export function useWorkState(dir: string, client: WorkClient | undefined) {
  const [state, display] = useState<WorkState>();
  const [error, fail] = useState('');
  const [ready, setReady] = useState(false);
  const connected = useRef(false);
  const current = useRef<WorkState | undefined>(undefined);
  const request = useRef(0);
  const lastRead = useRef(0);
  const accepted = useRef(0);
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  const apply = useCallback((value: WorkState, ticket: number) => {
    const prev = current.current;
    if (!alive.current) return;
    if (prev?.projectKey === value.projectKey && value.revision < prev.revision) return;
    if (ticket < accepted.current && (prev?.projectKey !== value.projectKey || value.revision === prev.revision)) return;
    accepted.current = Math.max(accepted.current, ticket);
    current.current = value;
    display(value);
  }, []);

  const refresh = useCallback(async () => {
    if (!client) return;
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
    // One subscription feeds the work page and the project switcher.
    // Read on the leading edge and at most once per interval thereafter.
    // A slow earlier request must never block a newer team/permission update.
    let timer: number | undefined;
    let changed = false;
    const sync = () => {
      if (timer !== undefined) {
        changed = true;
        return;
      }
      changed = false;
      timer = window.setTimeout(() => {
        timer = undefined;
        if (changed) sync();
      }, 64);
      void refresh();
    };
    const unsubscribe = client.onWorkSessions(path => { if (path === dir) sync(); });
    void refresh();
    window.addEventListener('focus', refresh);
    return () => {
      window.clearTimeout(timer);
      connected.current = false;
      lastRead.current = 0;
      unsubscribe();
      window.removeEventListener('focus', refresh);
      setReady(false);
    };
  }, [client, dir, refresh]);

  const change = useCallback(async (command: Mutation) => {
    if (!client || current.current?.projectKey !== command.projectKey) throw Error(tr("项目已切换。"));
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
  return { state, ready, error, refresh, current, change, patch: client?.filePatch?.bind(client) };
}

export type Channel = ReturnType<typeof useWorkState>;
