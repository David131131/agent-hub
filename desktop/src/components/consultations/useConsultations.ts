import { tr } from '../../i18n/index.js';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ConsultationClient, ConsultationCommand, ConsultationState } from '../../shared/consultations';
import { acceptState, busy } from './model';
import { useActiveRefresh, watchSessions } from '../workSessions/sessionRefresh';

type Mutation = Exclude<ConsultationCommand, { type: 'list' }>;

export function useConsultations(dir: string, client: ConsultationClient) {
  const [state, render] = useState<ConsultationState>();
  const [error, setError] = useState('');
  const current = useMemo(() => ({ current: undefined as ConsultationState | undefined }), [dir, client]);
  const issued = useRef(0);
  const accepted = useRef(0);
  const lastList = useRef(0);
  const alive = useMemo(() => ({ current: false }), [dir, client]);

  const apply = useCallback((next: ConsultationState, id: number, list: boolean) => {
    if (!alive.current || !acceptState(current.current, next, list, id < accepted.current)) return;
    accepted.current = Math.max(id, accepted.current);
    current.current = next;
    render(next);
  }, [alive, current]);

  const refresh = useCallback(async () => {
    if (!alive.current) return;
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
    const unsubscribe = watchSessions(dir, notify => client.onConsultations(notify), refresh);
    return () => { alive.current = false; unsubscribe(); setError(''); };
  }, [alive, dir, client, refresh]);
  const visible = current.current === state ? state : undefined;
  useActiveRefresh(visible?.topics.some(busy) && visible, refresh);

  const change = useCallback(async (command: Mutation) => {
    if ((!alive.current && command.type !== 'draft') || current.current?.projectKey !== command.projectKey)
      throw Error(tr("项目已切换。"));
    const id = ++issued.current;
    const next = await client.consultations(dir, command);
    if (next.projectKey !== command.projectKey || current.current?.projectKey !== command.projectKey) {
      if (alive.current) void refresh();
      throw Error(tr("项目已变更，请重新选择话题。"));
    }
    apply(next, id, false);
    return next;
  }, [dir, client, apply, refresh]);

  return { dir, state: visible, error, refresh, change, current };
}

export type Change = ReturnType<typeof useConsultations>['change'];
