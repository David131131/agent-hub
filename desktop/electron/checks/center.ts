import { dialog, nativeImage, type BrowserWindow } from 'electron';
import type { CheckCommand, CheckRequest } from '../../src/shared/checks.js';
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
}

// Session-only evidence, kept outside the project and never serialized with chat history.
export class BrowserCenter {
  private entries = new Map<string, Entry>();
  private busy = false;
  constructor(
    private sessions: ProjectSessions,
    private page: PageView,
    private window: () => BrowserWindow | null,
  ) {}

  private identity(dir: string) {
    return projectKey(this.sessions.previewRoot(dir));
  }

  remember(dir: string, run: CheckRun, automatic = true) {
    const entry = { dir, run, key: this.identity(dir), automatic };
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

  forget(dir?: string) {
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
    const run = new CheckRun(request, runId ? '候选页面验收' : '当前页面验收');
    const probe = this.page.probe(token);
    this.remember(dir, run, false);
    this.busy = true;
    void run
      .run(
        probe,
        async (signal) => {
          if (!request.interact) return true;
          const answer = await dialog.showMessageBox(assertCurrent(), {
            type: 'question',
            message: '允许在当前预览里测试交互？',
            detail: [
              dir,
              runId || '当前项目',
              '只使用测试值操作可识别的非敏感控件。页面状态可能发生变化。本地服务自身仍可产生副作用，请只在可信的测试环境中继续。',
            ].join('\n'),
            signal,
            buttons: ['取消', '开始检查'],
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
              message: '将首张截图发送给 ' + recipient + '？',
              detail: [
                dir,
                request.fullPage ? '整页截图可能包含当前视口之外的内容。' : '仅发送可见区域。',
                '发送这一张截图及验收要求，可能使用云端服务并计入项目调用额度。请先核对图片和页面隐私。拒绝后只保留本地检查。',
                request.goal,
              ]
                .filter(Boolean)
                .join('\n'),
              icon: nativeImage.createFromBuffer(Buffer.from(png)).resize({ width: 256 }),
              buttons: ['暂不发送', '允许这一次'],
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
        this.busy = false;
      });
    return run.report;
  }
}
