import { tr } from '../../i18n/index.js';
import { isAgentId, providerId, type AgentId, type ProviderId } from '../../shared/types.js';

export type MascotPose = 'idle' | 'working' | 'happy' | 'thinking' | 'typing1' | 'typing2';

// Doubao uses a static initial until official artwork is available for distribution.
type SpriteProvider = Exclude<ProviderId, 'doubao'>;

export interface MascotProfile {
  id: SpriteProvider;
  persona: string;
  roleLine: string;
  sprites: Record<MascotPose, string>;
}

function profile(id: SpriteProvider, persona: string, roleLine: string): MascotProfile {
  const sprite = (pose: MascotPose) => `./mascots/${id}-${pose}.png`;
  return {
    id,
    get persona() { return tr(persona); },
    get roleLine() { return tr(roleLine); },
    sprites: {
      idle: sprite('idle'),
      working: sprite('working'),
      happy: sprite('happy'),
      thinking: sprite('thinking'),
      typing1: sprite('typing1'),
      typing2: sprite('typing2'),
    },
  };
}

export const MASCOT_REGISTRY: Record<SpriteProvider, MascotProfile> = {
  claude: profile('claude', '花火学者', '梳理需求与撰写计划'),
  codex: profile('codex', '白龙娘', '全息编织代码与测试'),
  gemini: profile('gemini', '星辉猫娘', '多模探索与整理总结'),
  dsh: profile('dsh', '鲸鱼娘', '深海推理与问题定位'),
  kimi: profile('kimi', '月光书姬', '长文精读与温柔规划'),
  ollama: profile('ollama', '羊驼娘', '本地安静推理与整理'),
  lmstudio: profile('lmstudio', '魔导工坊娘', '本地分析与方案评审'),
  compatible: profile('compatible', '赛博精灵娘', '全息接口与自定义模型'),
  qwen: profile('qwen', '千问蝶姬', '梳理问题与规划步骤'),
  minimax: profile('minimax', '赤焰兔娘', '提炼重点与对比方案'),
  glm: profile('glm', '黑狐娘', '推敲逻辑与复核细节'),
  grok: profile('grok', '黑曜血姬', '审视假设与寻找反例'),
};

export function getMascotProfile(id: AgentId): MascotProfile | undefined {
  if (!isAgentId(id)) return undefined;
  const provider = providerId(id);
  return provider === 'doubao' ? undefined : MASCOT_REGISTRY[provider];
}
