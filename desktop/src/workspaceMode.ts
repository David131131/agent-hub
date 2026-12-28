import { useSyncExternalStore } from 'react';
import { workspaceDefaults, type PerformanceMode, type WorkspacePreferences } from './shared/scale.js';

let defaults = workspaceDefaults;
let current = workspaceDefaults.mode;
export function applyWorkspacePreferences(prefs: WorkspacePreferences) {
  defaults = { mode: prefs.mode, recovery: prefs.recovery };
  setWorkspaceMode(prefs.mode);
}
export function workspacePreferences() {
  return defaults;
}
export function useWorkspacePreferences() {
  return useSyncExternalStore(watchMode, workspacePreferences, workspacePreferences);
}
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
