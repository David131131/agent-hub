import { tr } from '../../src/i18n/index.js';
import { randomUUID } from 'node:crypto';
import { dialog, nativeImage, type BrowserWindow } from 'electron';
import type { BrowserReplay, BrowserReplayChange, CheckCommand, CheckRequest } from '../../src/shared/checks.js';
import type { PreviewSource } from '../../src/shared/previews.js';
import type { ProjectSessions } from '../sessions.js';
import type { PageView } from '../pageView.js';
import { projectKey } from '../../../src/core/projectIdentity.js';
import { compareScreenshots } from './vision.js';
import { CheckRun } from './runner.js';

interface Entry {
  key: string;
  dir: string;
  run: CheckRun;
  automatic: boolean;
  settings?: Pick<BrowserReplay, 'devices' | 'schemes' | 'testedInteraction' | 'goal'>;
}

// Restrict saved goals to a vocabulary of public check descriptions. Never
// broaden an unsupported goal into a generic interactive run by stripping text.
const labels = [
  '检查 验证 验收 测试 是否 正常 可以 能否 可用 可见 清晰 显示 隐藏 正确 完整 存在 被 与 和 及 的 在 下 后 上 并 或 有 无 可 未 能 请 了 会 不 是 否',
  '桌面 平板 手机 移动 端 网页 页面 首页 导航 布局 标题 图片 加载 文字 对比度 内容 遮挡 重叠 白屏 横向 滚动 溢出 裁切 按钮 计数器 计数 点击次数 点击 增加',
  '切换 主题 深色 浅色 夜间 暗色 模式 开关 悬停 展开 更多 详情 折叠 标签 页签 选项卡 搜索 输入 查找 筛选 框 结果 键盘 焦点 交互 功能 菜单 响应式 表单 错误 请求 链接 界面 颜色 操作',
]
  .join(' ')
  .split(' ');
const english = new Set(
  (
    'check test smoke verify the and a on is of works working visible page mobile desktop tablet phone button count counts counter increment click clicks ' +
    'theme switch light dark mode expand disclosure hover details tabs tab search filter input box scroll keyboard key focus image loading text contrast layout overflow navigation menu'
  ).split(' '),
);
const words = new RegExp([...labels, '[ ，。！？、,!?]', '[a-z]+'].join('|'), 'gi');
function replayGoal(text: string) {
  return (
    text.length <= 180 &&
    text.replace(words, (w) => (/^[a-z]/i.test(w) && !english.has(w.toLowerCase()) ? w : '')).length === 0
  );
}

// Session-only evidence, kept outside the project and never serialized with chat history.
export class BrowserCenter {
  private entries = new Map<string, Entry>();
  private busy = false;
  private replays = new Map<string, { dir: string; replay: BrowserReplay }>();
  constructor(
    private sessions: ProjectSessions,
    private page: PageView,
    private window: () => BrowserWindow | null,
  ) {}

  private identity(dir: string) {
    return projectKey(this.sessions.previewRoot(dir));
  }

  remember(dir: string, run: CheckRun, automatic = true, settings?: Entry['settings']) {
    const entry = { dir, run, key: this.identity(dir), automatic, settings };
    if (automatic && run.report.rounds && run.report.runId) {
      const earlier = [...this.entries.values()].find(
        (e) => e.automatic && e.key === entry.key && e.run.report.runId === run.report.runId && !e.run.report.rounds,
      );
      if (earlier) {
        // Compare only the same device and color scheme. A pixel delta is
        // descriptive; all functional assertions have already been rerun.
        for (const frame of run.report.steps.filter((s) => s.kind === 'page' && s.shot)) {
          const before = earlier.run.report.steps.find(
            (s) => s.kind === 'page' && s.device === frame.device && s.scheme === frame.scheme,
          );
          const original = before?.shot && earlier.run.shots.get(before.shot);
          const current = frame.shot && run.shots.get(frame.shot);
          if (!original || !current) continue;
          const delta = compareScreenshots(
            nativeImage.createFromBuffer(Buffer.from(original)),
            nativeImage.createFromBuffer(Buffer.from(current)),
          );
          if (!delta) continue;
          const shot = run.retain(original);
          if (shot)
            run.report.steps.push({
              kind: 'repair',
              state: 'passed',
              title: '已对比修复前画面',
              shot,
              device: frame.device,
              scheme: frame.scheme,
              detail: '此处为修复前截图，与本轮相比有 ' + delta.changedPixels + ' 个像素变化。功能结果见复测步骤。',
            });
        }
      }
    }
    this.entries.set(run.report.id, entry);
    for (const [id, row] of this.entries) {
      if (this.entries.size <= 8) break;
      if (!row.run.active) this.entries.delete(id);
    }
  }

  private get(id: string) {
    const entry = this.entries.get(id);
    if (!entry || this.identity(entry.dir) !== entry.key) throw Error('验收记录已过期，请重新检查。');
    return entry.run;
  }

  status(id: string) {
    return this.get(id).report;
  }

  latest(source: PreviewSource) {
    const key = this.identity(source.dir);
    const matches = [...this.entries.values()]
      .reverse()
      .filter((e) => e.key === key && e.run.report.runId === source.runId);
    return (matches.find((e) => e.automatic) ?? matches[0])?.run.report;
  }

  shot(id: string, shot: string) {
    const data = this.get(id).shots.get(shot);
    if (!data) throw Error('找不到这张验收截图。');
    return new Uint8Array(data);
  }

  async control(id: string, command: CheckCommand) {
    const run = this.get(id);
    await run.control(command);
    return run.report;
  }

  replay(dir: string, change?: BrowserReplayChange): BrowserReplay | undefined {
    const key = this.identity(dir);
    const saved = this.replays.get(key)?.replay;
    if (!change) return saved;
    if ('clear' in change) {
      if (saved?.id !== change.clear) throw Error('复验设置已改变，请重新打开验收面板。');
      this.replays.delete(key);
      return;
    }
    const entry = this.entries.get(change.save);
    if (!entry || entry.key !== key || entry.dir !== dir || entry.automatic)
      throw Error('仅可使用本项目近期的手动验收记录。');
    const { runId, startedAt, phase, steps, endedAt } = entry.run.report;
    if (
      !endedAt ||
      !['failed', 'incomplete'].includes(phase) ||
      !steps.some((s) => s.state === 'failed' || s.state === 'attention')
    )
      throw Error('请选择已结束且有待处理项的手动验收。');
    if (!entry.settings)
      throw Error('本次目标含自定义或敏感文字，无法保存。请使用简短的通用验收目标，如「检查计数按钮」。');
    const replay: BrowserReplay = {
      id: randomUUID(),
      runId,
      startedAt,
      ...entry.settings,
      // Runner titles are fixed check labels, including for model findings.
      steps: steps.map(({ title, kind, state, device, scheme }) => ({ title, kind, state, device, scheme })),
    };
    this.replays.set(key, { dir, replay });
    return replay;
  }

  forget(dir?: string) {
    for (const [key, item] of this.replays) if (!dir || dir === item.dir) this.replays.delete(key);
    for (const [id, item] of this.entries) {
      if (dir && item.dir !== dir) continue;
      item.run.cancel();
      this.entries.delete(id);
    }
  }

  start(request: CheckRequest) {
    if (this.busy) throw Error('请等待上次验收结束。');
    const { token, dir, runId } = request;
    const host = this.window();
    const key = this.identity(dir);
    const assertCurrent = () => {
      const src = this.page.source(token);
      if (
        !host ||
        host.isDestroyed() ||
        !host.isVisible() ||
        host.isMinimized() ||
        host !== this.window() ||
        !src ||
        src.dir !== dir ||
        src.runId !== runId ||
        this.identity(dir) !== key
      )
        throw Error('验收目标已切换，请重新打开交互页面。');
      return host;
    };
    assertCurrent();
    const { devices, schemes, goal, interact, vision, fullPage } = request;
    const options = { devices, schemes, goal, interact, vision, fullPage, runId };
    const run = new CheckRun(options, runId ? '候选页面验收' : '当前页面验收');
    const probe = this.page.probe(token);
    this.remember(
      dir,
      run,
      false,
      !goal || replayGoal(goal)
        ? { devices: [...devices], schemes: [...schemes], goal, testedInteraction: interact }
        : undefined,
    );
    this.busy = true;
    void run
      .run(
        probe,
        async (signal) => {
          if (!request.interact) return true;
          const answer = await dialog.showMessageBox(assertCurrent(), {
            type: 'question',
            message: tr("允许在当前预览里测试交互？"),
            detail: [
              dir,
              runId || tr("当前项目"),
              tr("只使用测试值操作可识别的非敏感控件。页面状态可能发生变化。本地服务自身仍可产生副作用，请只在可信的测试环境中继续。"),
            ].join('\n'),
            signal,
            buttons: [tr("取消"), tr("开始检查")],
            defaultId: 0,
            cancelId: 0,
          });
          assertCurrent();
          return answer.response === 1;
        },
        (png, prompt, signal) =>
          this.sessions.inspectScreenshot(dir, png, prompt, signal, async (recipient) => {
            const result = await dialog.showMessageBox(assertCurrent(), {
              type: 'question',
              message: tr("将首张截图发送给 ") + recipient + '？',
              detail: [
                dir,
                request.fullPage ? tr("整页截图可能包含当前视口之外的内容。") : tr("仅发送可见区域。"),
                tr("发送这一张截图及验收要求，可能使用云端服务并计入项目调用额度。请先核对图片和页面隐私。拒绝后只保留本地检查。"),
                request.goal,
              ]
                .filter(Boolean)
                .join('\n'),
              icon: nativeImage.createFromBuffer(Buffer.from(png)).resize({ width: 256 }),
              buttons: [tr("暂不发送"), tr("允许这一次")],
              defaultId: 0,
              cancelId: 0,
              signal,
            });
            assertCurrent();
            return result.response === 1;
          }),
      )
      .catch(() => run.cancel())
      .finally(() => {
        options.goal = undefined;
        options.interact = options.vision = options.fullPage = false;
        this.busy = false;
      });
    return run.report;
  }
}
