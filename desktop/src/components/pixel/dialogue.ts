import { isAgentId, providerId, type AgentId, type ProviderId } from '../../shared/types.js';

export type DialogueMood =
  | 'working'
  | 'done'
  | 'idlePoke'
  | 'workingPoke'
  | 'donePoke'
  | 'errorPoke'
  | 'spam'
  | 'handoff'
  | 'workingMutter'
  | 'quietMutter'
  | 'idleMutter'
  | 'doneMutter'
  | 'errorMutter';

type LineBank = Record<DialogueMood, readonly string[]>;

// These members discuss, plan and review. Don't imply they can edit files or run tests.
const reviewLines: LineBank = {
  working: ['我来看看', '在整理思路了'],
  done: ['整理好了，看看吧', '这份回答写好了'],
  idlePoke: ['在呢，想聊什么？', '随时可以开始'],
  workingPoke: ['还在琢磨呢', '我再理一理'],
  donePoke: ['点下面看详情吧', '还有哪里想聊聊？'],
  errorPoke: ['看看哪里中断了', '先看一下错误提示吧'],
  spam: ['慢一点，我在呢', '收到啦，收到啦'],
  handoff: ['接下来我看看', '交给下一位啦'],
  workingMutter: ['先看看有哪些条件', '换个角度再想想'],
  quietMutter: ['还在等回复…', '暂时没有新内容'],
  idleMutter: ['等轮到我', '随时可以开始'],
  doneMutter: ['回答在这里', '这一项完成了'],
  errorMutter: ['这一项没能完成', '遇到一点问题了'],
};

const reviewDialogue = {
  qwen: {
    ...reviewLines,
    idlePoke: ['蝴蝶停稳啦，你说', '有新的问题吗？'],
    workingMutter: ['把大问题拆成小问题', '这两步谁先谁后呢？', '先理清前提，再排顺序'],
    idleMutter: ['翅膀晒晒太阳', '小蝴蝶也在等呢'],
    done: ['想法落在纸上啦', '这一页写好了'],
  },
  minimax: {
    ...reviewLines,
    idlePoke: ['耳朵竖好啦！', '说吧，我听着呢'],
    workingMutter: ['先圈出重点', '两个方案放一起比比', '哪一句最能说明白呢？'],
    idleMutter: ['耳朵动了一下', '铅笔削尖啦'],
    done: ['回答送到啦！', '呼，写好啦！'],
  },
  glm: {
    ...reviewLines,
    idlePoke: ['听见啦，狐耳很灵的', '有细节要一起看看吗？'],
    workingMutter: ['这里的推论成立吗？', '让我对照一下前后文', '还有遗漏的条件吗？'],
    idleMutter: ['把尾巴收一收', '卷轴摊好啦'],
    done: ['请看这卷笔记', '理清楚啦，请过目'],
  },
  grok: {
    ...reviewLines,
    idlePoke: ['想听听另一种看法吗？', '夜色正好，说来听听'],
    workingMutter: ['反过来想会怎样？', '找找有没有反例', '这个假设值得推敲'],
    idleMutter: ['给玫瑰换点水', '书签还夹在这里'],
    done: ['这一页，留给你看', '我的看法写好了'],
  },
  doubao: reviewLines,
};

const DIALOGUE_BY_PROVIDER: Partial<Record<ProviderId, LineBank>> = {
  ...reviewDialogue,
  claude: {
    working: ['开工啦～', '认真梳理中…', '我来接这一步啦'],
    done: ['任务已完成～请过目', '整理妥当啦', '这一页写完咯 ✓'],
    idlePoke: ['随时可以开工哦', '茶还没喝完呢…', '在呢，交给我吧', '翻完这页就准备好啦'],
    workingPoke: ['正梳理细节，马上好～', '别急，快写好啦', '刚改到顺手的地方呢'],
    donePoke: ['这次也整理得很漂亮～', '任务已完成，点下面看详情', '有没有想夸我的？'],
    errorPoke: ['再检查一下就能解决', '别慌，再试一次吧', '我把线索重新理一遍'],
    spam: ['呜哇别戳啦！', '书都要拿不稳啦～', '发夹要歪掉咯！'],
    handoff: ['交给你啦！', '我先歇口气～'],
    workingMutter: [
      '这个间距再调 2px 会不会更舒服…',
      '嗯嗯，这段逻辑挺顺的',
      '不要报错不要报错～',
      '测试怎么还没跑完啊…',
      '这句文案稍微改温柔一点',
      '哒哒哒…手感不错♪',
      '边喝茶边写代码真惬意',
      '这里加个小提示应该更贴心',
    ],
    quietMutter: [
      '还在等命令返回呢…',
      '构建应该快好啦',
      '稍微等一会儿，我盯紧着',
      '长任务最考验耐心了～',
    ],
    idleMutter: [
      '先喝口红茶等轮到我',
      '羽毛笔擦得亮晶晶的',
      '前置快好啦，我准备好咯',
      '悄悄翻翻笔记打发时间',
      '等下轮到我一定漂漂亮亮完成',
    ],
    doneMutter: [
      '活干完啦，伸个懒腰～',
      '今天也很顺利呢',
      '桌面收拾整齐咯',
      '随时点我重看详情哦',
    ],
    errorMutter: [
      '呜…刚才好像绊了一跤',
      '没事，看眼日志就明白',
      '小小插曲，很快就能修好',
    ],
  },
  codex: {
    working: ['坐好敲代码中…', '全息编织启动', '键盘就位！'],
    done: ['任务已完成 ✓', '代码与测试已就绪', '稳稳落地啦 ✓'],
    idlePoke: ['龙角不能乱摸哦', '在等前置完成', '随时可以开工', '尾巴也借你看看…才不呢'],
    workingPoke: ['全息编织中，别催啦', '测试马上跑完…', '正盯着类型检查呢'],
    donePoke: ['全部通过，请查收 ✓', '随时可以验收啦', '龙角可以稍微给你碰一下…'],
    errorPoke: ['再试一次就能行！', '问题位置已经记下了', '等我把这段重构掉'],
    spam: ['龙尾要打结啦！', '好啦好啦，别戳啦', '再戳我要喷小火苗了（假的）'],
    handoff: ['我来接棒～', '稳稳交给你了'],
    workingMutter: [
      '测试怎么还没跑完啊…',
      '类型报错少一个是一个',
      '边界条件再补一条吧',
      '这里千万别有空指针…',
      '哒哒哒…键盘都敲热了',
      '应该不会挂在最后一个用例吧',
      '把这个函数再拆干净一点',
      '绿灯！绿灯！拜托变绿灯',
    ],
    quietMutter: [
      '测试套好像挺大的，还在跑',
      '别慌，后台还在算呢',
      '翅膀都快等僵啦…',
      '再等等，应该快出结果了',
    ],
    idleMutter: [
      '盘着尾巴歇一会儿',
      '等前置把接口递过来',
      '先提前想好测试怎么写',
      '键盘擦擦干净等开工',
      '龙翼展开透透气～',
    ],
    doneMutter: [
      '全绿的感觉真好 ✓',
      '呼，可以卷起尾巴休息啦',
      '稳妥！没留小尾巴',
      '下个任务随时叫我',
    ],
    errorMutter: [
      '啧，居然卡在这个地方',
      '别急，翻翻栈信息就好',
      '差一点就通过了…',
    ],
  },
  gemini: {
    working: ['点亮星灯开工！', '认真探索中…', '喵，我来啦'],
    done: ['喵～任务已完成！', '都串好啦 ✨', '大功告成喵！'],
    idlePoke: ['喵？叫我吗', '在看星星等轮到', '耳朵竖起来啦', '尾巴晃晃～'],
    workingPoke: ['快理清线索啦～', '马上整理好！', '哇吓我一跳喵'],
    donePoke: ['开心～全部搞定！', '要不要再看看成果？', '喵呼呼～夸夸我'],
    errorPoke: ['喵呜…再试一次吧', '我再找找新线索', '耳朵都塌下来啦'],
    spam: ['喵呜别戳耳朵！', '星灯要晃掉啦～', '好痒呀别戳啦喵！'],
    handoff: ['喵，我来接力！', '先交给伙伴啦'],
    workingMutter: [
      '呜…测试怎么还没跑完呀',
      '这条线索好像能连上那边！',
      '再核对一遍文档措辞喵',
      '星星闪烁…灵光一闪！',
      '敲得太快差点按错键喵',
      '这段总结要写得简洁又好懂',
      '两边命名统一一下吧～',
      '嘿嘿，马上就收尾啦',
    ],
    quietMutter: [
      '还在等结果返回喵…',
      '星灯亮着，慢慢等一下',
      '是不是在跑大文件呀？',
      '别急喵，我一直在看呢',
    ],
    idleMutter: [
      '晃着脚等轮到我喵～',
      '擦擦星灯等开工',
      '偷偷看伙伴们干活好忙',
      '喵呜，先伸个懒腰',
      '今天要连出漂亮的星座呢',
    ],
    doneMutter: [
      '任务完成，开心转圈喵～',
      '星星都收进灯里咯 ✨',
      '呼噜呼噜，等下一步',
      '点我可以再看我跳一次哦',
    ],
    errorMutter: [
      '喵呜，好像哪里没对上',
      '没关系，换个方向再找找',
      '冒汗了喵…',
    ],
  },
  dsh: {
    working: ['下潜排查中…', '专注推理开工', '咕噜，开工啦'],
    done: ['推演完毕，已交付！', '搞定啦～冒个泡', '结果浮上来啦 ✓'],
    idlePoke: ['咕噜～准备就绪', '随时下潜排查', '在等轮到我呢', '小泡泡借你戳一个'],
    workingPoke: ['专注推理中…', '快摸清逻辑了', '差最后一环！'],
    donePoke: ['完美交付～冒泡！', '任务已完成 ✓', '这次潜得挺深的呢'],
    errorPoke: ['再深挖一层试试', '别担心，很快好', '把假设重新排一遍'],
    spam: ['咕噜别戳尾巴！', '泡泡都戳破啦～', '晕乎乎的啦！'],
    handoff: ['我来接棒推演！', '先交接给你啦'],
    workingMutter: [
      '测试怎么还没跑完啊…',
      '嗯…再往下追一层调用链',
      '咕噜咕噜，这个分支有点绕',
      '找到了！原来藏在这里',
      '小键盘敲出泡泡节奏 ○',
      '稳一点，别漏掉异常情况',
      '马上就能验证这个猜想了',
      '整理成最简版本吧',
    ],
    quietMutter: [
      '潜得有点深，等它返回…',
      '还在静静等待输出',
      '冒个小泡报个平安 ○',
      '大任务跑得慢一点正常哦',
    ],
    idleMutter: [
      '漂在水面等轮到我',
      '咕噜～吐一个圆泡泡',
      '先把笔记本翻到空白页',
      '随时准备下潜找 Bug',
      '尾巴拍拍水面♪',
    ],
    doneMutter: [
      '浮出水面呼吸一下～',
      '顺利交付，好轻松',
      '围裙还是整整齐齐的',
      '需要深挖随时喊我哦',
    ],
    errorMutter: [
      '咕噜…好像触礁了一下',
      '没事，记下位置再潜一次',
      '稍微擦擦汗…',
    ],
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
  workingMutter: ['认真干活中…', '测试怎么还没跑完啊…'],
  quietMutter: ['还在等结果返回…'],
  idleMutter: ['等轮到我开工～'],
  doneMutter: ['已完成，歇口气'],
  errorMutter: ['稍微遇到点状况'],
};

export function pickDialogue(agent: AgentId, mood: DialogueMood, previous?: string): string {
  const bank = (isAgentId(agent) && DIALOGUE_BY_PROVIDER[providerId(agent)]) || FALLBACK_BANK;
  const options = bank[mood];
  if (options.length <= 1) return options[0] ?? '';
  const candidates = previous ? options.filter((line) => line !== previous) : options;
  const pool = candidates.length ? candidates : options;
  return pool[Math.floor(Math.random() * pool.length)]!;
}
