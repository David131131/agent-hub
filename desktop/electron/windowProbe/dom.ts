import type { DesktopCase } from '../../src/shared/desktopChecks.js';
import type { Outcome } from './results.js';

export interface PageRequest {
  href: string;
  step: DesktopCase;
  phase: 'act' | 'verify' | 'capture';
  word: string;
  expires: number;
}

// Serialized as a closed function for a separate JS world. Return only codes,
// never DOM nodes, labels, page text, input values, URLs or exception details.
export function inspectWindow(req: PageRequest): Outcome {
  if (
    location.href !== req.href ||
    location.protocol !== 'file:' ||
    Date.now() > req.expires ||
    !document.body ||
    document.visibilityState !== 'visible'
  )
    return 'blocked';
  const { action, target, expected } = req.step;
  const clean = (text: string) =>
    text
      .normalize('NFKC')
      .replace(/[\u200b-\u200f\ufeff]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  function displayed(el: Element) {
    const bounds = el.getBoundingClientRect();
    return !!(bounds.width && bounds.height && el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }));
  }
  function visible(el: Element, rect = el.getBoundingClientRect()) {
    const x = (Math.max(0, rect.left) + Math.min(innerWidth, rect.right)) / 2;
    const y = (Math.max(0, rect.top) + Math.min(innerHeight, rect.bottom)) / 2;
    return (
      x >= 0 &&
      y >= 0 &&
      x < innerWidth &&
      y < innerHeight &&
      el.contains(document.elementFromPoint(x, y)) &&
      displayed(el)
    );
  }
  const danger =
    /登录|登入|登出|注册|授权|提交|删除|移除|清空|注销|付款|支付|结算|转账|汇款|下单|购买|发布|上传|发送|密码|口令|账号|验证码|密钥|令牌|私钥|银行卡|身份证|手机号|邮箱|同意并|确认订单|绑定账户|更改密码|确认操作|登陆|许可请求|解锁|\b(?:oauth|unlock|authorize|consent|grant|permission|log[ -]?(?:in|out)|sign[ -]?(?:in|up|out)|register|authenticate|submit|remove|delete|erase|pay(?:ment)?|checkout|purchase|transfer|buy|publish|upload|send|password|passcode|secret|token|cookie|authorization|bearer|api[ _-]?key|otp|one[ -]?time|credit[ -]?card|cvv|cvc)\b|[\w.+-]{1,64}@[\w.-]{1,255}\.[a-z]{2,}|(?:\d[ -]?){13,19}|1[3-9]\d{9}|(?:sk-|ghp_|github_pat_|AKIA)[\w.-]{8,}|eyJ[\w-]+\.[\w-]+\./i;
  const privateName =
    /pass(?:word|code|wd)|auth(?:entication|orization)?|token|secret|session[-_]?id|api[-_]?key|one[-_]?time|otp|credit[-_]?card|cc-|cvv|cvc|e-?mail|phone|passport|account|username|address|身份证|银行|账号|帐号|真实姓名|地址|密[码钥]|凭[据证]/i;
  const text = clean(document.body.innerText);
  if (
    text.length > 150000 ||
    danger.test(text) ||
    danger.test(clean(document.title)) ||
    danger.test(
      clean(decodeURIComponent(location.pathname.split('/').pop() + ' ' + location.hash + location.search)),
    ) ||
    document.querySelectorAll('*').length > 6000
  )
    return 'private';
  const searches: HTMLInputElement[] = [];
  for (const el of document.querySelectorAll<HTMLElement>('*')) {
    if (el.shadowRoot || el.tagName.includes('-')) return 'blocked';
    if (el.matches('iframe,webview,object,embed,video,canvas,dialog[open],[aria-modal=true]')) return 'private';
    if (!displayed(el)) continue;
    if (
      el.matches(
        'dialog,[role=dialog],[role=alertdialog],form,textarea,select,[contenteditable]:not([contenteditable=false]),[role=textbox]:not(input),[role=searchbox]:not(input)',
      )
    )
      return 'private';
    const label = clean(
      ['aria-label', 'title', 'alt', 'placeholder', 'autocomplete', 'name']
        .map((k) => el.getAttribute(k) || '')
        .join(' '),
    );
    if (
      danger.test(label) ||
      (el.matches('button,[role=button],[role=tab],summary') && danger.test(clean(el.id.replace(/[_-]/g, ' '))))
    )
      return 'private';
    if (el instanceof HTMLInputElement) {
      if (
        !(el.type === 'search' || (el.type === 'text' && el.getAttribute('role') === 'searchbox')) ||
        el.form ||
        privateName.test(el.id + ' ' + label) ||
        (el.value !== '' && el.value !== req.word)
      )
        return 'private';
      searches.push(el);
    }
    if (req.phase === 'capture') {
      const css = getComputedStyle(el);
      if (
        el.matches('img,svg,image,picture') ||
        css.backgroundImage.includes('url(') ||
        ['::before', '::after'].some((p) => !['normal', 'none', '""'].includes(getComputedStyle(el, p).content))
      )
        return 'private';
    }
  }
  if (req.phase === 'capture') return text && hasText('') ? 'ok' : 'blank';

  // Require actual on-screen text. Placeholder/value/hidden nodes and clipped
  // or obscured matches cannot satisfy assertions.
  function hasText(needle: string) {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const n = walker.currentNode;
      const parent = n.parentElement;
      if (!parent || parent.closest('script,style,noscript,template,input,textarea,select,[aria-hidden=true]'))
        continue;
      const offset = needle ? (n.textContent?.indexOf(needle) ?? -1) : (n.textContent?.search(/\S/) ?? -1);
      if (offset < 0) continue;
      if (action === 'search' && parent.closest('button,label,[role=tab]')) continue;
      const range = document.createRange();
      range.setStart(n, offset);
      range.setEnd(n, offset + Math.max(1, needle.length));
      const boxes = Array.from(range.getClientRects());
      if (boxes.length && boxes.every((box) => visible(parent, box))) return true;
    }
    return false;
  }
  const matches = () => !expected || hasText(expected);
  const confirmed = (): Outcome => (matches() ? 'ok' : 'missing');
  if (action === 'window' || action === 'assert') {
    if (!text || !hasText('')) return 'blank';
    return confirmed();
  }
  const act = req.phase === 'act';
  const expired = () =>
    Date.now() >= req.expires || location.href !== req.href || document.visibilityState !== 'visible';
  if (action === 'scroll') {
    if (!document.scrollingElement || document.scrollingElement.scrollHeight <= innerHeight) return 'unknown';
    if (!act) return scrollY > 0 ? confirmed() : 'unchanged';
    const before = scrollY;
    if (expired()) return 'blocked';
    window.scrollBy({ top: Math.max(1, Math.floor(innerHeight * 0.65)), behavior: 'instant' });
    return scrollY > before ? 'sent' : 'unknown';
  }
  if (action === 'search') {
    if (searches.length !== 1 || !expected) return 'unknown';
    const input = searches[0];
    if (
      !visible(input) ||
      input.readOnly ||
      input.disabled ||
      input.closest('[inert],[aria-disabled=true],a,button,label[for]') ||
      (input.maxLength >= 0 && input.maxLength < req.word.length)
    )
      return 'blocked';
    if (input.value === req.word) return act ? 'ambiguous' : confirmed();
    if (!act) return 'unchanged';
    // A matching result already in view is not evidence of a working search.
    if (matches()) return 'ambiguous';
    if (expired()) return 'blocked';
    input.value = req.word;
    input.dispatchEvent(
      new InputEvent('input', { bubbles: true, composed: true, data: req.word, inputType: 'insertText' }),
    );
    return 'sent';
  }
  if (action !== 'tab' && action !== 'expand') return 'unknown';
  const selector =
    action === 'tab' ? '[role=tab]' : 'button[aria-expanded],[role=button][aria-expanded],details > summary';
  const items = Array.from(document.querySelectorAll<HTMLElement>(selector)).filter(
    (el) => visible(el) && clean(el.innerText) === target,
  );
  if (items.length !== 1) return 'unknown';
  const el = items[0];
  if (
    el.closest('a,form,[inert],[aria-disabled=true],[aria-hidden=true],:disabled,[contenteditable]') ||
    el.querySelector('a,button,input,select,textarea,[role=button],[role=link],[role=tab]') ||
    el.parentElement?.closest('button,[role=button],[role=link],[role=tab],label') ||
    el.matches('[form],[formaction],[popovertarget],[command],[type=submit],[type=reset],[download],[href]') ||
    (el.hasAttribute('aria-label') && clean(el.getAttribute('aria-label')!) !== target)
  )
    return 'blocked';
  const state =
    el.tagName === 'SUMMARY'
      ? String(el.parentElement?.hasAttribute('open'))
      : el.getAttribute(action === 'tab' ? 'aria-selected' : 'aria-expanded');
  if (state === 'true') return confirmed();
  if (state !== 'false') return 'unknown';
  if (!act) return 'unchanged';
  if (expired()) return 'blocked';
  el.click();
  return 'sent';
}
