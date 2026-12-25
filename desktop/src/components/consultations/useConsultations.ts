import { tr } from '../../i18n/index.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ConsultationClient, ConsultationCommand, ConsultationState } from '../../shared/consultations';
import { acceptState } from './model';

type Mutation = Exclude<ConsultationCommand, { type: 'list' }>;

export function useConsultations(dir: string, client: ConsultationClient) {
  const [state, render] = useState<ConsultationState>();
  const [error, setError] = useState('');
  const current = useRef<ConsultationState | undefined>(undefined);
  const issued = useRef(0);
  const accepted = useRef(0);
  const lastList = useRef(0);
  const alive = useRef(false);

  const apply = useCallback((next: ConsultationState, id: number, list: boolean) => {
    if (!alive.current || !acceptState(current.current, next, list, id < accepted.current)) return;
    accepted.current = Math.max(id, accepted.current);
    current.current = next;
    render(next);
  }, []);

  const refresh = useCallback(async () => {
    const id = lastList.current = ++issued.current;
    try {
      const next = await client.consultations(dir, { type: 'list' });
      if (lastList.current !== id || !alive.current) return;
      apply(next, id, true);
      setError('');
    } catch (e) {
      if (alive.current && lastList.current === id) setError((e as Error).message || tr("无法读取独立话题。"));
    }
  }, [client, dir, apply]);

  useEffect(() => {
    alive.current = true;
    const unsubscribe = client.onConsultations(path => { if (path === dir) void refresh(); });
    void refresh();
    return () => { alive.current = false; unsubscribe(); };
  }, [dir, client, refresh]);

  const change = useCallback(async (command: Mutation) => {
    if (current.current?.projectKey !== command.projectKey) throw Error(tr("项目已切换。"));
    const id = ++issued.current;
    const next = await client.consultations(dir, command);
    if (next.projectKey !== command.projectKey || current.current?.projectKey !== command.projectKey) {
      if (alive.current) void refresh();
      throw Error(tr("项目已变更，请重新选择话题。"));
    }
    apply(next, id, false);
    return next;
  }, [dir, client, apply, refresh]);

  return { dir, state, error, refresh, change, current };
}

export type Change = ReturnType<typeof useConsultations>['change'];
