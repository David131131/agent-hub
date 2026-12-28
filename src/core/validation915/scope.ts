import type { ValidationMode, ValidationSummary } from '../validationPolicy.js';

const browser = /网页|网站|播放[器页]|音乐|电台|静态页|页面|浏览器|前端|响应式|移动端|手机端|多尺寸|布局|\b(?:css|html|web(?:site|page)?|music|player|radio|browser|viewport|layout|responsive|mobile)\b/iu;
const interactive = /播放器|切歌|播放|音乐|频道|电台|音量|收藏|搜索|筛选|主题切换|切换主题|交互|键盘|标签页|\b(?:music|player|playback|radio|volume|tracks?|mute|favou?rites?|search|filters?|keyboard|tabs?|interactive|theme toggle)\b/iu;
const style = /颜色|改红|红色|字号|字重|间距|圆角|阴影|字体|边距|文案|拼写|措辞|错别字|背景色|图标|对齐|\b(?:colou?r|typography|spelling|typo|wording|copy text|font|spacing|padding|margin|radius|alignment|icon)\b/iu;
const functional = /新增|增加|实现|持久化|接入|逻辑|重构|架构|权限|认证|登录|支付|数据库|跨文件|安全|后端|接口|迁移|全量|完整测试|路由|\b(?:implement|add|persist|integration|logic|refactor|architecture|permission|auth|login|payment|database|security|backend|api|migration|full suite|routing)\b/iu;
const variable = /偶[发现]|间歇|不稳定|多次|反复|重复(?:性|运行|执行|测试|验证|检查|复现)|压力测试|竞态|并发|性能|基准测试|压测|时序|延迟|丢帧|动画|卡顿|超时|网络(?:波动|异常|问题|错误)|内存泄漏|随机|抖动|复现率|\b(?:flak\w*|intermittent|repeat\w*|retry|multiple times|twice|thrice|race|concurren\w*|perf(?:ormance)?|benchmarks?|stress|timing|latency|animation|timeout|network|leak|random\w*)\b/iu;

// A heading/caption or a literal CSS custom property is often specified
// without saying "style". Require an explicit narrow edit. A requested
// browser probe or a change to behaviour must keep its full guidance.
const limited = /(?:只|仅)(?:需要|需|允许)?(?:将|把|更改|修改|改|调整|替换|更新)|\bonly\b/iu;
const titleEdit = /(?:将|把)(?:网页|页面|浏览器|页面主|网站)(?:的)?标题(?:换|改|修改|更改)(?:成|为)/u;
const wording = /标题|简介|副标题|按钮文字|显示文字|\b(?:title|heading|headline|subtitle|caption|button text)\b/iu;
const customStyle = /--[a-z_][\w-]{0,79}\b/iu;
const behavior = /调试|排查|故障|崩溃|修复|报错|失败|失效|遮挡|联动|事件处理|点击后|切换时|排序|支持|还要|快捷键|交互测试|validate_page|网页验收|\b(?:fix|broken|crash|debug|reproduce|regression|handle|handler|support|toggle|workflow|interactive|sort)\b/iu;
const probe = /检查|验证|核对|测试|回归|\b(?:test|check|verify|regression)\b/iu;

function surfaceEdit(text: string) {
  if (text.length > 240 || functional.test(text) || behavior.test(text)) return false;
  if (interactive.test(text) && probe.test(text)) return false;
  if (style.test(text) || titleEdit.test(text)) return true;
  if (!limited.test(text)) return false;
  return wording.test(text) || (/\bcss\b|样式/iu.test(text) && customStyle.test(text));
}

// Counts can sit on either side of the command. Match a trial unit, not
// incidental counts such as “test 6 pages” or “add 10 items”.
const repeatedTrial = /(?:(?<!\d)(?:[2-9]|[1-9]\d+)|[二两三四五六七八九十百千万多几][零一二两三四五六七八九十百千万]{0,12}|一[百千万])\s*(?:次|轮|遍)|\b(?:[2-9]|[1-9]\d+|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|several|many|multiple)\s+(?:(?:consecutive|successive|separate|independent)\s+)?(?:times|runs|rounds|iterations|trials|attempts|checks|repetitions|cycles)\b|\b(?:run|test|check|loop)\b[^\n.!?]{0,60}\b(?:[2-9]|[1-9]\d+)x\b/iu;

// Only decides extra guidance / optional checks to propose. No authorization,
// pass/fail, command or native capability depends on this text classification.
export function validationScope(request: string, mode: ValidationMode) {
  const repeatExpected = variable.test(request) || repeatedTrial.test(request.normalize('NFKC'));
  const page = browser.test(request);
  const small = !repeatExpected && surfaceEdit(request);
  const scope: ValidationSummary['scope'] = repeatExpected || mode === 'deep' ? 'investigation' :
    mode === 'economy' || (mode === 'smart' && small) ? 'focused' : 'standard';
  const offerExtended = page && (mode === 'deep' || (mode === 'smart' && !small && interactive.test(request)));
  return { scope, repeatExpected, page, offerExtended, small };
}
