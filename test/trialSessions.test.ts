import { beforeEach, expect, it, vi } from 'vitest';
type BrowserWindow = NonNullable<ReturnType<ConstructorParameters<typeof TrialSessions>[2]>>;
import { TrialSessions } from '../desktop/electron/trialSessions.js';
import type { PageView } from '../desktop/electron/pageView.js';
import type { ProjectSessions } from '../desktop/electron/sessions.js';

const mocks = vi.hoisted(() => ({
  copy: vi.fn(),
  resolve: vi.fn(),
  start: vi.fn(),
  stop: vi.fn(),
  show: vi.fn(),
  release: vi.fn(),
}));
vi.mock('../desktop/electron/projectPreview.js', () => ({ resolvePreviewRoot: mocks.resolve }));
vi.mock('../desktop/electron/trialCopy.js', () => ({ trialCopy: mocks.copy }));
vi.mock('../desktop/electron/runtime/manager.js', () => {
  const vite = { kind: 'vite', fingerprint: 'key', entry: 'main.js', web: true, title: 'Vite' };
  return {
    webProvider: { inspect: async () => [vite] },
    RuntimeManager: class {
      start = mocks.start;
      stop = mocks.stop;
      async detect() {
        return [vite];
      }
      status(id: string) {
        return { id, phase: 'running', web: true, kind: 'vite', logs: [] };
      }
      webEndpoint() {
        return { port: 1234, url: 'http://127.0.0.1:1234/' };
      }
      async dispose() {}
    },
  };
});
vi.mock('../desktop/electron/runtime/electron/index.js', () => ({ electronProvider: { inspect: async () => [] } }));
vi.mock('../desktop/electron/runtime/python/index.js', () => ({ pythonProvider: { inspect: async () => [] } }));

const dir = '/fixture';
const pending = { dir, runId: '20261220-120000-abcd' };
const request = { kind: 'vite' as const, fingerprint: 'key', dir };
const bounds = { x: 0, y: 0, width: 40, height: 40 };
const copy = { target: '/copy', release: mocks.release };
function deferred<T>() {
  let resolve!: (value: T) => void;
  const result = new Promise<T>((done) => {
    resolve = done;
  });
  return { result, resolve };
}

let sessions: TrialSessions;
beforeEach(() => {
  vi.resetAllMocks();
  mocks.resolve.mockResolvedValue(dir);
  mocks.copy.mockResolvedValue(copy);
  mocks.release.mockResolvedValue(undefined);
  mocks.start.mockResolvedValue({ id: 'internal' });
  const win = { isVisible: () => true, isDestroyed: () => false, isMinimized: () => false };
  sessions = new TrialSessions(
    { previewRoot: () => dir } as unknown as ProjectSessions,
    { close: vi.fn(), showRuntime: mocks.show } as unknown as PageView,
    () => win as BrowserWindow,
    async () => ({ response: 1 }),
  );
});

it.each(['runtime', 'legacy'])('waits for aborted %s candidate preparation before closing', async (mode) => {
  const copying = deferred<typeof copy>();
  mocks.copy.mockReturnValue(copying.result);
  const start =
    mode === 'legacy' ? sessions.startVite({ ...pending, token: 'old', bounds }).catch(() => null) : undefined;
  const trial = mode === 'runtime' ? sessions.start({ ...request, ...pending }) : undefined;
  await vi.waitFor(() => expect(mocks.copy).toHaveBeenCalled());
  const closed = vi.fn();
  const reason = '主窗口已隐藏，试运行已停止。请重新授权启动。';
  const cleanup = sessions.closeAll(reason).then(closed);
  if (trial) expect(sessions.status(trial.id)).toMatchObject({ phase: 'stopped', error: reason });
  expect(mocks.copy.mock.calls[0][1].aborted).toBe(true);
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(closed).not.toHaveBeenCalled();
  copying.resolve(copy);
  await Promise.all([cleanup, start]);
  expect(mocks.release).toHaveBeenCalledTimes(1);
  expect(mocks.start).not.toHaveBeenCalled();
  expect(sessions.busy).toBe(false);
  if (trial) expect(sessions.status(trial.id).phase).toBe('stopped');
});

it('never lets a slow old view attach after a newer one has been requested', async () => {
  const { id } = sessions.start(request);
  await vi.waitFor(() => expect(sessions.status(id).phase).toBe('running'));
  const old = deferred<string>();
  mocks.resolve.mockReturnValueOnce(old.result);
  const late = sessions.show(id, 'old', bounds);
  sessions.closePage('old');
  await sessions.show(id, 'new', bounds, true);
  old.resolve(dir);
  await expect(late).rejects.toThrow();
  expect(mocks.show.mock.calls.map((c) => c[1])).toEqual(['new']);
  await sessions.closeAll();
  expect(sessions.status(id).phase).toBe('stopped');
});

it('keeps another project running when a candidate is stopped', async () => {
  const first = sessions.start({ ...request, ...pending });
  const second = sessions.start({ ...request, dir: '/other' });
  expect(() => sessions.start(request)).toThrow();
  await vi.waitFor(() => expect(sessions.status(first.id).error ?? sessions.status(first.id).phase).toBe('running'));
  await sessions.stopProject(dir);
  expect(mocks.release).toHaveBeenCalledTimes(1);
  expect(sessions.status(first.id).phase).toBe('stopped');
  expect(sessions.status(second.id).phase).toBe('running');
  await sessions.closeAll();
});
