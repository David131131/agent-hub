import { createContext, useContext } from 'react';
import { isAgentId, providerId, type AgentId, type LiveTaskStatus, type ProviderId } from '../../shared/types.js';

export type MascotMode = 'always' | 'running' | 'off';
export type MascotPose = 'idle' | 'working' | 'happy' | 'thinking' | 'typing1' | 'typing2';
export type MascotVisualState = 'idle' | 'thinking' | 'working' | 'merging' | 'done' | 'error';

export interface MascotProfile {
  id: string;
  persona: string;
  roleLine: string;
  sprites: Record<MascotPose, string>;
}

/**
 * Extensible mascot registry keyed by built-in provider ID.
 * Named team members (e.g. `claude@设计师`, `codex@后端`) automatically inherit
 * their provider's mascot via `providerId(id)`.
 * All 8 built-in v0.7.0 providers now have original chibi pixel sprites.
 * Future slots (grok 黑曜血姬 / glm 黑狐娘 / qwen 千问蝶姬 / etc.) can be added
 * directly once their adapters land.
 */
export const MASCOT_REGISTRY: Partial<Record<ProviderId, MascotProfile>> = {
  claude: {
    id: 'claude',
    persona: '花火学者',
    roleLine: '梳理需求与撰写计划',
    sprites: {
      idle: './mascots/claude-idle.png',
      working: './mascots/claude-working.png',
      happy: './mascots/claude-happy.png',
      thinking: './mascots/claude-thinking.png',
      typing1: './mascots/claude-typing1.png',
      typing2: './mascots/claude-typing2.png',
    },
  },
  codex: {
    id: 'codex',
    persona: '白龙娘',
    roleLine: '全息编织代码与测试',
    sprites: {
      idle: './mascots/codex-idle.png',
      working: './mascots/codex-working.png',
      happy: './mascots/codex-happy.png',
      thinking: './mascots/codex-thinking.png',
      typing1: './mascots/codex-typing1.png',
      typing2: './mascots/codex-typing2.png',
    },
  },
  gemini: {
    id: 'gemini',
    persona: '星辉猫娘',
    roleLine: '多模探索与整理总结',
    sprites: {
      idle: './mascots/gemini-idle.png',
      working: './mascots/gemini-working.png',
      happy: './mascots/gemini-happy.png',
      thinking: './mascots/gemini-thinking.png',
      typing1: './mascots/gemini-typing1.png',
      typing2: './mascots/gemini-typing2.png',
    },
  },
  dsh: {
    id: 'dsh',
    persona: '鲸鱼娘',
    roleLine: '深海推理与问题定位',
    sprites: {
      idle: './mascots/dsh-idle.png',
      working: './mascots/dsh-working.png',
      happy: './mascots/dsh-happy.png',
      thinking: './mascots/dsh-thinking.png',
      typing1: './mascots/dsh-typing1.png',
      typing2: './mascots/dsh-typing2.png',
    },
  },
  kimi: {
    id: 'kimi',
    persona: '月光书姬',
    roleLine: '长文精读与温柔规划',
    sprites: {
      idle: './mascots/kimi-idle.png',
      working: './mascots/kimi-working.png',
      happy: './mascots/kimi-happy.png',
      thinking: './mascots/kimi-thinking.png',
      typing1: './mascots/kimi-typing1.png',
      typing2: './mascots/kimi-typing2.png',
    },
  },
  ollama: {
    id: 'ollama',
    persona: '羊驼娘',
    roleLine: '本地安静推理与整理',
    sprites: {
      idle: './mascots/ollama-idle.png',
      working: './mascots/ollama-working.png',
      happy: './mascots/ollama-happy.png',
      thinking: './mascots/ollama-thinking.png',
      typing1: './mascots/ollama-typing1.png',
      typing2: './mascots/ollama-typing2.png',
    },
  },
  lmstudio: {
    id: 'lmstudio',
    persona: '魔导工坊娘',
    roleLine: '本地核心调优与评审',
    sprites: {
      idle: './mascots/lmstudio-idle.png',
      working: './mascots/lmstudio-working.png',
      happy: './mascots/lmstudio-happy.png',
      thinking: './mascots/lmstudio-thinking.png',
      typing1: './mascots/lmstudio-typing1.png',
      typing2: './mascots/lmstudio-typing2.png',
    },
  },
  compatible: {
    id: 'compatible',
    persona: '赛博精灵娘',
    roleLine: '全息接口与自定义模型',
    sprites: {
      idle: './mascots/compatible-idle.png',
      working: './mascots/compatible-working.png',
      happy: './mascots/compatible-happy.png',
      thinking: './mascots/compatible-thinking.png',
      typing1: './mascots/compatible-typing1.png',
      typing2: './mascots/compatible-typing2.png',
    },
  },
};

export function getMascotProfile(id: AgentId): MascotProfile | undefined {
  if (!isAgentId(id)) return undefined;
  return MASCOT_REGISTRY[providerId(id)];
}

export const MASCOT_MODE_STORAGE_KEY = 'agent-hub-mascot-mode';

export const MASCOT_MODE_LABELS: Record<MascotMode, string> = {
  always: '常驻',
  running: '仅运行',
  off: '关',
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
