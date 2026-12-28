import { useSyncExternalStore } from 'react';
import { workspaceDefaults, type PerformanceMode } from './shared/scale.js';

let current = workspaceDefaults.mode;
const updates = new Set<() => void>();
export function setWorkspaceMode(mode: PerformanceMode) {
  current = mode;
  document.documentElement.dataset.performance = mode;
  for (const update of updates) update();
}
export function workspaceMode() {
  return current;
}
export function watchMode(update: () => void) {
  updates.add(update);
  return () => {
    updates.delete(update);
  };
}
export function useWorkspaceMode() {
  return useSyncExternalStore(watchMode, workspaceMode, workspaceMode);
}
