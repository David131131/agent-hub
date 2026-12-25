import { useEffect, useMemo, useState } from 'react';
import { pinnedFirst, togglePin } from '../shared/pins';
import type { ProjectEntry } from '../shared/types';

const storageKey = 'agent-hub:project-pins:1';
const key = (project: ProjectEntry) => project.projectKey ?? 'path:' + project.path;

function readPins(): string[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '[]');
    if (Array.isArray(stored)) return [...new Set(stored.filter(id => typeof id === 'string'))];
  } catch { /* An unavailable preference must not block startup. */ }
  return [];
}

export function useProjectPins(rows: ProjectEntry[]) {
  const [ids, setIds] = useState(readPins);
  useEffect(() => {
    try { localStorage.setItem(storageKey, JSON.stringify(ids)); } catch { /* in-memory only */ }
  }, [ids]);

  const pins = useMemo(() => {
    const pinned = new Set(ids);
    return {
      has: (project: ProjectEntry) => pinned.has(key(project)),
      toggle: (project: ProjectEntry) => setIds(previous => togglePin(previous, key(project))),
      remove: (project: ProjectEntry) => setIds(previous => previous.filter(id => id !== key(project))),
    };
  }, [ids]);
  const projects = useMemo(() => pinnedFirst(rows, ids, key), [rows, ids]);
  return { projects, pins };
}

export type ProjectPins = ReturnType<typeof useProjectPins>['pins'];
