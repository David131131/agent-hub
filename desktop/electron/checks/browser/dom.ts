import type { Control, Observation } from '../contract.js';

export type Request =
  | { op: 'observe'; start: number }
  | { op: 'sensitive' | 'clear' | 'end' | 'settle' | 'viewport' | 'keyboard' }
  | { op: 'target'; id: number; scroll: boolean; fill?: boolean }
  | { op: 'cursor'; x: number; y: number };

export type Point = { x: number; y: number };

type Snapshot = {
  controls: Map<number, { node: HTMLElement; key: string }>;
  cursor?: HTMLElement;
};

// Serialized as a closed function into a separate Chromium JavaScript world.
// The page cannot supply script text, CSS selectors, element IDs or commands.
function inspectPage(request: Request) {
  const key = Symbol.for('hub.local.checks');
  const host = globalThis as unknown as Record<symbol, Snapshot>;
  const state = (host[key] ??= { controls: new Map() });
  if (request.op === 'clear' || request.op === 'end') {
    state.cursor?.remove();
    state.cursor = undefined;
    if (request.op === 'end') delete host[key];
    return;
  }
  if (request.op === 'viewport') return { width: innerWidth, height: innerHeight };
  if (request.op === 'settle') {
    return new Promise<void>((done) => {
      const deadline = setTimeout(done, 350);
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          clearTimeout(deadline);
          done();
        }),
      );
    });
  }
  if (request.op === 'cursor') {
    if (!state.cursor?.isConnected) {
      const marker = (state.cursor = document.createElement('div'));
      marker.setAttribute('aria-hidden', 'true');
      marker.style.cssText =
        'all:initial!important;position:fixed!important;left:0!important;top:0!important;pointer-events:none!important;z-index:2147483647!important;width:0!important;height:0!important';
      const shadow = marker.attachShadow({ mode: 'closed' });
      const arrow = document.createElement('span');
      arrow.textContent = '↖';
      arrow.style.cssText =
        'position:absolute;top:-7px;left:-4px;color:#1764e8;font:900 30px/1 system-ui;text-shadow:0 0 3px white,1px 1px 1px white;pointer-events:none';
      const label = document.createElement('span');
      label.textContent = 'Agent';
      label.style.cssText =
        'position:absolute;top:16px;left:18px;padding:3px 8px;border-radius:12px;background:#1764e8;color:white;font:600 12px/1.4 system-ui;pointer-events:none';
      shadow.append(arrow, label);
      document.documentElement.append(marker);
    }
    state.cursor.style.setProperty('transform', 'translate(' + request.x + 'px,' + request.y + 'px)', 'important');
    return;
  }

  const clean = (s?: string | null) => s?.replace(/\s+/g, ' ').trim().slice(0, 160) ?? '';
  const privateText =
    /(?:\b(?:bearer|basic)\s+[a-z\d._-]{8,}|(?:secret|token|api[-_ ]?key|authorization|password|passwd|cookie|密码|密钥|验证码)\s*[:=：]\s*\S|\beyJ[\w-]+\.[\w-]+\.[\w-]+|https?:\/\/[^/\s@]+:[^/\s@]+@|-----BEGIN .*PRIVATE KEY|(?:sk-|ghp_|github_pat_|AKIA)[\w.-]{10,}|\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b|\b1[3-9]\d{9}\b|\b(?:\d[ -]?){13,19}\b)/i;
  const privateField =
    /pass(?:word|wd|code)|secret|token|api[-_ ]?key|authenticat|otp|one-time|two.factor|credit|card.?number|cc-|cvv|cvc|phone|e-?mail|username|bank|身份证|口令|密码|密钥|账号|验证码|邮箱|手机|银行|银行卡|支付|信用卡/i;
  const sensitiveAction =
    /登录|注册|登出|退出登录|付款|支付|转账|删除账户|注销|上传|发布|下单|购买|\b(?:sign in|log ?in|sign up|checkout|pay|purchase|upload|publish)\b/i;
  const fields =
    'input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role=textbox],[role=searchbox]';
  const candidates =
    fields +
    ',button,a[href],summary,[role=button],[role=link],[role=tab],[role=checkbox],[role=radio],[role=switch],[role=menuitem],[role=option],[role=slider],[draggable=true],[tabindex]:not([tabindex="-1"])';
  function shown(el: Element) {
    if (!el.getClientRects().length) return false;
    const css = getComputedStyle(el);
    return (
      css.visibility === 'visible' &&
      css.opacity !== '0' &&
      el.getBoundingClientRect().width > 0 &&
      el.getBoundingClientRect().height > 0
    );
  }
  function describe(el: HTMLElement) {
    const input =
      el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement
        ? el
        : undefined;
    const submit = el instanceof HTMLButtonElement || el instanceof HTMLInputElement;
    const type =
      submit && el.type === 'submit' && !el.form
        ? 'button'
        : (input?.type ?? (el instanceof HTMLButtonElement ? el.type : undefined));
    const refs = el
      .getAttribute('aria-labelledby')
      ?.split(/\s+/)
      .slice(0, 4)
      .map((id) => clean(document.getElementById(id)?.textContent))
      .join(' ');
    const name = clean(
      refs ||
        el.getAttribute('aria-label') ||
        input?.labels?.[0]?.innerText ||
        (input
          ? el.getAttribute('placeholder') || (['button', 'submit', 'reset'].includes(type ?? '') ? input.value : '')
          : el.innerText) ||
        el.title ||
        input?.name ||
        el.querySelector('img')?.alt,
    );
    const role =
      clean(el.getAttribute('role')) ||
      (el instanceof HTMLAnchorElement
        ? 'link'
        : el instanceof HTMLSelectElement
          ? 'combobox'
          : type === 'search'
            ? 'searchbox'
            : type === 'checkbox' || type === 'radio'
              ? type
              : type === 'range'
                ? 'slider'
                : type === 'number'
                  ? 'spinbutton'
                  : (input && !['button', 'submit', 'reset', 'image'].includes(type ?? '')) || el.isContentEditable
                    ? 'textbox'
                    : 'button');
    const field = el.matches(fields);
    const value = input?.value;
    const sensitive =
      privateText.test(name) ||
      !!(
        field &&
        (['password', 'file', 'email', 'tel'].includes(type ?? '') ||
          privateField.test(
            [el.id, input?.name, el.getAttribute('autocomplete'), el.getAttribute('placeholder'), name].join(' '),
          ) ||
          (value && privateText.test(value)))
      );
    const disabled = el.matches(':disabled,[aria-disabled=true]') || !!el.closest('[inert],[aria-disabled=true]');
    const link = el.closest('a[href]');
    let href: string | undefined,
      external = false;
    if (link) {
      try {
        const dest = new URL(link.getAttribute('href')!, document.baseURI);
        external =
          dest.protocol !== location.protocol ||
          dest.host !== location.host ||
          !!dest.username ||
          !!dest.password ||
          link.hasAttribute('download') ||
          !['', '_self'].includes(link.getAttribute('target') ?? '');
        if (!external) href = dest.pathname.slice(0, 256) + (dest.hash ? '#' : '');
      } catch {
        external = true;
      }
    }
    const flag = (key: string) =>
      el.hasAttribute('aria-' + key) ? el.getAttribute('aria-' + key) === 'true' : undefined;
    const control: Omit<Control, 'id'> = {
      role,
      type,
      name: sensitive ? '敏感字段' : name,
      sensitive: sensitive || external || sensitiveAction.test(name),
      disabled,
      focused: document.activeElement === el,
      href,
      expanded: flag('expanded'),
      selected: flag('selected'),
      checked: el instanceof HTMLInputElement && ['radio', 'checkbox'].includes(el.type) ? el.checked : flag('checked'),
    };
    if (!control.sensitive && input && ['searchbox', 'textbox', 'spinbutton', 'combobox'].includes(role))
      control.value = value?.slice(0, 160);
    return { control, sensitive };
  }
  function identity(c: Omit<Control, 'id'>) {
    return JSON.stringify([c.role, c.type, c.name, c.href, c.value, c.checked, c.expanded, c.selected]);
  }
  function center(el: HTMLElement) {
    const r = el.getBoundingClientRect();
    const x = (Math.max(0, r.left) + Math.min(innerWidth, r.right)) / 2;
    const y = (Math.max(0, r.top) + Math.min(innerHeight, r.bottom)) / 2;
    if (x < 0 || x >= innerWidth || y < 0 || y >= innerHeight || !el.contains(document.elementFromPoint(x, y))) return;
    return { x, y };
  }
  if (request.op === 'keyboard') {
    const active = document.activeElement;
    return (
      !active || active === document.body || !(active instanceof HTMLElement) || !describe(active).control.sensitive
    );
  }
  if (request.op === 'target') {
    const item = state.controls.get(request.id);
    if (!item?.node.isConnected || !shown(item.node)) return null;
    const el = item.node;
    const { control: c } = describe(el);
    if (
      identity(c) !== item.key ||
      c.disabled ||
      c.sensitive ||
      c.type === 'submit' ||
      c.type === 'image' ||
      c.type === 'reset'
    )
      return null;
    if (request.scroll) el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    const point = center(el);
    if (!point) return null;
    if (request.fill) {
      if (
        !(
          el instanceof HTMLTextAreaElement ||
          (el instanceof HTMLInputElement && ['text', 'search', 'url', 'number'].includes(el.type))
        ) ||
        el.readOnly
      )
        return null;
      el.focus({ preventScroll: true });
      const focused = describe(el).control;
      if (document.activeElement !== el || focused.sensitive || identity(focused) !== item.key) return null;
      el.select();
      if (document.activeElement !== el || identity(describe(el).control) !== item.key) return null;
    }
    return point;
  }

  const rawText = document.body?.innerText ?? '';
  const inputs = document.querySelectorAll<HTMLElement>(fields);
  let sensitive =
    inputs.length > 500 || rawText.length > 200000 || privateText.test(rawText) || privateText.test(document.title);
  for (let i = 0; i < inputs.length && !sensitive; i++) {
    const el = inputs[i];
    if (shown(el) && describe(el).sensitive) sensitive = true;
  }
  if (request.op === 'sensitive') return sensitive;
  if (request.op !== 'observe') return;
  const controls: Control[] = [];
  const layoutHints: NonNullable<Observation['layoutHints']> = {};
  function locate(kind: 'covered' | 'clipped', node: HTMLElement, rect: DOMRect) {
    if (sensitive || layoutHints[kind]) return;
    const x = Math.floor(rect.left + rect.width / 2);
    const y = Math.floor(rect.top + rect.height / 2);
    if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return;
    const element = node.closest('button,[role=button],[role=tab],summary') ? 'button'
      : node.closest('input,textarea,select,[role=textbox]') ? 'field'
      : node.closest('a[href]') ? 'link' : kind === 'clipped' ? 'text' : 'control';
    layoutHints[kind] = { element, x, y };
  }
  state.controls.clear();
  let covered = 0,
    clipped = 0,
    brokenImages = 0,
    media = 0,
    lowContrast = 0;
  const nodes = document.querySelectorAll<HTMLElement>(candidates);
  for (let i = 0; i < Math.min(nodes.length, 600) && controls.length < 200; i++) {
    const node = nodes[i];
    if (!shown(node) || node.closest('[aria-hidden=true]')) continue;
    const { control } = describe(node);
    const id = request.start + controls.length;
    state.controls.set(id, { node, key: identity(control) });
    controls.push({ ...control, id });
    const r = node.getBoundingClientRect();
    if (r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight && !center(node)) {
      covered++;
      if (!control.sensitive) locate('covered', node, r);
    }
  }
  function luminance(color: string) {
    const rgb = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(color);
    if (!rgb) return;
    return rgb.slice(1).reduce((n, x, i) => {
      const v = Number(x) / 255;
      return n + [0.2126, 0.7152, 0.0722][i] * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    }, 0);
  }
  function contrast(el: Element, css: CSSStyleDeclaration) {
    const fg = luminance(css.color);
    if (fg === undefined) return false;
    for (let node: Element | null = el; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.backgroundImage !== 'none') return false;
      const bg = luminance(style.backgroundColor);
      if (bg !== undefined)
        return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05) < (parseFloat(css.fontSize) >= 24 ? 3 : 4.5);
      if (style.backgroundColor !== 'rgba(0, 0, 0, 0)') return false;
    }
    return false;
  }
  const all = document.body?.getElementsByTagName('*') ?? [];
  for (let i = 0; i < Math.min(all.length, 3000); i++) {
    const el = all[i];
    if (!shown(el)) continue;
    if (el instanceof HTMLImageElement) {
      if (el.complete && !el.naturalWidth && (el.currentSrc || el.src)) brokenImages++;
      else if (el.naturalWidth) media++;
    } else if (el.matches('canvas,video,svg')) media++;
    if (
      !(el instanceof HTMLElement) ||
      !Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent?.trim())
    )
      continue;
    const css = getComputedStyle(el);
    if (
      (/hidden|clip/.test(css.overflowX) && el.scrollWidth > el.clientWidth + 2) ||
      (/hidden|clip/.test(css.overflowY) && el.scrollHeight > el.clientHeight + 2)
    ) {
      clipped++;
      if (!sensitive && !layoutHints.clipped) locate('clipped', el, el.getBoundingClientRect());
    }
    if (!el.matches(':disabled') && contrast(el, css)) lowContrast++;
  }
  const page = document.scrollingElement ?? document.documentElement;
  return {
    controls,
    text: sensitive ? '' : rawText.slice(0, 12000),
    title: sensitive ? '' : document.title.slice(0, 160),
    sensitive,
    width: innerWidth,
    height: innerHeight,
    scrollWidth: page.scrollWidth,
    scrollHeight: page.scrollHeight,
    scrollTop: window.scrollY,
    brokenImages,
    clipped,
    covered,
    layoutHints,
    lowContrast,
    media,
  } satisfies Observation;
}

// Only internal, structurally bounded requests reach this isolated-world entry.
export function script(request: Request) {
  return '(' + inspectPage.toString() + ')(' + JSON.stringify(request) + ')';
}
