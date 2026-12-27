// Closed function in an isolated Chromium world. Only this fixed set of
// measurements crosses back. No selectors, JS, paths or keys come from IPC.
export interface Button { name: string; pressed?: boolean }
export interface List {
  kind: '曲目' | '频道';
  names: string[];
  visible: string[];
  selected: number;
  synced: boolean;
  frequency?: number;
}
export interface Scene {
  buttons: Button[];
  list?: List;
  search?: { name: string; value: string };
  volume?: number;
  theme?: 'light' | 'dark';
  focus?: string;
  focusVisible: boolean;
}

export function inspect(adjust?: 'zero' | 'restore'): Scene | undefined {
  const trim = (s?: string | null) => s?.replace(/\s+/g, ' ').trim() ?? '';
  const risky = /登录|注册|退出登录|付款|支付|付费|转账|删除|注销|上传|下载|发布|下单|购买|会员|解锁|收费|充值|订阅|分享|授权|试用|银行卡|账户|账号|密码|验证码|隐私|清空记录|提交|重置|[￥$€£]|\b(?:sign[ -]?(?:in|out|up)|log[ -]?(?:in|out)|checkout|pay|paid|payment|purchase|buy|upload|download|publish|premium|vip|unlock|subscribe|trial|share|account|password|delete|submit|reset)\b/i;
  const text = document.body?.innerText ?? '';
  if (!text || text.length > 40000 || risky.test(text) || risky.test(document.title) ||
      document.querySelector('form,[form],[formaction],[contenteditable],textarea,select,dialog[open],[role=dialog]:not([hidden]),a[href],[download],[popover],[popovertarget],iframe,object,embed,input:not([type=range],[type=search])')) return;
  const labels = document.querySelectorAll('[aria-label],[title]');
  if (labels.length > 300 || Array.from(labels).some(el =>
    [el.getAttribute('aria-label'), el.getAttribute('title')].some(v => v && (v.length > 200 || risky.test(v))))) return;
  const rendered = (e: HTMLElement) => {
    if (!e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) || e.closest('[aria-hidden=true],[inert]')) return false;
    const r = e.getBoundingClientRect();
    return r.width >= 4 && r.height >= 6;
  };
  const visible = (e: HTMLElement) => {
    const r = e.getBoundingClientRect();
    return rendered(e) && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth &&
      e.contains(document.elementFromPoint((Math.max(0, r.x) + Math.min(innerWidth, r.right)) / 2,
        (Math.max(0, r.y) + Math.min(innerHeight, r.bottom)) / 2));
  };
  const inputs = Array.from(document.querySelectorAll('input'));
  if (inputs.length > 10 || inputs.some(i => i.form || i.type === 'search' &&
    (!/^搜索(?:曲目|歌曲|音乐|歌单)?$|^search(?: tracks| music| songs)?$/i.test(trim(i.ariaLabel || i.placeholder)) ||
      i.disabled || i.readOnly || !rendered(i)))) return;
  const key = Symbol.for('hub.offline.volume');
  const bag = globalThis as unknown as Record<symbol, { el: HTMLInputElement; value: number }>;
  const sliders = inputs.filter(i => i.type === 'range' && /^(音量|volume)$/i.test(trim(i.ariaLabel)));
  const slider = sliders.length === 1 ? sliders[0] : undefined;
  let volume: number | undefined;
  if (slider && !slider.disabled && !slider.readOnly && !slider.closest('[inert],[aria-disabled=true],[aria-hidden=true]') &&
      Number(slider.min) === 0 && Number(slider.max || '100') === 100 && Number.isInteger(slider.valueAsNumber)) {
    const r = slider.getBoundingClientRect(), parent = slider.parentElement;
    // A custom dial may place the native range over the visible wheel.
    // Require the range itself to be the actual pointer target.
    if (parent && rendered(parent) && r.width >= 20 && r.height >= 10 &&
        document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === slider &&
        (rendered(slider) || (r.width >= 36 && r.height >= 36 && r.width === r.height &&
          (getComputedStyle(parent).backgroundImage !== 'none' || Array.from(parent.children).some(el =>
            el !== slider && el instanceof HTMLElement && el.getBoundingClientRect().width >= 24 && getComputedStyle(el).backgroundImage !== 'none'))))) {
      volume = slider.valueAsNumber;
    }
  }
  // This is an input-handler check only. Never change system controls, audio
  // devices, browser muting, other sliders, or take an arbitrary input value.
  if (adjust) {
    if (!slider || volume === undefined) return;
    if (adjust === 'zero' && volume > 0 && !bag[key]) {
      bag[key] = { el: slider, value: volume };
      slider.valueAsNumber = 0;
    } else if (adjust === 'restore' && volume === 0 && bag[key]?.el === slider) {
      slider.valueAsNumber = bag[key].value;
      delete bag[key];
    } else return;
    slider.dispatchEvent(new Event('input', { bubbles: true }));
    return;
  }
  const fields = inputs.filter(i => i.type === 'search');
  const field = fields.length === 1 ? fields[0] : undefined;
  const search = field && { name: trim(field.ariaLabel || field.placeholder), value: field.value.slice(0, 100) };
  const nodes = Array.from(document.querySelectorAll('button'));
  if (nodes.length > 120 || document.querySelector('[role=button]:not(button)')) return;
  const label = (b: HTMLButtonElement) => trim(b.ariaLabel || b.innerText);
  const valid = (b: HTMLButtonElement) => !b.form && !b.disabled && !b.closest('[aria-disabled=true]') &&
    (!b.hasAttribute('type') || b.type === 'button') && !b.hasAttribute('aria-labelledby') &&
    !b.hasAttribute('aria-haspopup') && (!b.role || b.role === 'button') && rendered(b) && !risky.test(label(b));
  const buttons = nodes.filter(valid).map(b => ({
    name: label(b).slice(0, 90),
    pressed: b.ariaPressed === 'true' ? true : b.ariaPressed === 'false' ? false : undefined,
  }));
  const focus = document.activeElement;
  const focused = focus instanceof HTMLButtonElement && valid(focus) && visible(focus);
  const focusVisible = !!(focused && focus.matches(':focus-visible') &&
    (getComputedStyle(focus).outlineStyle !== 'none' || getComputedStyle(focus).boxShadow !== 'none'));
  const rgb = (css: string) => {
    const m = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(css);
    return m ? (+m[1] * 0.2126 + +m[2] * 0.7152 + +m[3] * 0.0722) : NaN;
  };
  const style = getComputedStyle(document.body);
  const bg = rgb(style.backgroundColor), fg = rgb(style.color);
  const theme = bg < 110 && fg > bg + 65 ? 'dark' : bg > 165 && fg < bg - 65 ? 'light' : undefined;

  const title = (b: HTMLButtonElement) => {
    const named = /^(?:播放|暂停|继续播放)《([^》]+)》$/.exec(trim(b.ariaLabel))?.[1];
    return trim(named || b.querySelector('strong,[role=heading]')?.textContent || b.textContent);
  };
  const acceptable = (name: string) => /^[\p{L}\p{N} .#-]{1,40}$/u.test(name) && !risky.test(name);
  const headings = Array.from(document.querySelectorAll<HTMLElement>('h1,h2,h3,[role=heading],output,[role=status]'))
    .filter(el => !el.closest('button,li,[role=listitem]') && visible(el) &&
      parseFloat(getComputedStyle(el).fontSize) >= 8 && getComputedStyle(el).color !== 'rgba(0, 0, 0, 0)');
  const displays = headings.map(el => trim(el.innerText));
  const groups = Array.from(document.querySelectorAll<HTMLElement>('[role=group],[role=radiogroup],fieldset'))
    .filter(el => /^(?:选择)?(?:电台|频道)|^(?:radio )?stations?$|^channels?$/i.test(trim(el.ariaLabel)));
  const radio = groups.length === 1;
  const tracks = radio ? nodes.filter(b => groups[0].contains(b) && b.hasAttribute('aria-pressed'))
    : nodes.filter(b => b.hasAttribute('aria-current') && b.closest('li,[role=listitem]'));
  let list: List | undefined;
  if (tracks.length >= 2 && tracks.length <= 36) {
    const names = tracks.map(title);
    const chosen = tracks.map(b => radio ? b.ariaPressed === 'true' : b.ariaCurrent === 'true');
    const selected = chosen.indexOf(true);
    if (selected >= 0 && chosen.lastIndexOf(true) === selected && names.every(acceptable) && new Set(names).size === names.length &&
        tracks.every(b => !rendered(b) || valid(b)) && tracks.every(b => radio ||
          b.closest('li,[role=listitem]')?.parentElement === tracks[0].closest('li,[role=listitem]')?.parentElement)) {
      const shown = names.filter((_, i) => rendered(tracks[i]) && trim(tracks[i].innerText).includes(names[i]));
      const active = names[selected];
      let synced = shown.includes(active) && displays.includes(active) &&
        names.every(n => n === active || !displays.includes(n));
      let frequency: number | undefined;
      if (radio) {
        const output = headings.filter(el => /FM\s*[0-9]+(?:\.[0-9]+)?\s*MHz/i.test(el.innerText.replace(/\s+/g, ' ')));
        const panel = output.length === 1 ? output[0] : undefined;
        const fm = panel && /FM\s*(\d+(?:\.\d+)?)\s*MHz/i.exec(panel.innerText)?.[1];
        const linked = fm && inputs.some(i => i.type === 'range' && i.valueAsNumber === selected &&
          i.ariaValueText?.includes(active) && i.ariaValueText.includes(fm));
        if (panel && fm && Number(fm) >= 65 && Number(fm) <= 110 &&
            (tracks[selected].dataset.frequency === fm || linked)) {
          const digits = Array.from(panel.querySelectorAll<HTMLElement>('span')).find(e => trim(e.innerText) === fm);
          if (digits && visible(digits)) {
            synced = true;
            frequency = Number(fm);
          }
        }
      }
      list = { kind: radio ? '频道' : '曲目', names, visible: shown, selected, synced, frequency };
    }
  }
  return { list, buttons, theme, search, volume, focus: focused ? label(focus) : undefined, focusVisible };
}
