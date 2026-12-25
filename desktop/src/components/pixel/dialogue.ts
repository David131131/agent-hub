import { language } from '../../i18n/index.js';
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

const DIALOGUE_BY_PROVIDER: Record<ProviderId, LineBank> = {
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
  kimi: {
    working: ['翻开月光书页啦…', '正在梳理长文脉络', '星光笔落纸中～'],
    done: ['书签夹好啦，请过目 ✓', '月色正好，任务已完成', '这一章理清楚咯'],
    idlePoke: ['在呢，等下一章开始', '月牙发饰别碰歪啦', '悄悄翻着笔记等你', '随时可以展开阅读哦'],
    workingPoke: ['正对照上下页呢…', '再理顺一点就能答好', '魔法书还亮着冰蓝光呢'],
    donePoke: ['长文也理得清清爽爽～', '点下面就能重看记录哦', '今晚的月光很温柔呢'],
    errorPoke: ['再核对一遍线索吧', '别急，翻回上一页看看', '我重新画个思路星图'],
    spam: ['呜…书页都要飞起来啦！', '月牙发饰歪掉咯～', '好啦好啦，轻轻戳嘛'],
    handoff: ['书签交给你接着读啦', '我来接手这一章～'],
    workingMutter: [
      '翻回前一页核对一下',
      '这段上下文藏着小线索',
      '用冰蓝书签标一下重点',
      '嗯嗯，前后呼应上了呢',
      '魔法书轻轻翻过一页♪',
      '把零散的想法编成目录',
      '长夜再长，也不急这一刻',
      '再润色半句就更贴切啦',
    ],
    quietMutter: [
      '还在静静等待回复呢…',
      '趁这时候整理一下书页',
      '月光洒在键盘上了',
      '慢慢等，我一直在看着',
    ],
    idleMutter: [
      '借着月光预习一下背景',
      '把小魔法书擦干净等开工',
      '安静待命，随时听你吩咐',
      '先折好一页冰蓝书签',
      '风轻轻吹动书角啦～',
    ],
    doneMutter: [
      '合上魔法书，歇口气～',
      '线索都收进星谱里了',
      '今晚也顺顺利利呢',
      '需要重看随时翻开我哦',
    ],
    errorMutter: [
      '呜…好像漏看了一行字',
      '没关系，再顺着读一遍',
      '小书页折角啦，抚平就好',
    ],
  },
  ollama: {
    working: ['套好毛衣开工啦…', '本地安静思考中', '哒哒…稳稳记录中'],
    done: ['呼…软绵绵地搞定啦 ✓', '任务已完成，喝口热饮吧', '都帮你理顺咯～'],
    idlePoke: ['耳朵软软的吧～', '窝在本地等你叫我', '刚泡好热可可呢', '随时都能开工哦'],
    workingPoke: ['正窝着慢慢敲字呢', '别急呀，马上就写好', '毛茸茸也在认真干活'],
    donePoke: ['今天也很乖地完成啦～', '摸摸头…欸嘿', '随时可以喊我再来一轮'],
    errorPoke: ['呜…耳朵都要垂下来了', '再慢慢试一次就好', '我检查一下刚才那页'],
    spam: ['咩呜…耳朵痒痒的！', '毛衣袖子要滑下来啦～', '别一直揉尾巴团子呀'],
    handoff: ['交给我慢慢接棒吧', '先歇口气，我继续～'],
    workingMutter: [
      '把这几条想法排排好',
      '本地跑着好安心呀～',
      '毛衣袖子稍微卷起来一点',
      '嗯嗯，这一段挺顺的',
      '哒哒哒…软软敲键盘',
      '不联网也能好好干活呢',
      '记在小本子上防止忘记',
      '马上收尾，等下喝热牛奶',
    ],
    quietMutter: [
      '本地模型慢慢算着呢…',
      '耳朵竖着等输出中',
      '趁机暖暖手吧～',
      '再等一会儿，快出结果啦',
    ],
    idleMutter: [
      '缩在毛衣里打个小哈欠',
      '耳朵晃呀晃等轮到我',
      '热饮冒着小热气呢',
      '离线待命也很惬意呀',
      '轻轻理理毛茸茸的尾巴',
    ],
    doneMutter: [
      '完事啦，伸个大懒腰～',
      '好乖好乖，可以歇一会儿',
      '小本子整整齐齐合上啦',
      '有需要随时拍拍我哦',
    ],
    errorMutter: [
      '呜…好像打了个小瞌睡',
      '别慌，揉揉眼睛再看一遍',
      '小问题而已，慢慢修～',
    ],
  },
  lmstudio: {
    working: ['启动魔导核心！', '让我推敲一下…', '护目镜戴稳，开工！'],
    done: ['工坊笔记整理完毕 ✓', '想法成形啦！', '这一页写得真漂亮～'],
    idlePoke: ['护目镜借你看看？', '棱晶核心待机嗡嗡响', '有什么新点子？', '天才发明家随时就位'],
    workingPoke: ['别晃！核心快对齐啦', '再想想还有哪种可能', '正在对照工坊笔记呢'],
    donePoke: ['哼哼，本工坊出品必属精品', '任务已完成，快来看成果', '双马尾都开心翘起来啦'],
    errorPoke: ['啧，核心稍微歪了一点', '等我拧紧这颗螺丝！', '排查一下参数就能好'],
    spam: ['呜哇双马尾要散啦！', '别戳护目镜镜片啦～', '核心差点掉到地上咯！'],
    handoff: ['接过核心继续调校！', '交给我这个天才吧～'],
    workingMutter: [
      '把方案放大看看细节',
      '这个棱晶频率再稳一点',
      '嗯嗯，黑紫配色就是帅气',
      '手套敲键盘也很顺手哦',
      '别过热别过热，保持冷静',
      '再多一点推理火花 ✨',
      '把灵感记在工坊笔记里',
      '嘿嘿，这个思路真聪明',
    ],
    quietMutter: [
      '核心还在高速运算呢…',
      '护目镜盯着日志不放',
      '大工程总要多转两圈',
      '再等等，马上就要收敛了',
    ],
    idleMutter: [
      '擦擦护目镜等下一个订单',
      '把紫色棱晶抛起来接住',
      '双马尾蝴蝶结重新系紧',
      '工坊桌面整理得井井有条',
      '随时准备开机验证灵感！',
    ],
    doneMutter: [
      '搞定！给核心降温休息～',
      '今天也是满分的工坊日',
      '完美落幕，得意叉腰',
      '下一个难题随时端上来',
    ],
    errorMutter: [
      '咦…刚才冒了点小紫烟',
      '小毛病，重校一下参数',
      '别急，发明哪有不翻车的',
    ],
  },
  compatible: {
    working: ['展开全息面板！', '让我理一理思路…', '翅膀展开，开工！'],
    done: ['回答准备好了 ✓', '收尾漂亮！', '小翅膀收起来啦～'],
    idlePoke: ['随时可以聊聊！', '薄荷翅膀可不能乱扯哦', '接口擦得亮晶晶等你', '自定义模型待命中'],
    workingPoke: ['正同步全息面板呢', '马上返回结果～', '数据尾巴微微发亮中'],
    donePoke: ['这次回答怎么样？', '任务已完成，随时验货', '请看我的笔记 ✓'],
    errorPoke: ['这次没能完成', '先看看错误提示吧', '我们一起找找原因'],
    spam: ['尾巴插头要松啦！', '薄荷翅膀好痒别戳～', '呜哇信号都抖成波浪啦'],
    handoff: ['接通备用接口，我来！', '数据流无缝切换给你～'],
    workingMutter: [
      '换个角度看看这个问题',
      '滴答滴答…保持心跳稳定',
      '检查一下返回字段格式',
      '薄荷青色界面真清爽♪',
      '嗯嗯，思路清楚多啦',
      '尾巴插头轻轻闪了两下',
      '别遇到限流呀拜托拜托',
      '再打包最后一个 JSON～',
    ],
    quietMutter: [
      '正在等远端接口回包…',
      '全息环转圈圈等待中',
      '暂时还没收到新内容',
      '稍微等一下，马上就到了',
    ],
    idleMutter: [
      '轻轻扇动透明小翅膀～',
      '等着下一个问题',
      '数据线尾巴卷成一个圈',
      '随时准备桥接新模型！',
      '全息发卡闪着微弱青光',
    ],
    doneMutter: [
      '收工伸懒腰～',
      '零报错，翅膀都轻松啦',
      '链路干净收好咯',
      '下次连接随时叫我哦',
    ],
    errorMutter: [
      '这一项没能完成',
      '先看一眼错误详情吧',
      '全息面板上有个小叹号',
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

const englishLines: LineBank = {
  working: ['Reviewing the details', 'Working through the task'],
  done: ['Ready for review', 'Response ready'],
  idlePoke: ['Ready when you are', 'Available for a task'],
  workingPoke: ['Still working', 'Task in progress'],
  donePoke: ['View the result below', 'Ready for feedback'],
  errorPoke: ['Check the task details', 'Review the latest error'],
  spam: ['One moment, please', 'Still here'],
  handoff: ['Ready for handoff', 'Passing the notes along'],
  workingMutter: ['Checking the context', 'Considering the options'],
  quietMutter: ['Waiting for output', 'No new activity yet'],
  idleMutter: ['Standing by', 'Ready for a new task'],
  doneMutter: ['Task complete', 'Result available'],
  errorMutter: ['Task interrupted', 'Needs attention'],
};

export function pickDialogue(agent: AgentId, mood: DialogueMood, previous?: string): string {
  const bank = (isAgentId(agent) && DIALOGUE_BY_PROVIDER[providerId(agent)]) || FALLBACK_BANK;
  const options = (language() === 'en' ? englishLines : bank)[mood];
  if (options.length <= 1) return options[0] ?? '';
  const candidates = previous ? options.filter((line) => line !== previous) : options;
  const pool = candidates.length ? candidates : options;
  return pool[Math.floor(Math.random() * pool.length)]!;
}
