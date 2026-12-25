import { tr } from '../../src/i18n/index.js';
import { BrowserWindow, dialog } from 'electron';
import { randomUUID } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { assertProject, projectKey } from '../../../src/core/projectIdentity.js';
import type { Check } from '../../../src/core/verification.js';
import type { ExecuteOptions } from '../../../src/core/executor.js';
import { safeBrowserDetail } from '../../../src/core/browserRepair.js';
import { PageView } from '../pageView.js';
import { trialCopy } from '../trialCopy.js';
import { RuntimeManager, webProvider } from '../runtime/manager.js';
import type { RuntimeDetection } from '../../src/shared/runtime.js';
import type { BrowserCenter } from './center.js';
import { CheckRun } from './runner.js';

const skipped = (detail: string) => ({ checks: [{ name: '页面', state: 'skipped' as const, detail }] });

function evidence(run: CheckRun, entry: string): Check[] {
  const checks = run.report.steps.map((step): Check => {
    const device = step.device && { desktop: '桌面', tablet: '平板', phone: '手机' }[step.device];
    const theme = step.scheme && (step.scheme === 'dark' ? '深色' : '浅色');
    const name = [entry, device, theme, step.kind === 'page' ? '页面截图' : step.title].filter(Boolean).join(' · ');
    const state = step.state === 'passed' || step.state === 'failed' ? step.state : 'skipped';
    // Console strings are controlled by the page. Keep them in the local report.
    let detail = step.detail;
    if (state === 'failed' && (step.kind === 'console' || step.kind === 'network')) {
      detail = /401|403|429|支付|登录|权限|已隐藏|敏感|authoriz|forbidden|payment|password|sign.in|log.in/i.test(
        detail ?? '',
      )
        ? '涉及权限、额度或敏感内容，请人工复核。'
        : '检测到页面错误，请在隔离环境中检查本地资源和页面逻辑。';
    }
    if (state === 'failed' && step.kind === 'function' && detail?.startsWith('未观察到预期变化。'))
      detail = '测试控件可用，但执行操作后未观察到预期变化。';
    return { name: safeBrowserDetail(name), state, detail: safeBrowserDetail(entry + ' · ' + (detail ?? step.title)) };
  });
  if (run.report.message || !checks.length)
    checks.push({ name: entry, state: 'skipped', detail: run.report.message ?? '未取得验收证据。' });
  return checks;
}

async function runtimePage(
  owner: BrowserWindow,
  dir: string,
  source: string,
  detection: RuntimeDetection,
  signal: AbortSignal,
  open: (manager: RuntimeManager, id: string) => Promise<void>,
) {
  if (detection.unavailable) throw Error('缺少项目依赖。');
  // This path may execute project code. Authorize copying and execution separately,
  // and never start dev tooling or write generated files in the review checkout.
  const consent = await dialog.showMessageBox(owner, {
    type: 'question',
    message: tr("复制候选项目以检查 ") + detection.title + '？',
    detail: [source, tr("创建本机临时副本，最多 1 GB。排除常见密钥、数据库和链接。跳过后可自行在成果中心试运行。")].join(
      '\n',
    ),
    buttons: [tr("跳过"), tr("创建副本")],
    defaultId: 0,
    cancelId: 0,
    signal,
  });
  if (consent.response !== 1) throw Error('用户跳过。');
  const copy = await trialCopy(dir, signal);
  const manager = new RuntimeManager({
    providers: [webProvider],
    root: async () => copy.target,
    permission: () => (signal.aborted ? undefined : 'ask'),
    confirm: async (_request, selected, plan) => {
      const answer = await dialog.showMessageBox(owner, {
        type: 'warning',
        message: tr("启动 ") + selected.title + tr(" 并验收页面？"),
        detail: [
          source,
          plan.cwd,
          [plan.executable, ...plan.args].map((s) => JSON.stringify(s)).join(' '),
          tr("项目代码和插件以当前用户权限运行，可能联网或改动本机文件。仅允许可信项目。不会自动安装依赖。"),
        ].join('\n\n'),
        buttons: [tr("跳过"), tr("信任并启动")],
        defaultId: 0,
        cancelId: 0,
        signal,
      });
      return !signal.aborted && answer.response === 1;
    },
  });
  try {
    const selected = (await manager.detect({ dir: copy.target })).find(
      (d) => d.kind === detection.kind && d.entry === detection.entry,
    );
    if (!selected || selected.unavailable) throw Error('副本不可运行。');
    const { id } = await manager.start({ dir: copy.target, kind: selected.kind, fingerprint: selected.fingerprint });
    while (true) {
      signal.throwIfAborted();
      const status = manager.status(id);
      if (status.phase === 'running') return await open(manager, id);
      if (['failed', 'stopped', 'exited', 'stopping'].includes(status.phase)) throw Error('试运行已停止。');
      await delay(100, undefined, { signal });
    }
  } finally {
    await manager.dispose();
    await copy.release();
  }
}

// This hook executes before acceptance, including on the disposable repair tree.
export function deliveryBrowser(
  project: string,
  center: BrowserCenter,
  host: () => BrowserWindow | null,
): NonNullable<ExecuteOptions['browserChecks']> {
  const identity = projectKey(project);
  return async ({ dir, runId, files, round, signal, progress }) => {
    assertProject(project, identity);
    if (!files.some((f) => /\.(?:html?|[cm]?[jt]sx?|css|vue|svelte|scss|svg|png|gif|webp|jpe?g)$/.test(f)))
      return { checks: [] };
    // macOS can return /var/... for disposable repair trees under /private/var.
    // Pin the original identity, then give the preview loader its canonical root.
    const rootKey = projectKey(dir);
    dir = await realpath(dir);
    assertProject(dir, rootKey);
    const runtime = (await webProvider.inspect(dir)).find((d) => d.kind === 'vite' || d.kind === 'next');
    const home = await lstat(join(dir, 'index.html')).catch(() => undefined);
    const entry =
      runtime?.title ?? (home?.isFile() ? 'index.html' : files.find((f) => /^[\w .\-\u4e00-\u9fff]+\.html?$/i.test(f)));
    if (!entry) return { checks: [] };
    if (runtime?.unavailable) return skipped('开发环境未就绪，请在成果中心检查依赖。');
    const parent = host();
    if (!parent || parent.isDestroyed() || !parent.isVisible() || parent.isMinimized() || signal?.aborted)
      return skipped('主窗口不可见，请在成果中心手动验收。');
    progress(round ? '网页复验 · 第 ' + round + ' 轮' : '浏览器验收 · 桌面与手机');
    const page = new PageView();
    const token = randomUUID();
    const window = new BrowserWindow({
      parent,
      title: '网页验收 · 关闭此窗口可停止检查',
      show: false,
      width: 980,
      height: 700,
      autoHideMenuBar: true,
      webPreferences: { sandbox: true, nodeIntegration: false, contextIsolation: true, devTools: false },
    });
    const stop = new AbortController();
    const halt = () => stop.abort();
    const abort = AbortSignal.any([stop.signal, AbortSignal.timeout(150000), ...(signal ? [signal] : [])]);
    const close = () => {
      page.close(token);
      if (!window.isDestroyed()) window.destroy();
    };
    const bounds = () => {
      const { width, height } = window.getContentBounds();
      return { x: 0, y: 48, width, height: Math.max(1, height - 48) };
    };
    const run = new CheckRun(
      { devices: ['desktop', 'phone'], schemes: ['light', 'dark'], interact: true, vision: false, runId },
      '交付前网页验收 · ' + entry,
      round,
    );
    const inspect = async () => {
      abort.throwIfAborted();
      const probe = page.probe(token);
      await run.run(probe, async () => true, undefined, abort);
    };
    try {
      window.once('closed', halt);
      parent.once('hide', halt);
      window.on('resize', () => {
        if (!window.isDestroyed()) page.resize(token, bounds());
      });
      abort.addEventListener('abort', close, { once: true });
      abort.throwIfAborted();
      await window.loadURL(
        'data:text/html;charset=UTF-8,' +
          encodeURIComponent(
            '<meta charset="utf-8"><style>body{font:14px system-ui;margin:14px;color:CanvasText;background:Canvas;color-scheme:light dark}</style>正在检查网页布局和交互 · 关闭此窗口可停止检查',
          ),
      );
      window.showInactive();
      assertProject(dir, rootKey);
      if (runtime) {
        await runtimePage(window, dir, project, runtime, abort, async (manager, id) => {
          await page.showRuntime(window, token, bounds(), manager.webEndpoint(id), { dir: project, runId });
          await inspect();
        });
      } else {
        await page.open(
          window,
          { dir: project, runId, token, bounds: bounds(), name: entry, interactive: true },
          async () => dir,
        );
        await inspect();
      }
      if (run.report.phase === 'stopped' || abort.aborted) return skipped('网页验收已停止。');
      assertProject(dir, rootKey);
      assertProject(project, identity);
      return { checks: evidence(run, entry), select: () => center.remember(project, run) };
    } catch {
      return skipped('页面未能完成检查，可能已取消、缺少依赖或页面无响应。请在成果中心复核。');
    } finally {
      abort.removeEventListener('abort', close);
      parent.removeListener('hide', halt);
      close();
    }
  };
}
