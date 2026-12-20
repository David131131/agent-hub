import { describe, expect, it, vi } from 'vitest';
import type { BrowserAction, BrowserProbe, Control, Observation } from '../desktop/electron/checks/contract.js';
import type { BrowserStep } from '../desktop/src/shared/checks.js';
import { runScenarios } from '../desktop/electron/checks/scenarios.js';

function button(name: string, attrs: Partial<Control> = {}): Control {
  return { name, role: 'button', type: 'button', id: 0, ...attrs };
}
const search = () => button('搜索', { role: 'searchbox', type: 'search', value: '' });
function fixture(...controls: Control[]) {
  const page: Observation = {
    controls, title: '本地页面', text: '', width: 980, height: 640, scrollHeight: 640, scrollWidth: 980,
    media: 0, clipped: 0, covered: 0, brokenImages: 0, lowContrast: 0, sensitive: false,
  };
  const actions: BrowserAction[] = [];
  const steps: BrowserStep[] = [];
  const owner = new AbortController();
  const browser = new AbortController();
  const checkpoint = vi.fn(async () => {});
  let sequence = 0;
  const probe: BrowserProbe = {
    signal: browser.signal,
    viewport: async () => {},
    capture: async () => new Uint8Array(),
    dispose: async () => {},
    issues: () => [],
    async observe() {
      // Every snapshot invalidates all the previous element handles.
      for (const control of page.controls) control.id = ++sequence;
      return structuredClone(page);
    },
    async perform(action) {
      actions.push(action);
      if (!('id' in action)) return;
      const el = page.controls.find(c => c.id === action.id);
      if (!el) throw Error('stale ID');
      if (action.type === 'fill') el.value = action.value;
      else if (el.role === 'tab') el.selected = true;
      else if (el.checked !== undefined) el.checked = !el.checked;
      else if (el.expanded !== undefined) el.expanded = !el.expanded;
      else if (el.name === 'Increment') page.text = 'Count: 6';
      else el.name = '计数 1';
    },
  };
  const run = (goal?: string) => runScenarios(probe, {
    goal, signal: owner.signal, checkpoint, emit: step => steps.push(step),
  });
  return { page, probe, actions, steps, checkpoint, run, browser, owner };
}
describe('local browser scenarios', () => {
  it('rescans IDs after every checkpoint, checks each transition and clears only its test input', async () => {
    const f = fixture(
      button('计数 0'), button('详情', { role: 'tab', selected: false }), button('展开', { expanded: false }),
      button('深色模式', { role: 'switch', checked: false }), search(),
    );
    await f.run();
    const done = f.steps.filter(s => s.state === 'passed');
    expect(done).toHaveLength(5);
    for (const step of done) {
      expect(step.kind).toBe('function');
      expect(f.steps.filter(s => s.title === step.title).map(s => s.state)).toEqual(['running', 'passed']);
    }
    expect(f.actions.filter(a => a.type === 'fill')).toHaveLength(2);
    expect(f.page.controls.at(-1)?.value).toBe('');
    expect(f.actions.length).toBeLessThanOrEqual(10);
    expect(f.checkpoint.mock.calls.length).toBeGreaterThanOrEqual(f.actions.length);
  });
  it('waits for a debounced numeric assertion and never uses a changing clock as the counter', async () => {
    const f = fixture(button('Increment'));
    f.page.text = 'Count: 5';
    f.probe.perform = async () => { setTimeout(() => { f.page.text = 'Count: 6'; }, 70); };
    await f.run('check counter');
    expect(f.steps.at(-1)?.state).toBe('passed');
    const unrelated = fixture(button('计数 0'));
    unrelated.probe.perform = async () => { unrelated.page.text = '最新消息 1'; };
    await unrelated.run();
    expect(unrelated.steps.at(-1)?.state).toBe('failed');
  });
  it('does not mistake a wrong or missing transition for success', async () => {
    const f = fixture(button('计数 0'));
    f.probe.perform = async () => { f.page.controls[0].name = '计数 2'; };
    await f.run();
    expect(f.steps.at(-1)?.state).toBe('failed');
  });
  it('selects only the requested scenario and never leaks the goal into a page or a report', async () => {
    const f = fixture(button('计数 0'), search());
    await f.run('检查搜索框 private-721');
    expect(f.actions.map(a => a.type)).toEqual(['fill', 'fill']);
    expect(JSON.stringify([f.steps, f.actions])).not.toContain('private-721');
  });
  it('leaves populated inputs and text entered during takeover untouched', async () => {
    const f = fixture(search());
    f.page.controls[0].value = '用户原有内容';
    await f.run();
    expect(f.actions).toHaveLength(0);
    const g = fixture(search());
    g.checkpoint.mockImplementation(async () => {
      if (g.actions.length) g.page.controls[0].value = '用户输入的内容';
    });
    await g.run();
    expect(g.actions).toHaveLength(1);
    expect(g.page.controls[0].value).toBe('用户输入的内容');
    expect(g.steps.at(-1)?.state).not.toBe('passed');
  });
  it('refuses dangerous and ambiguous actions without disclosing element labels or values', async () => {
    const f = fixture(
      button('支付 300'), button('Delete'), button('继续'), button('登录'), button('计数 0', { type: 'submit' }),
      button('删除', { role: 'tab', selected: false }), button('展开', { expanded: false, href: '/delete' }),
      button('Count: 0', { disabled: true }), button('详情', { role: 'tab', selected: false, sensitive: true }),
      button('API_KEY=private-721', { role: 'searchbox' }),
    );
    await f.run();
    expect(f.actions).toHaveLength(0);
    expect(f.steps.at(-1)?.state).toBe('attention');
    expect(JSON.stringify(f.steps)).not.toContain('private-721');
    for (const controls of [[button('计数 0'), button('计数 0')], [button('Count 0 / 订单')], []]) {
      const g = fixture(...controls);
      await g.run();
      expect(g.actions).toHaveLength(0);
      expect(g.steps.at(-1)?.state).toBe('skipped');
    }
  });
  it('never follows a risky goal or a sensitive page even if a matching control is present', async () => {
    for (const goal of ['删除并搜索', '登录', 'submit payment', 'send money']) {
      const f = fixture(search());
      await f.run(goal);
      expect(f.actions).toHaveLength(0);
      expect(f.steps.at(-1)?.state).toBe('attention');
    }
    const f = fixture(button('计数 0'));
    f.page.sensitive = true;
    await f.run();
    expect(f.actions).toHaveLength(0);
  });
  it('checks action eligibility again after a manual intervention', async () => {
    const f = fixture(button('计数 0'));
    f.checkpoint.mockImplementation(async () => { f.page.controls[0].name = '删除'; });
    await f.run();
    expect(f.actions).toHaveLength(0);
    expect(f.steps.at(-1)?.state).not.toBe('passed');
  });
  it('handles a quiet stop during pause, browser destruction or a hung probe without dispatching a second action', async () => {
    const f = fixture(button('计数 0'));
    f.checkpoint.mockImplementation(async () => {
      f.owner.abort();
      await new Promise<void>(() => {});
    });
    await f.run().catch(() => {});
    expect(f.actions).toHaveLength(0);
    const g = fixture(button('计数 0'), search());
    g.probe.perform = vi.fn(async () => { g.browser.abort(); await new Promise<void>(() => {}); });
    await g.run().catch(() => {});
    expect(g.probe.perform).toHaveBeenCalledTimes(1);
    const h = fixture(button('计数 0'));
    h.probe.observe = async () => new Promise(() => {});
    await h.run();
    expect(h.steps.at(-1)?.state).toBe('attention');
    expect(h.actions).toHaveLength(0);
  });
  it('checks scroll offsets, relative restoration and a hover expansion', async () => {
    const f = fixture(button('悬停展开', { expanded: false }));
    const p = Object.assign(f.page, { scrollTop: 0, scrollHeight: 1500 });
    const perform = f.probe.perform;
    f.probe.perform = async a => {
      if (a.type === 'scroll') p.scrollTop += a.y;
      return perform(a);
    };
    await f.run();
    expect(f.actions).toEqual([
      { type: 'hover', id: expect.any(Number) }, { type: 'scroll', y: 96 }, { type: 'scroll', y: -96 },
    ]);
    expect(p.scrollTop).toBe(0);
    expect(f.steps.filter(s => s.state === 'passed')).toHaveLength(2);
  });
  it('only sends Tab when requested and a new focus can be observed', async () => {
    const f = fixture(button('概览'), button('详情'));
    const a = Object.assign(f.page.controls[0], { focused: true });
    const b = Object.assign(f.page.controls[1], { focused: false });
    f.probe.perform = async action => {
      f.actions.push(action);
      a.focused = false;
      b.focused = true;
    };
    await f.run('键盘焦点');
    expect(f.actions).toEqual([{ type: 'press', key: 'Tab' }]);
    expect(f.steps.at(-1)?.state).toBe('passed');
  });
  it('reports missing requested cases and avoids unrelated actions for an unknown goal', async () => {
    const f = fixture(button('计数 0'));
    await f.run('检查计数器和搜索框');
    expect(f.steps.filter(s => s.state === 'passed')).toHaveLength(1);
    expect(f.steps.filter(s => s.state === 'skipped')).toHaveLength(1);
    const g = fixture(button('计数 0'));
    await g.run('核对权限矩阵');
    expect(g.steps.at(-1)?.state).toBe('skipped');
    expect(g.actions).toHaveLength(0);
  });
  it('does not accept an unrelated button after its original label disappears', async () => {
    const f = fixture(button('Count 0'));
    f.probe.perform = async () => { f.page.controls[0] = button('点击次数 1'); };
    await f.run();
    expect(f.steps.at(-1)?.state).toBe('failed');
  });
  it('does not forward probe exception data to the UI', async () => {
    const f = fixture(button('计数 0'));
    f.probe.perform = async () => { throw Error('password=unsafe-721'); };
    await f.run();
    expect(f.steps.at(-1)?.state).toBe('attention');
    expect(JSON.stringify(f.steps)).not.toContain('unsafe-721');
  });
});
