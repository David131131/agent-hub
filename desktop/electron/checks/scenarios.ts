import { setTimeout as sleep } from 'node:timers/promises';
import type { BrowserStep } from '../../src/shared/checks.js';
import type { BrowserAction, BrowserProbe, Control, Observation } from './contract.js';

interface Options {
  goal?: string;
  signal: AbortSignal;
  checkpoint: () => Promise<void>;
  emit: (step: BrowserStep) => void;
}
type Page = Observation & { scrollTop?: number };
type Target = Control & { focused?: boolean };
interface Transition {
  key: string;
  action: BrowserAction;
  verified: (page: Page) => boolean;
  undo?: (page: Page) => Transition | undefined;
}
interface Scenario {
  title: string;
  goal: RegExp;
  evidence: string;
  plan: (page: Page) => Transition | undefined;
}

const unsafe = /登录|登陆|注册|密码|验证码|付款|支付|转账|扣款|购买|下单|订阅|删除|清空|提交|授权|发送|发布|上传|\b(?:log\s*in|sign\s*(?:in|up)|register|password|otp|auth|authorize|pay(?:ment)?|buy|delete|submit|upload|purchase|checkout|send|transfer|publish)\b/i;
const normalize = (s: string) => s.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
const name = (el: Control) => normalize(el.name);
const isButton = (c: Control) => c.role === 'button' && (!c.type || c.type === 'button');
const usable = (el: Control) =>
  Number.isSafeInteger(el.id) && el.id > 0 && !el.disabled && !el.sensitive && el.href === undefined &&
  !/^(submit|reset|image|password|file|hidden)$/i.test(el.type ?? '') && el.name.length < 80;
function only(page: Page, match: (el: Target) => boolean) {
  const list = page.controls.filter(el => usable(el) && match(el));
  return list.length === 1 ? list[0] : undefined;
}
const exact = (page: Page, ref: Control) =>
  only(page, c => c.role === ref.role && c.type === ref.type && name(c) === name(ref));

// Names must be whole, recognized control labels. Text in titles, goals or the document
// is never executed as an instruction or passed to the browser as input.
const countLabel = /^(计数器?|点击次数|已点击|点击|count(?:er)?|clicks?)\s*(?:is|[:=])?\s*(\d{1,6})\s*(?:次|times?)?$/;
const increment = /^(increment(?: count)?|增加计数|计数加一|\+1)$/;
function counter(page: Page): Transition | undefined {
  const el = only(page, c => isButton(c) && (countLabel.test(name(c)) || increment.test(name(c))));
  if (!el) return;
  const direct = name(el).match(countLabel);
  const read = (p: Page) => {
    if (direct) {
      const button = only(p, c => isButton(c) && countLabel.test(name(c)));
      const next = button && name(button).match(countLabel);
      return next && next[1] === direct[1] ? Number(next[2]) : undefined;
    }
    const hits = normalize(p.text).matchAll(/(?:^|\s)(?:计数器?|点击次数|count(?:er)?)\s*(?:is|[:=])?\s*(\d{1,6})(?=\s|$)/g);
    const first = hits.next().value;
    return first && hits.next().done ? Number(first[1]) : undefined;
  };
  const initial = read(page);
  if (initial === undefined || initial >= 999999) return;
  return {
    key: name(el) + '/' + initial,
    action: { type: 'click', id: el.id },
    verified: p => read(p) === initial + 1,
  };
}

function toggle(
  match: (el: Target) => boolean, flag: 'checked' | 'selected' | 'expanded', hover = false,
): Scenario['plan'] {
  return page => {
    const el = only(page, c => match(c) && (flag === 'checked' ? typeof c.checked === 'boolean' : c[flag] === false));
    if (!el) return;
    const before = el[flag];
    return {
      key: el.role + '/' + name(el) + '/' + before,
      action: { type: hover ? 'hover' : 'click', id: el.id },
      verified(p) {
        const same = exact(p, el);
        if (same) return same[flag] === !before;
        // A disclosure commonly changes its accessible name to “collapse”.
        return flag === 'expanded' && !!only(p, c =>
          isButton(c) && c.expanded === true && /^(收起|折叠|收起详情|collapse|show less)$/.test(name(c)) &&
          !exact(page, c));
      },
    };
  };
}

function search(page: Page): Transition | undefined {
  const field = only(page, c =>
    (c.role === 'searchbox' || c.role === 'textbox') && (!c.type || /^(text|search)$/.test(c.type)) &&
    (/^(?:搜索|查找|筛选|search|filter)(?:框|关键词|内容|文件|商品|项目| items| files| products)?(?:\.+)?$/.test(name(c)) ||
      (c.type === 'search' && !name(c))));
  if (!field || field.value !== '') return;
  const marker = 'agent-hub-test';
  return {
    key: name(field),
    action: { type: 'fill', id: field.id, value: marker },
    verified: p => exact(p, field)?.value === marker,
    undo(p) {
      const current = exact(p, field);
      if (current?.value !== marker) return;
      return {
        key: name(field), action: { type: 'fill', id: current.id, value: '' },
        verified: next => exact(next, field)?.value === '',
      };
    },
  };
}

function scroll(page: Page): Transition | undefined {
  if (page.scrollTop !== 0 || page.scrollHeight - page.height < 120) return;
  return {
    key: 'scroll', action: { type: 'scroll', y: 96 },
    verified: p => (p.scrollTop ?? 0) > 0,
    undo(p) {
      if (!p.scrollTop || p.scrollTop <= 0 || p.scrollTop > 100) return;
      return { key: 'scroll', action: { type: 'scroll', y: -Math.ceil(p.scrollTop) }, verified: next => next.scrollTop === 0 };
    },
  };
}

function keyboard(page: Page): Transition | undefined {
  const focus = (p: Page) => only(p, c => c.focused === true);
  const current = focus(page);
  if (!page.controls.some(c => 'focused' in c) || page.controls.some(c => !usable(c) || unsafe.test(name(c)))) return;
  return {
    key: current ? name(current) : 'body', action: { type: 'press', key: 'Tab' },
    verified(p) {
      const next = focus(p);
      return !!next && (!current || name(next) !== name(current) || next.role !== current.role);
    },
  };
}

const scenarios: Scenario[] = [
  { title: '计数按钮', goal: /计数|点击次数|\b(?:count(?:er|s)?|increment)\b/, evidence: '点击后计数恰好增加 1。', plan: counter },
  {
    title: '主题开关', goal: /深色|浅色|主题|暗色|夜间|theme|dark mode/,
    evidence: '主题开关的选中状态已切换，页面配色需另行检查。',
    plan: toggle(c => (isButton(c) || c.role === 'switch' || c.role === 'checkbox') &&
      /^(?:切换)?(?:主题|深色模式|浅色模式|夜间模式|暗色模式|dark mode|theme|toggle theme)$/.test(name(c)), 'checked'),
  },
  {
    title: '展开详情', goal: /(?<!悬停)展开|折叠|expand|disclosure/, evidence: '点击后控件已标记为展开。',
    plan: toggle(c => isButton(c) && /^(展开|展开详情|显示详情|更多|详情|expand|details|show more)$/.test(name(c)), 'expanded'),
  },
  {
    title: '悬停展开', goal: /悬停|hover/, evidence: '鼠标悬停后控件已标记为展开。',
    plan: toggle(c => isButton(c) && /^(悬停展开|悬停查看详情|hover for details)$/.test(name(c)), 'expanded', true),
  },
  {
    title: '切换标签', goal: /选项卡|标签|页签|\btab[s]?\b(?! key)/, evidence: '目标标签已从未选中变为选中。',
    plan: toggle(c => c.role === 'tab' &&
      /^(?:详情|介绍|概览|首页|简介|说明|全部|预览|标签\s*[一二三\d]|tab\s*\d|details|overview|about|home|all)$/.test(name(c)), 'selected'),
  },
  { title: '搜索框输入', goal: /搜索|查找|筛选|search|filter/, evidence: '已输入并清空测试词，未提交或验证搜索结果。', plan: search },
  { title: '页面滚动', goal: /滚动|scroll/, evidence: '页面已向下滚动并返回顶部。', plan: scroll },
  { title: '键盘焦点', goal: /键盘|焦点|keyboard|\btab key\b/, evidence: '按 Tab 后焦点已移动到控件。', plan: keyboard },
];

const attention = '请手动检查该操作。';
export async function runScenarios(probe: BrowserProbe, options: Options): Promise<void> {
  const signal = AbortSignal.any([options.signal, probe.signal]);
  let remaining = 15_000;
  // Bound all probe I/O, but exclude time spent waiting for the user's handoff.
  async function wait<T>(work: () => Promise<T>, pause = false) {
    signal.throwIfAborted();
    const started = Date.now();
    if (!pause && remaining <= 0) throw Error();
    let timer: ReturnType<typeof setTimeout> | undefined, abort!: () => void;
    const stop = new Promise<never>((_, reject) => {
      abort = () => reject(Error());
      signal.addEventListener('abort', abort, { once: true });
      if (!pause) timer = setTimeout(abort, Math.min(remaining, 2000));
    });
    try {
      const action = Promise.resolve().then(() => {
        signal.throwIfAborted();
        return work();
      });
      const result = await Promise.race([action, stop]);
      signal.throwIfAborted();
      return result;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      if (!pause) remaining -= Date.now() - started;
    }
  }
  const observe = async () => {
    const page: Page = await wait(() => probe.observe());
    if (page.sensitive || page.controls.some(c => c.type === 'password')) throw Error();
    return page;
  };
  const apply = async (transition: Transition) => {
    await wait(() => probe.perform(transition.action));
    for (let i = 0; i < 6; i++) {
      if (i) await sleep(100, undefined, { signal });
      await wait(() => options.checkpoint(), true);
      if (transition.verified(await observe())) return true;
    }
    return false;
  };
  let title = '功能检查';
  const report = (state: BrowserStep['state'], detail: string) => options.emit({ title, state, kind: 'function', detail });
  try {
    const goal = normalize((options.goal ?? '').slice(0, 1000));
    if (unsafe.test(goal)) return report('attention', '涉及账号、交易或写入操作，需人工确认。');
    const requested = scenarios.filter(s => s.goal.test(goal));
    const generic = !goal || /^(?:(?:检查|验证|验收|测试)?(?:页面)?(?:功能|交互)?|smoke test|check page)$/.test(goal);
    if (!requested.length && !generic) return report('skipped', '目标需要人工验证，未尝试无关操作。');
    const initial = await observe();
    const risky = initial.controls.some(c => c.sensitive || unsafe.test(name(c)));
    const tests = requested.length ? requested : scenarios.filter(s =>
      s.plan !== keyboard && !(risky && s.plan === scroll) && s.plan(initial));
    const missing = () => {
      if (risky) return report('attention', attention);
      report('skipped', '未识别到可安全验证的控件，请手动测试。');
    };
    if (!tests.length) return missing();
    for (const test of tests) {
      title = test.title;
      const original = test.plan(initial);
      if (!original) {
        missing();
        continue;
      }
      report('running', '准备操作并核对页面状态。');
      await wait(() => options.checkpoint(), true);
      const target = test.plan(await observe());
      if (!target || target.key !== original.key) {
        report('skipped', '控件状态已变化或目标不唯一，已跳过。');
        continue;
      }
      if (!(await apply(target))) {
        report('failed', '未观察到预期变化。' + attention);
        continue;
      }
      if (target.undo) {
        await wait(() => options.checkpoint(), true);
        const restore = target.undo(await observe());
        if (!restore || !(await apply(restore))) {
          report('attention', '页面状态已变化或未恢复，请手动检查。');
          continue;
        }
      }
      report('passed', test.evidence);
    }
  } catch {
    // Do not reflect page text, values, URLs, goals or exception strings into model feedback.
    report(signal.aborted ? 'skipped' : 'attention', signal.aborted ? '操作已停止。' : '页面敏感、超时或控件不可用。' + attention);
    signal.throwIfAborted();
  }
}
