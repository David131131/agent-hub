import { useSyncExternalStore } from 'react';
import type { WorkSession } from '../../shared/workSessions';
import { sameFiles } from './model';

// Like consultation drafts, pending uploads stay in memory only. Scope by
// actual member binding so reconfiguring a namesake never reuses its files.
const held = new Map<string, File[]>();
const empty: File[] = [];
const listeners = new Set<() => void>();
const subscribe = (notify: () => void) => {
  listeners.add(notify);
  return () => { listeners.delete(notify); };
};

export function useWorkFiles(projectKey: string, session: WorkSession) {
  const key = JSON.stringify(['work',projectKey,session.id,session.member.id,session.member.fingerprint]);
  const current = () => held.get(key) ?? empty;
  const files = useSyncExternalStore(subscribe, current);
  function set(next: File[]) {
    if (!sameFiles(files, current())) return;
    held.delete(key);
    if (next.length) held.set(key, next);
    // Bound retained files even with many short-lived work sessions.
    while (held.size > 4) held.delete(held.keys().next().value!);
    for (const notify of listeners) notify();
  }
  return { files, key, set, current };
}
