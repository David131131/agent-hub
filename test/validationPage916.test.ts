import { createConnection } from 'node:net';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { existsSync, linkSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { openPageTool, pageArgs, supportsPageTool } from '../src/core/validation916/mcp.js';
import { uncertainStation, unverifiedPlayer } from '../src/core/verification914/viewport.js';
import { createPageSession } from '../desktop/electron/workSessions/pageTool.js';
import { pageResources } from '../desktop/electron/projectPreview.js';
import { type ValidationSummary } from '../src/core/validationPolicy.js';
import type { Check } from '../src/core/verification.js';
import { tempDir } from './helpers.js';

const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

const passed: Check[] = [
  { name: '页面验收 · 布局', state: 'passed' },
  { name: '页面验收 · 搜索', state: 'passed', detail: 'untrusted console message' },
];
function setup(repeat = false, results = passed) {
  const cwd = realpathSync(tempDir('page916-'));
  cleanup.push(() => rmSync(cwd, { recursive: true, force: true }));
  const write = (path: string, data: string) => writeFileSync(join(cwd, path), data);
  write('index.html', '<script src="app.js"></script><p>ok</p>');
  write('app.js', 'void 0;');
  write('.env', 'PRIVATE');
  write('key.pem', 'PRIVATE');
  const summary: ValidationSummary = { mode: 'smart', scope: 'standard', checks: 0 };
  const guard = vi.fn(async () => {});
  const check = vi.fn(async (_input: { sources?: ReadonlyMap<string, Uint8Array> }) => results);
  const session = createPageSession({ cwd, summary, extended: true, repeat, check, verify: guard, report: vi.fn() });
  return {
    cwd,
    write,
    summary,
    guard,
    check,
    call: (action: Parameters<typeof session>[0], signal = new AbortController().signal) => session(action, signal),
  };
}

describe('authorised in-turn checks', () => {
  it('holds a bounded, frozen page, no other paths or logs, reuses only explicitly labelled evidence', async () => {
    const { cwd, write, summary, check, call } = setup();
    expect(await call('result')).toContain('无可用记录');
    const report = await call('check');
    expect(report).toContain('搜索清空');
    expect(report).not.toContain('untrusted');
    const { sources } = check.mock.calls[0][0];
    expect([...sources!.keys()]).toEqual(['app.js', 'index.html']);
    expect(await call('check')).toContain('未重新执行');
    expect(await call('failures')).toContain('失败 0');
    expect(check).toHaveBeenCalledTimes(1);
    await call('recheck');
    expect(check).toHaveBeenCalledTimes(2);
    write('app.js', 'void 1;');
    write('new.js', 'void 1;');
    const page = await pageResources(cwd, 'index.html', 'fixture', true, sources);
    expect((await page.respond(new Request('hub-preview://fixture/new.js'))).status).toBe(403);
    expect(await (await page.respond(new Request('hub-preview://fixture/app.js'))).text()).toBe('void 0;');
    expect(await call('result')).toContain('无可用');
    await call('check');
    expect(summary.livePage).toEqual({ runs: 3, reads: 2, unchanged: 1, failures: 0, incomplete: 0 });
    expect(summary.local).toBeUndefined();
    expect(JSON.stringify(summary)).not.toContain('app.js');
  });
  it('freezes assets nested below the root and notices a nested edit', async () => {
    const { cwd, write, call, check } = setup();
    mkdirSync(join(cwd, 'assets', 'art'), { recursive: true });
    write('assets/art/banner.jpg', 'mock image');
    write('index.html', '<img src="assets/art/banner.jpg" alt="Cover">');
    expect(await call('check')).toContain('抽查通过');
    expect(check.mock.calls[0][0].sources!.has('assets/art/banner.jpg')).toBe(true);
    write('assets/art/banner.jpg', 'changed image');
    expect(await call('result')).toContain('无可用');
  });
  it('invalidates static references outside the preview allowlist without serving them', async () => {
    const { write, call, check } = setup();
    write('other.html', '<p>initial</p>');
    await call('check');
    expect(check.mock.calls[0][0].sources!.has('other.html')).toBe(false);
    write('other.html', '<p>entirely different</p>');
    expect(await call('result')).toContain('无可用记录');
    expect(await call('check')).not.toContain('未重新执行');
  });
  it('lists module gaps even if the recognized screen checks passed', async () => {
    const { write, call, check, summary } = setup();
    write('index.html', '<script type="module" src="app.js"></script><p>ok</p>');
    expect(await call('check')).toContain('段未解析');
    await call('check');
    expect(check).toHaveBeenCalledTimes(2);
    expect(summary.livePage?.incomplete).toBe(2);
  });
  it('distinguishes an unsupported interaction from a bug without hiding mandatory tests', async () => {
    const { call, check, summary } = setup(false, [
      { name: '页面验收 · 布局', state: 'passed' },
      { name: '页面验收 · 播放', state: 'skipped', detail: unverifiedPlayer },
    ]);
    const first = await call('check');
    expect(first).toContain('缺项 页面验收 · 播放');
    expect(first).toContain('交互未获核实');
    expect(first).toContain('必测');
    expect(await call('failures')).toContain('交互未获核实');
    expect(first).not.toContain('音频活动与暂停');
    expect(summary.livePage?.failures).toBe(0);
    expect(summary.livePage?.incomplete).toBe(1);
    expect(check).toHaveBeenCalledTimes(1);
    await call('recheck');
    expect(check).toHaveBeenCalledTimes(2);
  });
  it('identifies unreadable station controls without encouraging UI changes for a probe', async () => {
    const { call, summary } = setup(false, [
      { name: '页面验收 · 频道', state: 'skipped', detail: uncertainStation },
      { name: '页面验收 · 布局', state: 'failed', detail: '横向溢出 · 390×844 浅 20 像素' },
    ]);
    const first = await call('check');
    expect(first).toContain('频道读数未获核实');
    expect(first).toContain('勿为抽查改控件');
    expect(first).toContain('必测项');
    expect(first).toContain('390×844 浅 20 像素');
    expect(first).not.toContain('切台还原');
    expect(await call('failures')).toContain('频道读数未获核实');
    expect(summary.livePage?.failures).toBe(1);
  });
  it('keeps a requested repeated radio test and never emits page-authored skip instructions', async () => {
    const gap = { name: '页面验收 · 频道', state: 'skipped' as const, detail: uncertainStation };
    const { call, check } = setup(true, [gap]);
    expect(await call('check')).toContain('按要求重复验证');
    expect(await call('check')).not.toContain('反复重试');
    expect(check).toHaveBeenCalledTimes(2);
    const other = setup(false, [
      { ...gap, name: '页面验收 · 曲目' },
      { ...gap, detail: uncertainStation + ' PRIVATE' },
      { ...gap, state: 'failed' },
    ]);
    expect(await other.call('check')).not.toMatch(/频道读数未获核实|PRIVATE/);
  });
  it('keeps requested repetitions even when the probe cannot interact', async () => {
    const { call } = setup(true, [{ name: '页面验收 · 播放', state: 'skipped', detail: unverifiedPlayer }]);
    const result = await call('check');
    expect(result).toContain('按要求重复验证');
    expect(result).not.toContain('反复重试');
  });
  it('does not use a safety skip hint for a real player failure or arbitrary text', async () => {
    const { call } = setup(false, [
      { name: '页面验收 · 播放', state: 'failed', detail: unverifiedPlayer },
      { name: '页面验收 · 播放', state: 'skipped', detail: unverifiedPlayer + ' PRIVATE' },
    ]);
    expect(await call('check')).not.toMatch(/交互未获核实|PRIVATE/);
    expect(await call('failures')).toContain('失败 页面验收 · 播放');
  });
  it('never caches a failure, reports bounded measured evidence, not diagnostics', async () => {
    const { call, check, summary } = setup(false, [
      { name: '页面验收 · 布局', state: 'failed', detail: '横向溢出 · 390×844 浅 20 像素' },
      { name: '页面验收 · 控制台', state: 'skipped', detail: 'DO NOT SEND THIS' },
    ]);
    expect(await call('check')).toContain('390×844 浅 20 像素');
    expect(await call('failures')).not.toContain('DO NOT');
    await call('check');
    expect(check).toHaveBeenCalledTimes(2);
    expect(summary.livePage?.failures).toBe(2);
  });
  it('retests variable conditions and bounds a dispatch', async () => {
    const { call, check } = setup(true);
    for (let i = 0; i < 4; i++) expect(await call('check')).toContain('抽查通过');
    expect(await call('check')).toContain('上限');
    expect(check).toHaveBeenCalledTimes(4);
  });
  it.each(['result', 'check', 'recheck'] as const)(
    'drops a %s changed during the last authorisation',
    async (action) => {
      const { guard, call, write } = setup();
      await call('check');
      guard.mockImplementationOnce(async () => {});
      if (action === 'recheck') guard.mockImplementationOnce(async () => {});
      guard.mockImplementationOnce(async () => write('app.js', 'void 3;'));
      await expect(call(action)).rejects.toThrow();
      expect(await call('result')).toContain('无可用记录');
    },
  );
  it('invalidates observations on sleep or a changed grant', async () => {
    const { summary, guard, call } = setup();
    await call('check');
    summary.sleepObserved = true;
    expect(await call('result')).toContain('无可用');
    guard.mockRejectedValue(Error('stale'));
    await expect(call('check')).rejects.toThrow();
    await expect(call('result')).rejects.toThrow();
  });
  it.each(['abort', 'change', 'revoke', 'sleep'])('drops late evidence on %s', async (kind) => {
    const { write, call, summary, check, guard } = setup();
    const ctrl = new AbortController();
    check.mockImplementationOnce(async () => {
      if (kind === 'abort') ctrl.abort();
      if (kind === 'revoke') guard.mockRejectedValueOnce(Error('stale'));
      if (kind === 'change') write('app.js', 'void 2;');
      if (kind === 'sleep') summary.sleepObserved = true;
      return passed;
    });
    await expect(call('check', ctrl.signal)).rejects.toThrow();
    expect(await call('result')).toContain('无可用');
  });
  it.each(['package', 'hardlink', 'symlink', 'large'])('declines %s', async (kind) => {
    const { cwd, write, call, check } = setup();
    if (kind === 'package') write('package.json', '{}');
    if (kind === 'hardlink') linkSync(join(cwd, '.env'), join(cwd, 'key.js'));
    if (kind === 'symlink') symlinkSync('.env', join(cwd, 'key.js'));
    if (kind === 'large') write('index.html', 'a'.repeat(4 * 1024 * 1024 + 1));
    await expect(call('check')).rejects.toThrow();
    expect(check).not.toHaveBeenCalled();
  });
});

describe.skipIf(process.platform === 'win32')('one-shot local MCP transport', () => {
  async function channel() {
    const ctrl = new AbortController();
    const run = vi.fn(async (_action: string, _signal: AbortSignal) => 'ok');
    const tool = await openPageTool('/repo', ctrl.signal, run);
    cleanup.push(tool.close);
    const o = tool.bind({ cwd: '/repo', mode: 'worker', workerAccess: 'auto' });
    const [, , path, secret] = JSON.parse(pageArgs(o)[1].match(/,args=(\[.*\]),cwd=/)![1]);
    const socket = createConnection(path);
    cleanup.push(() => {
      socket.destroy();
    });
    await once(socket, 'connect');
    const lines = createInterface({ input: socket })[Symbol.asyncIterator]();
    const next = async () => JSON.parse((await lines.next()).value!);
    const send = (method: string, id?: number, params?: object) =>
      socket.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    return {
      ctrl,
      o,
      path,
      run,
      next,
      send,
      socket,
      tool,
      init: async () => {
        socket.write(secret + '\n');
        send('initialize', 0, { protocolVersion: '2025-06-18' });
        expect((await next()).result.capabilities).toEqual({ tools: {} });
        send('notifications/initialized');
      },
    };
  }
  it('rejects replay, invalid arguments, wrong method and startup phase', async () => {
    const { init, send, next, run } = await channel();
    await init();
    send('tools/list', 1);
    const tools = (await next()).result.tools;
    expect(tools).toHaveLength(1);
    expect(tools[0].name).toBe('validate_page');
    const call = (id: number, args: object) => send('tools/call', id, { name: 'validate_page', arguments: args });
    for (const args of [
      { path: 'a' },
      { url: '/' },
      { action: 'shell' },
      { command: 'test' },
      [],
      { action: 'result', data: {} },
    ]) {
      call(2, args);
      expect((await next()).error.code).toBe(-32602);
    }
    send('resources/read', 3, { uri: 'x' });
    expect((await next()).error.code).toBe(-32601);
    expect(run).not.toHaveBeenCalled();
    call(4, {});
    expect((await next()).result.content[0].text).toBe('ok');
    call(4, {});
    expect((await next()).error).toBeTruthy();
    expect(run).toHaveBeenCalledTimes(1);
  });
  it('gates by trusted marker, dispatch, directory, version and mode, removes its socket', async () => {
    const { ctrl, o, path, tool } = await channel();
    expect(pageArgs(o)).toHaveLength(2);
    expect(supportsPageTool('codex', '0.179.0', true)).toBe(false);
    expect(supportsPageTool('claude', '0.179.0')).toBe(false);
    expect(supportsPageTool('codex', '0.170.0')).toBe(false);
    expect(pageArgs({ ...o, mode: 'readonly' })).toEqual([]);
    expect(pageArgs({ ...o, cwd: '/other' })).toEqual([]);
    expect(pageArgs({ ...o, isolatedMedia: true })).toEqual([]);
    expect(pageArgs(JSON.parse(JSON.stringify(o)))).toEqual([]);
    ctrl.abort();
    await tool.close();
    expect(pageArgs(o)).toEqual([]);
    expect(existsSync(path)).toBe(false);
  });
  it('cancels a pending batch and discards its reply', async () => {
    const { init, send, run, next } = await channel();
    await init();
    const cancelled = new Promise<void>((resolve) => {
      run.mockImplementationOnce(async (_, signal) => {
        await once(signal, 'abort');
        resolve();
        return 'late';
      });
    });
    send('tools/call', 1, { name: 'validate_page' });
    send('notifications/cancelled', undefined, { requestId: 1 });
    await cancelled;
    send('ping', 3);
    expect((await next()).id).toBe(3);
  });
  it('requires the per-invocation secret', async () => {
    const { socket, run } = await channel();
    const closed = once(socket, 'close');
    socket.write('fake\n');
    await closed;
    expect(run).not.toHaveBeenCalled();
  });
});
