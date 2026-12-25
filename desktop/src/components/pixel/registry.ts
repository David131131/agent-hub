import { tr } from '../../i18n/index.js';
import { createContext, useContext } from 'react';
import type { LiveTaskStatus } from '../../shared/types.js';
import type { MascotPose } from './profiles.js';

export { getMascotProfile, MASCOT_REGISTRY, type MascotPose, type MascotProfile } from './profiles.js';

export type MascotMode = 'always' | 'running' | 'off';
export type MascotVisualState = 'idle' | 'thinking' | 'working' | 'merging' | 'done' | 'error';

export const MASCOT_MODE_STORAGE_KEY = 'agent-hub-mascot-mode';

export const MASCOT_MODE_LABELS: Record<MascotMode, string> = {
  get always() { return tr("常驻"); },
  get running() { return tr("仅运行"); },
  get off() { return tr("关"); },
};

export function nextMascotMode(current: MascotMode): MascotMode {
  return current === 'always' ? 'running' : current === 'running' ? 'off' : 'always';
}

export function loadMascotMode(): MascotMode {
  try {
    const saved = localStorage.getItem(MASCOT_MODE_STORAGE_KEY);
    if (saved === 'always' || saved === 'running' || saved === 'off') return saved;
  } catch {
    // Ignore storage access errors.
  }
  return 'always';
}

export function visualStateForTaskStatus(status: LiveTaskStatus): MascotVisualState {
  switch (status) {
    case 'running':
      return 'working';
    case 'merging':
      return 'merging';
    case 'done':
      return 'done';
    case 'failed':
    case 'held':
    case 'merge-failed':
      return 'error';
    default:
      return 'idle';
  }
}

export function poseForState(state: MascotVisualState): MascotPose {
  switch (state) {
    case 'working':
    case 'merging':
      return 'working';
    case 'done':
      return 'happy';
    case 'thinking':
    case 'error':
      return 'thinking';
    default:
      return 'idle';
  }
}

export function shouldShowMascot(mode: MascotMode, isActive: boolean): boolean {
  if (mode === 'off') return false;
  if (mode === 'running') return isActive;
  return true;
}

export const MascotModeContext = createContext<MascotMode>('always');

export function useMascotMode(): MascotMode {
  return useContext(MascotModeContext);
}
