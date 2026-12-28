// Closed function in an isolated Chromium world. Only this fixed set of
// measurements crosses back. No selectors, JS, paths or keys come from IPC.
export interface Button { name: string; pressed?: boolean; currentFavorite?: boolean; pairedFavorite?: boolean }
export interface List {
  kind: '曲目' | '频道';
  names: string[];
  visible: string[];
  selected: number;
  synced: boolean;
  frequency?: number;
  drawing?: number;
}
export interface Scene {
  buttons: Button[];
  tabs?: { names: string[]; selected: number; content: number };
  list?: List;
  search?: { name: string; value: string; items?: string[]; clearByInput?: boolean; identity?: number };
  volume?: number;
  theme?: 'light' | 'dark';
  focus?: string;
  focusVisible: boolean;
}

export function inspect(closedHelp: boolean, adjust?: 'zero' | 'restore'): Scene | undefined {
  const trim = (s?: string | null) => s?.replace(/\s+/g, ' ').trim() ?? '';
  const risky = /登录|注册|退出登录|付款|支付|付费|转账|删除|注销|上传|下载|发布|下单|购买|会员|解锁|收费|充值|订阅|分享|授权|试用|银行卡|账户|账号|密码|验证码|隐私|清空记录|提交|重置|[￥$€£]|\b(?:sign[ -]?(?:in|out|up)|log[ -]?(?:in|out)|checkout|pay|paid|payment|purchase|buy|upload|download|publish|premium|vip|unlock|subscribe|trial|share|account|password|delete|submit|reset)\b/i;
  const text = document.body?.innerText ?? '';
  if (!text || text.length > 40000 || risky.test(text) || risky.test(document.title) ||
      (!closedHelp && document.querySelector('form')) ||
      document.querySelector('[form],[formaction],[contenteditable],textarea,select,dialog[open],[role=dialog]:not([hidden]),a[href],[download],[popover],[popovertarget],iframe,object,embed,input:not([type=range],[type=search])')) return;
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
    const x = r.x + r.width / 2, y = r.y + r.height / 2;
    const visibleDial = (container: HTMLElement) => {
      if (r.width < 36 || r.height < 36 || r.width > r.height * 1.25 || r.height > r.width * 1.25) return false;
      // Some rotary controls reserve a little extra space for tick marks.
      // Accept a transparent range only over a visible, centered decoration.
      // A wheel may have a nested cap, or pointer-events:none on the artwork.
      // Its position in the pointer hit stack is not a visibility test.
      if (container.childElementCount > 32) return false;
      return [container, ...Array.from(container.children)].some(under => {
        if (!(under instanceof HTMLElement) || under === slider ||
            !under.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
        const rect = under.getBoundingClientRect();
        const style = getComputedStyle(under);
        if (style.backgroundImage === 'none' || rect.width < 24 || rect.height < 24 ||
            rect.left > x || rect.right < x || rect.top > y || rect.bottom < y ||
            Math.abs(rect.left + rect.width / 2 - x) > r.width / 4 ||
            Math.abs(rect.top + rect.height / 2 - y) > r.height / 4) return false;
        return r.width === r.height || (under !== container && under.ariaHidden === 'true' &&
          Math.abs(rect.width - rect.height) < 2 && style.borderRadius === '50%');
      });
    };
    if (parent && rendered(parent) && r.width >= 20 && r.height >= 10 &&
        document.elementFromPoint(x, y) === slider && (rendered(slider) || visibleDial(parent))) {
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
  const nodes = Array.from(document.querySelectorAll('button'));
  if (nodes.length > 120 || document.querySelector('[role=button]:not(button)')) return;
  const label = (b: HTMLButtonElement) => trim(b.ariaLabel || b.innerText);
  const valid = (b: HTMLButtonElement) => !b.form && !b.disabled && !b.closest('[aria-disabled=true]') &&
    (!b.hasAttribute('type') || b.type === 'button') && !b.hasAttribute('aria-labelledby') &&
    !b.hasAttribute('aria-haspopup') && (!b.role || b.role === 'button') && rendered(b) && !risky.test(label(b));
  const candidates = nodes.filter(valid);
  const buttons: Button[] = candidates.map(b => ({
    name: label(b).slice(0, 90),
    pressed: b.ariaPressed === 'true' ? true : b.ariaPressed === 'false' ? false : undefined,
  }));
  const focus = document.activeElement;
  const focused = focus instanceof HTMLButtonElement && valid(focus) && visible(focus);
  const ring = focused ? getComputedStyle(focus) : undefined;
  const focusVisible = !!(ring && focus?.matches(':focus-visible') && ring.outlineStyle !== 'none' &&
    parseFloat(ring.outlineWidth) >= 1 && ring.outlineColor !== 'rgba(0, 0, 0, 0)');
  const rgb = (css: string) => {
    const m = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(css);
    return m ? (+m[1] * 0.2126 + +m[2] * 0.7152 + +m[3] * 0.0722) : NaN;
  };
  const style = getComputedStyle(document.body);
  const bg = rgb(style.backgroundColor), fg = rgb(style.color);
  const theme = bg < 110 && fg > bg + 65 ? 'dark' : bg > 165 && fg < bg - 65 ? 'light' : undefined;

  const title = (b: HTMLButtonElement) => {
    const named = /^(?:播放|暂停|继续播放)《([^》]+)》$/.exec(trim(b.ariaLabel))?.[1];
    if (named) return named;
    // Bilingual rows may include track numbers, a translated subtitle and
    // duration. Only accept an unambiguous primary text beside that subtitle.
    const translations = b.querySelectorAll('[lang]');
    const sub = translations[0];
    const parent = sub?.parentElement;
    if (b.hasAttribute('aria-current') && translations.length === 1 && parent && parent !== b &&
        !sub.matches('[hidden],[aria-hidden=true],[inert]')) {
      const pieces = Array.from(parent.childNodes).filter(n => n !== sub && trim(n.textContent));
      const part = pieces[0];
      if (pieces.length === 1 && (part.nodeType === Node.TEXT_NODE ||
          part instanceof HTMLElement && part.matches('b,strong,[role=heading]'))) {
        const primary = trim(part.textContent);
        const expected = /^(?:播放|暂停|继续播放)《([^》]+)》 (.+)$/.exec(trim(b.ariaLabel));
        if (!b.ariaLabel || expected && expected[1] === primary && expected[2] === trim(sub.textContent)) return primary;
      }
    }
    return trim(b.querySelector('strong,[role=heading]')?.textContent || b.textContent);
  };
  const acceptable = (name: string) => /^[\p{L}\p{N} .#-]{1,40}$/u.test(name) && !risky.test(name);
  const clear = nodes.filter(b => /^(?:清空搜索|清除搜索|clear search)$/i.test(trim(b.ariaLabel || b.textContent)));
  let search: Scene['search'];
  if (field && field.value.length <= 100 && (clear.length === 0 ||
      clear.length === 1 && !clear[0].form && !clear[0].disabled)) {
    // Keep element references in the isolated world. A replacement textbox
    // must not receive the second half of a search / restore interaction.
    const slot = Symbol.for('hub.offline.search');
    const refs = globalThis as unknown as Record<symbol, {field:HTMLInputElement; identity:number}>;
    if (refs[slot]?.field !== field) refs[slot] = { field, identity: (refs[slot]?.identity ?? 0) + 1 };
    search = { name: trim(field.ariaLabel || field.placeholder), value: field.value,
      clearByInput: !clear.length, identity: refs[slot].identity };
  }
  // A generic list is eligible only if explicitly bound to this search
  // field, with simple, noninteractive, visible entries and a clear control.
  const binding = field?.getAttribute('aria-controls');
  const area = binding && document.getElementById(binding);
  if (search && !search.clearByInput && area && area.matches('ol,ul,[role=list]') && area.children.length <= 36 &&
      Array.from(document.querySelectorAll('[id]')).filter(e => e.id === binding).length === 1) {
    const rows = Array.from(area.children);
    if (rows.every(e => e instanceof HTMLElement && e.matches('li,[role=listitem]') && !e.children.length)) {
      const shown = (rows as HTMLElement[]).filter(rendered);
      const names = shown.map(el => trim(el.innerText));
      if (shown.every(visible) && names.every(acceptable) && new Set(names).size === names.length) search.items = names;
    }
  }
  const headings = Array.from(document.querySelectorAll<HTMLElement>('h1,h2,h3,[role=heading],output,[role=status]'))
    .filter(el => !el.closest('button,li,[role=listitem]') && visible(el) &&
      parseFloat(getComputedStyle(el).fontSize) >= 8 && getComputedStyle(el).color !== 'rgba(0, 0, 0, 0)');
  // A heading with transparent descendants or a clipped caption cannot
  // confirm a visible title, even if innerText happens to match.
  const displays = headings.filter(el => {
    const content = document.createRange();
    content.selectNodeContents(el);
    const box = content.getBoundingClientRect();
    return box.width > 4 && box.height > 6 && box.left >= 0 && box.right <= innerWidth &&
      box.top >= 0 && box.bottom <= innerHeight &&
      Array.from(el.querySelectorAll<HTMLElement>('span,strong,b,em')).every(child =>
        !trim(child.textContent) || visible(child) && getComputedStyle(child).color !== 'rgba(0, 0, 0, 0)');
  }).map(el => trim(el.innerText));
  const groups = Array.from(document.querySelectorAll<HTMLElement>('[role=group],[role=radiogroup],fieldset'))
    .filter(el => /^(?:选择)?(?:电台|频道)(?:预设)?$|^(?:radio )?stations?(?: presets?)?$|^channels?$/i.test(trim(el.ariaLabel)));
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
      let frequency: number | undefined, drawing: number | undefined;
      if (radio) {
        const output = headings.filter(el => /FM\s*[0-9]+(?:\.[0-9]+)?\s*MHz/i.test(el.innerText.replace(/\s+/g, ' ')));
        const panel = output.length === 1 ? output[0] : undefined;
        const fm = panel && /FM\s*(\d+(?:\.\d+)?)\s*MHz/i.exec(panel.innerText)?.[1];
        const linked = fm && inputs.some(i => i.type === 'range' && i.valueAsNumber === selected &&
          i.ariaValueText?.includes(active) && i.ariaValueText.includes(fm));
        if (panel && fm && fm.length <= 7 && Number(fm) >= 65 && Number(fm) <= 110 &&
            (tracks[selected].dataset.frequency === fm || linked)) {
          const digits = Array.from(panel.querySelectorAll<HTMLElement>('span')).find(e => trim(e.innerText) === fm);
          if (digits && visible(digits)) {
            synced = true;
            frequency = Number(fm);
          } else if (digits && panel.querySelectorAll('svg').length === 1) {
            // Some radio dials draw segmented numerals instead of displaying
            // the accessible text. Require both a frequency binding and a
            // visible readout whose path geometry changes, then changes back.
            // Only an opaque local ordinal crosses out of the isolated world.
            const svg = panel.querySelector('svg')!;
            const paths = Array.from(svg.querySelectorAll('path'));
            const rect = svg.getBoundingClientRect();
            const drawn = paths.length === fm.length && paths.every(p => {
              const r = p.getBoundingClientRect(), css = getComputedStyle(p);
              return p.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
                css.fill !== 'none' && css.fill !== 'rgba(0, 0, 0, 0)' && css.fillOpacity !== '0' &&
                r.width >= 2 && r.height >= 2 && r.right > rect.left && r.left < rect.right &&
                r.bottom > rect.top && r.top < rect.bottom && (p.getAttribute('d')?.length ?? 0) <= 2048;
            });
            if (drawn && rect.width > 20 && rect.height > 10 &&
              svg.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))) {
              const id = Symbol.for('hub.offline.readout');
              const world = globalThis as unknown as Record<symbol, string[]>;
              const frames = world[id] ??= [];
              // Compare actual curve geometry, not path strings (whitespace
              // and equivalent spellings should not signal a changed dial).
              const shape = JSON.stringify(paths.map(p => {
                const length = p.getTotalLength();
                return [length, ...[0, .25, .5, .75, 1].map(k => {
                  const pt = p.getPointAtLength(k * length);
                  return [Math.round(pt.x), Math.round(pt.y)];
                })];
              }));
              if (frames.length < 8 && !frames.includes(shape)) frames.push(shape);
              if (frames.includes(shape)) {
                drawing = frames.indexOf(shape);
                synced = true;
                frequency = Number(fm);
              }
            }
          }
        }
      }
      list = { kind: radio ? '频道' : '曲目', names, visible: shown, selected, synced, frequency, drawing };
    }
  }
  if (search?.clearByInput && (list?.kind !== '曲目' || !list.synced ||
      !/^(?:搜索(?:曲目|歌曲|音乐|歌单)|search (?:tracks|music|songs))$/i.test(search.name))) search = undefined;
  // A player may use a fixed "favorite current track" label with a dynamic
  // title and aria-pressed. Require agreement with exactly one heart on the
  // currently selected row and the independently visible playing title.
  if (list?.kind === '曲目' && list.synced && list.names.length === list.visible.length) {
    const current = list.names[list.selected];
    const row = tracks[list.selected].closest('li,[role=listitem]');
    const main = candidates.filter(b => label(b) === '收藏当前曲目' && !b.closest('li,[role=listitem]'));
    const mirrored = candidates.filter(b => label(b) === '收藏' + current && row?.contains(b));
    if (main.length === 1 && mirrored.length === 1 && visible(main[0]) && visible(mirrored[0])) {
      const state = main[0].ariaPressed;
      const expected = (state === 'true' ? '取消收藏' : '收藏') + '《' + current + '》';
      if ((state === 'false' || state === 'true') && mirrored[0].ariaPressed === state &&
          trim(main[0].title) === expected && trim(mirrored[0].title) === expected)
        buttons[candidates.indexOf(main[0])].currentFavorite = true;
    } else if (!main.length && row) {
      // Unquoted names require two independent controls. The player and
      // the selected row must both name the exact song, state and action.
      const primary = candidates.filter(b => !b.closest('li,[role=listitem]') &&
        (label(b) === '收藏' + current || label(b) === '取消收藏' + current));
      const top = primary[0];
      const state = top?.ariaPressed;
      const name = (state === 'true' ? '取消收藏' : '收藏') + current;
      const pair = candidates.filter(b => label(b) === name);
      if (primary.length === 1 && (state === 'true' || state === 'false') &&
          pair.length === 2 && pair.includes(top) && pair.some(b => row.contains(b)) &&
          pair.every(b => visible(b) && b.ariaPressed === state && trim(b.ariaLabel) === name &&
            !b.matches('[command],[commandfor]') &&
            trim(b.title).replace(/ \([A-Z]\)$/, '') === name)) {
        for (const b of pair) buttons[candidates.indexOf(b)].pairedFavorite = true;
      }
    }
  }
  // Only a single, explicitly linked tab set with plain navigation names.
  // Panel text and DOM ids never leave this isolated world.
  function tabs(): Scene['tabs'] {
    const groups = document.querySelectorAll('[role=tablist]');
    if (groups.length !== 1) return;
    const nodes = Array.from(document.querySelectorAll('[role=tab]'));
    const panels = document.querySelectorAll<HTMLElement>('[role=tabpanel]');
    if (nodes.length < 2 || nodes.length > 8 || panels.length !== nodes.length) return;
    const names: string[] = [], ids: string[] = [];
    const navigation = /^(?:概览|总览|详情|简介|介绍|列表|预览|关于|说明|信息|概况|功能|示例|作品|专辑|曲目|歌曲|歌词|目录|推荐|文档|概述|overview|details|summary|list|preview|about|info|description|features|examples|gallery|albums?|tracks?|songs?|lyrics|contents|docs|documentation)$/i;
    let selected = -1, text = '';
    for (const [i, btn] of nodes.entries()) {
      if (!(btn instanceof HTMLButtonElement) || btn.closest('[role=tablist]') !== groups[0] || !visible(btn) ||
        btn.form || btn.disabled || btn.closest('[aria-disabled=true]') || (btn.hasAttribute('type') && btn.type !== 'button') ||
        btn.matches('[aria-labelledby],[aria-haspopup],[command],[commandfor]') ||
        !/^(?:true|false)$/.test(btn.ariaSelected ?? '')) return;
      const name = label(btn), id = btn.getAttribute('aria-controls');
      if (!navigation.test(name) || trim(btn.innerText) !== name || names.includes(name) ||
        !id || !/^[a-z0-9_-]{1,64}$/i.test(id) || ids.includes(id)) return;
      const panel = document.getElementById(id);
      if (!panel || panel.role !== 'tabpanel' || document.querySelectorAll('[id="' + id + '"]').length !== 1 ||
        groups[0].contains(panel) || panel.contains(groups[0])) return;
      if (btn.ariaSelected === 'true') {
        if (selected !== -1 || !visible(panel)) return;
        text = trim(panel.innerText);
        if (!text || text.length > 4096 || risky.test(text)) return;
        selected = i;
      } else if (panel.getClientRects().length) return;
      names.push(name);
      ids.push(id);
    }
    if (selected < 0) return;
    const key = Symbol.for('hub.offline.tabs');
    const world = globalThis as unknown as Record<symbol, { ids: string[]; texts: string[] }>;
    const cache = world[key] ??= {ids, texts:[]};
    if (ids.length !== cache.ids.length || ids.some((id,i) => cache.ids[i] !== id)) return;
    if (!cache.texts.includes(text) && cache.texts.length < 12) cache.texts.push(text);
    const content = cache.texts.indexOf(text);
    if (content >= 0) return {names,selected,content};
  }
  return { list, buttons, theme, search, tabs: tabs(), volume, focus: focused ? label(focus) : undefined, focusVisible };
}
