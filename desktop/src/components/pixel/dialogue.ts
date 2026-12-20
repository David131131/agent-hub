import { isAgentId, providerId, type AgentId, type ProviderId } from '../../shared/types.js';

export type DialogueMood = 'working' | 'done' | 'idlePoke' | 'workingPoke' | 'donePoke' | 'errorPoke' | 'spam' | 'handoff';

type LineBank = Record<DialogueMood, readonly string[]>;

const DIALOGUE_BY_PROVIDER: Record<ProviderId, LineBank> = {
  claude: {
    working: ['开工啦～', '认真梳理中…'],
    done: ['任务已完成～请过目', '整理妥当啦'],
    idlePoke: ['随时可以开工哦', '茶还没喝完呢…', '在呢，交给我吧'],
    workingPoke: ['正梳理细节，马上好～', '别急，快写好啦'],
    donePoke: ['这次也整理得很漂亮～', '任务已完成，点下面看详情'],
    errorPoke: ['再检查一下就能解决', '别慌，再试一次吧'],
    spam: ['呜哇别戳啦！', '书都要拿不稳啦～'],
    handoff: ['交给你啦！', '我先歇口气～'],
  },
  codex: {
    working: ['坐好敲代码中…', '全息编织启动'],
    done: ['任务已完成 ✓', '代码与测试已就绪'],
    idlePoke: ['龙角不能乱摸哦', '在等前置完成', '随时可以开工'],
    workingPoke: ['全息编织中，别催啦', '测试马上跑完…'],
    donePoke: ['全部通过，请查收 ✓', '随时可以验收啦'],
    errorPoke: ['再试一次就能行！', '问题位置已经记下了'],
    spam: ['龙尾要打结啦！', '好啦好啦，别戳啦'],
    handoff: ['我来接棒～', '稳稳交给你了'],
  },
  gemini: {
    working: ['点亮星灯开工！', '认真探索中…'],
    done: ['喵～任务已完成！', '都串好啦 ✨'],
    idlePoke: ['喵？叫我吗', '在看星星等轮到', '耳朵竖起来啦'],
    workingPoke: ['快理清线索啦～', '马上整理好！'],
    donePoke: ['开心～全部搞定！', '要不要再看看成果？'],
    errorPoke: ['喵呜…再试一次吧', '我再找找新线索'],
    spam: ['喵呜别戳耳朵！', '星灯要晃掉啦～'],
    handoff: ['喵，我来接力！', '先交给伙伴啦'],
  },
  dsh: {
    working: ['下潜排查中…', '专注推理开工'],
    done: ['推演完毕，已交付！', '搞定啦～冒个泡'],
    idlePoke: ['咕噜～准备就绪', '随时下潜排查', '在等轮到我呢'],
    workingPoke: ['专注推理中…', '快摸清逻辑了'],
    donePoke: ['完美交付～冒泡！', '任务已完成 ✓'],
    errorPoke: ['再深挖一层试试', '别担心，很快好'],
    spam: ['咕噜别戳尾巴！', '泡泡都戳破啦～'],
    handoff: ['我来接棒推演！', '先交接给你啦'],
  },
};

const FALLBACK_BANK: LineBank = {
  working: ['开工啦～'],
  done: ['任务已完成 ✓'],
  idlePoke: ['在呢，随时开工'],
  workingPoke: ['专注处理中…'],
  donePoke: ['已完成啦'],
  errorPoke: ['再试一次吧'],
  spam: ['别戳啦～'],
  handoff: ['接力中…'],
};

export function pickDialogue(agent: AgentId, mood: DialogueMood, previous?: string): string {
  const bank = isAgentId(agent) ? DIALOGUE_BY_PROVIDER[providerId(agent)] : FALLBACK_BANK;
  const options = bank[mood];
  if (options.length <= 1) return options[0] ?? '';
  const candidates = previous ? options.filter((line) => line !== previous) : options;
  const pool = candidates.length ? candidates : options;
  return pool[Math.floor(Math.random() * pool.length)]!;
}
