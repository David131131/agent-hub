import { setTimeout as delay } from 'node:timers/promises';
import { guardedReader } from './closedHelp.js';
import type { WebContents } from 'electron';
import type { Check } from '../../../src/core/verification.js';
import type { BrowserProbe, Observation } from '../checks/contract.js';

interface Choice {
  name: string;
  role: string;
  type?: string;
  selected: boolean;
}
export interface Station {
  choices: Choice[];
  current: number;
  confirmed: boolean;
  frequency?: number;
}

// Closed, read-only function in the isolated world. No user selectors,
// actions, app globals, URLs or page-provided methods are evaluated.
function station(closedHelp: boolean): Station | null | undefined {
  const tidy = (s?: string | null) => s?.replace(/\s+/g, ' ').trim() ?? '';
  const hint = /频道|电台|曲目|\b(?:channels?|(?:radio )?stations?|tracks?)\b/i;
  const group = /^(?:(?:选择|切换)?(?:频道|电台|曲目)(?:列表|选择|切换)?|(?:select )?(?:channels?|(?:radio )?stations?|tracks?)(?: list)?)$/i;
  const direct = /^(?:频道|电台|曲目|channel|(?:radio )?station|track)\s*[-#]?\s*(?:[A-Z]|\d{1,3}|[一二三四五六七八九十])$/i;
  const action = /打开|关闭|访问|关注|收藏|点赞|兑换|投票|邀请|加入|发送|确认|取消|跳转|设置|播放|暂停|下一首|上一首|\b(?:open|close|send|confirm|cancel|vote|like|join|follow|invite|next|play|pause|previous|favorite)\b/i;
  const risk = /登录|注册|退出|付款|支付|付费|转账|删除|注销|上传|下载|发布|下单|购买|会员|解锁|收费|充值|订阅|保存|分享|授权|免费试用|银行卡|账户|账号|密码|验证码|隐私|添加|新建|清空|提交|移除|重置|[￥$€£]|\b(?:sign[ -]?(?:in|out|up)|log[ -]?(?:in|out)|checkout|pay|paid|payment|purchase|buy|upload|download|publish|premium|vip|unlock|subscribe|trial|save|share|account|password|add|new|delete|remove|submit|reset)\b/i;
  const text = document.body?.innerText ?? '';
  const groups = document.querySelectorAll<HTMLElement>('[aria-label]');
  const named = groups.length <= 256 ? Array.from(groups).filter(el =>
    el.matches('[role=tablist],[role=radiogroup],[role=group],fieldset,nav,section,div,ul,ol') &&
    group.test(tidy(el.getAttribute('aria-label')))) : [];
  if (!named.length && !hint.test(text)) return;
  // A track playlist with a selected row belongs to the extended transport
  // checker. Do not treat adjacent favorite buttons as radio presets.
  if (named.length === 1 && named[0].matches('ul,ol') &&
      /曲目|\btracks?\b/i.test(tidy(named[0].ariaLabel)) &&
      named[0].querySelectorAll('li button[aria-current]:not([aria-pressed],[role])').length >= 2) return;
  const query = 'button,input[type=radio],[role=radio],[role=tab]';
  const controls = (named[0] ?? document.body).querySelectorAll<HTMLElement>(query);
  // An ordinary article mentioning "tracks" or "channels" is not a player.
  if (!controls.length || (!named.length && (controls.length > 64 || !Array.from(controls).some(el => {
    const label = el instanceof HTMLInputElement ? el.labels?.[0] : el;
    return direct.test(tidy(label?.innerText));
  })))) return;
  if (named.length > 1 || groups.length > 256 || text.length > 50000 || risk.test(text) || risk.test(document.title) ||
    (!closedHelp && document.querySelector('form')) ||
    document.querySelector('[form],[formaction],input:not([type=radio],[type=range]),textarea,select,[contenteditable],a[href],[download],dialog[open],[role=dialog],[popover],[popovertarget],iframe,object,embed') ||
    Array.from(groups).some(el => risk.test(el.getAttribute('aria-label')!))) return null;

  function visible(el: HTMLElement, rect = el.getBoundingClientRect()) {
    if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) ||
      el.closest('[inert],[aria-hidden=true]') || rect.width < 4 || rect.height < 6 ||
      rect.x < 0 || rect.y < 0 || rect.right > innerWidth || rect.bottom > innerHeight) return false;
    return el.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
  }
  if (controls.length > 64) return null;
  const choices: Choice[] = [];
  let owner: HTMLElement | null = null;
  let radioGroup: string | undefined;
  for (const el of controls) {
    const radio = el instanceof HTMLInputElement && el.type === 'radio';
    const label = radio ? el.labels?.[0] : el;
    const name = tidy(label?.innerText);
    if (!named.length && !direct.test(name)) continue;
    if (!label || !visible(el) || !visible(label) ||
      el.matches(':disabled,[aria-disabled=true]') || el.closest('[aria-disabled=true]') ||
      el.querySelector('button,input,[role=button],[role=radio],[role=tab]') ||
      !/^[\p{L}\p{N} .#-]{1,32}$/u.test(name) || risk.test(name) || action.test(name) ||
      (el.hasAttribute('aria-label') && tidy(el.getAttribute('aria-label')) !== name)) return null;
    const container = named[0] ?? (radio && label.contains(el) ? label.parentElement : el.parentElement);
    if (!container || (owner && owner !== container)) return null;
    owner = container;
    const button = el instanceof HTMLButtonElement;
    if (!radio && (!button || el.type !== 'button')) return null;
    if (radio) {
      if (!el.name || (radioGroup && radioGroup !== el.name)) return null;
      radioGroup = el.name;
    }
    const role = el.getAttribute('role') || (radio ? 'radio' : 'button');
    const flag = role === 'tab' ? 'aria-selected' : role === 'radio' ? 'aria-checked' : role === 'button' ? 'aria-pressed' : '';
    const state = radio ? String(el.checked) : el.getAttribute(flag);
    if (!flag || (radio && role !== 'radio') || (state !== 'true' && state !== 'false')) return null;
    choices.push({ name, type: radio ? 'radio' : 'button', role, selected: state === 'true' });
  }
  if (choices.length < 2 || choices.length > 12 || new Set(choices.map(c => c.name)).size !== choices.length ||
      choices.some(c => c.role !== choices[0].role || c.type !== choices[0].type) ||
      choices.filter(c => c.selected).length !== 1) return null;
  const current = choices.findIndex(c => c.selected);

  // Independent visible text must identify only the active station. Neither a
  // button's own label, a hidden panel, an aria flag nor a ticking clock counts.
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  const seen = new Set<number>();
  for (let n = 0, node = walker.nextNode(); node; node = walker.nextNode()) {
    if (++n > 3000) return null;
    const el = node.parentElement;
    if (!el || el.closest('script,style,noscript,button,label,summary,[role=tab],[role=button],[role=radio]')) continue;
    const line = tidy(node.nodeValue);
    if (!line || line.length > 80) continue;
    for (const [i, choice] of choices.entries()) {
      if (!line.endsWith(choice.name)) continue;
      const prefix = line.slice(0, -choice.name.length).trim();
      if (prefix && !/^(?:当前(?:频道|电台|曲目)?|正在播放|正在收听|now playing|current(?: channel| station| track)?)\s*[:：]?$/i.test(prefix)) continue;
      range.selectNodeContents(node);
      const css = getComputedStyle(el);
      if (parseFloat(css.fontSize) >= 8 && css.color !== 'rgba(0, 0, 0, 0)' && visible(el, range.getBoundingClientRect())) seen.add(i);
    }
  }
  if (seen.size) return { choices, current, confirmed: seen.size === 1 && seen.has(current) };

  // Some radios render only the current FM frequency outside the presets.
  // Require an independent, explicitly labelled display and all its visible
  // text, not an arbitrary number, animation or off-screen accessibility label.
  const unconfirmed = { choices, current, confirmed: false };
  if (!named.length || !/频道|电台|channel|station/i.test(named[0].getAttribute('aria-label')!)) return unconfirmed;
  const outputs = document.querySelectorAll<HTMLElement>('output,[role=status]');
  if (outputs.length > 16) return unconfirmed;
  let frequency: number | undefined;
  for (const el of outputs) {
    const match = /^FM\s*(\d{2,3}\.\d{1,2})\s*MHz$/i.exec(tidy(el.textContent));
    if (!match) continue;
    if (frequency !== undefined || named[0].contains(el) ||
        el.closest('button,label,summary,[role=tab],[role=button],[role=radio]') ||
        !visible(el) || el.childElementCount > 4) return unconfirmed;
    const parts = [el, ...Array.from(el.children)];
    for (const part of parts) {
      if (!(part instanceof HTMLElement) || (part !== el && part.childElementCount)) return unconfirmed;
      const css = getComputedStyle(part);
      if (!visible(part) || css.clipPath !== 'none' || css.color === 'rgba(0, 0, 0, 0)' ||
          parseFloat(css.fontSize) < 8) return unconfirmed;
      for (const text of Array.from(part.childNodes)) {
        if (text.nodeType !== Node.TEXT_NODE || !tidy(text.nodeValue)) continue;
        range.selectNodeContents(text);
        if (!visible(part, range.getBoundingClientRect())) return unconfirmed;
      }
    }
    frequency = Number(match[1]);
    if (frequency < 76 || frequency > 108) return unconfirmed;
  }
  return { choices, current, confirmed: frequency !== undefined, frequency };
}

// Only a freshly observed, unique safe probe ID may be clicked. Button
// aria-pressed is not exposed by the probe, so station() reads it separately.
export function channelTarget(page: Observation, state: Station, index: number) {
  if (page.sensitive || page.controls.some(c => c.sensitive !== false) || index === state.current) return;
  if (!sameStations(state, state, state.current) || state.choices.length < 2 ||
    new Set(state.choices.map(c => c.name)).size !== state.choices.length) return;
  let found: number | undefined;
  for (const [i, choice] of state.choices.entries()) {
    if (!(choice.type === 'radio' && choice.role === 'radio') &&
        !(choice.type === 'button' && ['tab', 'radio', 'button'].includes(choice.role))) return;
    const options = page.controls.filter(c => c.name === choice.name);
    const c = options[0];
    if (options.length !== 1 || c.role !== choice.role || c.type !== choice.type || c.disabled || c.href ||
      (c.role === 'tab' && c.selected !== choice.selected) || (c.role === 'radio' && c.checked !== choice.selected)) return;
    if (i === index) found = c.id;
  }
  return found;
}

export function sameStations(before: Station, after: Station, next: number) {
  return after.current === next && after.choices[next]?.selected === true && before.choices.length === after.choices.length &&
    before.choices.every(({ role, type, name }, i) => {
      const c = after.choices[i];
      return c.name === name && c.role === role && c.type === type && c.selected === (i === next);
    });
}

export async function checkChannel(wc: WebContents, probe: BrowserProbe, signal: AbortSignal,
  allowed: () => boolean): Promise<Check | undefined> {
  const name = '页面验收 · 频道';
  const skipped: Check = { name, state: 'skipped', detail: '未能安全核实频道切换与还原。' };
  const read = (): Promise<Station | null | undefined> =>
    wc.executeJavaScriptInIsolatedWorld(17414, [{ code: guardedReader(station) + '()' }]);
  const safe = () => !signal.aborted && !probe.signal.aborted && wc.isAudioMuted() && allowed();
  try {
    const first = await read();
    if (first === undefined) return;
    if (!first?.confirmed || !safe()) return skipped;
    const next = (first.current + 1) % first.choices.length;
    const click = async (from: Station, index: number) => {
      const target = async () => {
        if (!safe()) return;
        const page = await probe.observe();
        const current = await read();
        if (current && sameStations(from, current, from.current) && current.confirmed === from.confirmed &&
            current.frequency === from.frequency && safe())
          return channelTarget(page, current, index);
      };
      const hover = await target();
      if (!hover) return false;
      await probe.perform({ type: 'hover', id: hover });
      // A hover can disclose a paywall, change the list or open a dialog.
      // Ask the probe for a fresh ID and repeat the complete safety check.
      const id = await target();
      if (!id) return false;
      await probe.perform({ type: 'click', id });
      await delay(100, undefined, { signal });
      return safe();
    };
    if (!await click(first, next)) return skipped;
    const other = await read();
    if (!other || !sameStations(first, other, next)) return skipped;
    // Restore a safely identifiable selection even if content did not update.
    if (!await click(other, first.current)) return skipped;
    const back = await read();
    if (!other.confirmed || !back?.confirmed || !sameStations(first, back, first.current) || !safe()) return skipped;
    if (first.frequency !== back.frequency || (first.frequency === undefined) !== (other.frequency === undefined) ||
        (first.frequency !== undefined && first.frequency === other.frequency)) return skipped;
    return { name, state: 'passed', detail: '抽查了一个频道的选中状态与可见内容变化，已切回原选项。' };
  } catch {
    signal.throwIfAborted();
    return skipped;
  }
}
