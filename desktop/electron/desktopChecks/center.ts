import { tr } from '../../src/i18n/index.js';
import { dialog, type BrowserWindow } from 'electron';
import { join } from 'node:path';
import { atomicJson, hubHome, readJson } from '../../../src/core/configFiles.js';
import { projectKey } from '../../../src/core/projectIdentity.js';
import type { CheckCommand } from '../../src/shared/checks.js';
import type { DesktopCase, DesktopCheckRequest } from '../../src/shared/desktopChecks.js';
import type { PreviewSource } from '../../src/shared/previews.js';
import type { ProjectSessions } from '../sessions.js';
import type { TrialSessions } from '../trialSessions.js';
import { desktopPlan, describeStep } from './schema.js';
import { DesktopRun } from './runner.js';

type Entry = { key: string; run: DesktopRun; origin?: string };
const changed = () => Error('验收记录已失效，请重新选择项目或窗口。');

export class DesktopCheckCenter {
  private entries = new Map<string, Entry>();

  constructor(
    private sessions: ProjectSessions,
    private trials: TrialSessions,
    private host: () => BrowserWindow | null,
  ) {}

  private identity(dir: string) {
    return projectKey(this.sessions.previewRoot(dir));
  }

  plan(source: PreviewSource, save?: DesktopCase[]) {
    const key = this.identity(source.dir);
    const path = join(hubHome(), 'desktop-checks', key + '.json');
    if (save) {
      const steps = desktopPlan.parse(save);
      atomicJson(path, { steps });
      return steps;
    }
    const result = desktopPlan.safeParse(readJson(path).steps);
    return result.success ? result.data : [{ action: 'window' as const }];
  }

  history({ dir }: PreviewSource) {
    const key = this.identity(dir);
    return [...this.entries.values()]
      .reverse()
      .filter((e) => e.key === key && e.run.report.dir === dir && !e.run.active)
      .map(({ run }) => ({
        ...run.report,
        steps: run.report.steps.map(({ shot: _omit, ...s }) => s),
      }));
  }

  private get(id: string) {
    const item = this.entries.get(id);
    if (!item || item.key !== this.identity(item.run.report.dir)) throw changed();
    return item.run;
  }

  status(id: string) {
    return this.get(id).report;
  }

  repairInput(id: string) {
    const report = this.get(id).report;
    const origin = this.entries.get(id)?.origin;
    if (report.phase !== 'failed' || !report.endedAt)
      throw Error('请选择已结束且有失败项的验收报告。');
    return { report, origin };
  }

  shot(id: string, shot: string) {
    const bytes = this.get(id).shots.get(shot);
    if (!bytes) throw Error('截图已释放或不属于本次验收。');
    return new Uint8Array(bytes);
  }

  async control(id: string, command: CheckCommand) {
    const run = this.get(id);
    await run.control(command);
    return run.report;
  }

  forget(dir?: string) {
    for (const [id, { run }] of this.entries) {
      if (dir && run.report.dir !== dir) continue;
      run.stop();
      run.shots.clear();
      this.entries.delete(id);
    }
  }

  start(request: DesktopCheckRequest) {
    const { dir, runId, runtimeId, capture } = request;
    const key = this.identity(dir);
    const steps = desktopPlan.parse(request.steps);
    const owner = this.host();
    if (!owner || owner.isDestroyed() || !owner.isVisible() || owner.isMinimized()) throw changed();
    const target = this.trials.desktopTarget(runtimeId, { dir, runId });
    for (const entry of this.entries.values()) {
      if (entry.run.active && entry.key === key) throw Error('本项目已有桌面验收，请先停止。');
    }

    // Keep only the most recent evidence per project. Plans, never screenshots,
    // may be saved explicitly. A reload cannot silently restart an old action.
    for (const [id, entry] of this.entries) {
      if (entry.run.active) continue;
      if (entry.key === key) entry.run.shots.clear();
      if (this.entries.size >= 16) this.entries.delete(id);
    }
    const run = new DesktopRun({ dir, runId, runtimeId, capture, steps }, target);
    this.entries.set(run.report.id, { key, run, origin: target.origin });
    target.signal.addEventListener('abort', () => run.shots.clear(), { once: true });
    void run.start(async (signal) => {
      const answer = await dialog.showMessageBox(owner, {
        type: 'warning',
        message: tr("允许验收本次试运行的应用窗口？"),
        detail: [
          dir,
          runId ? tr("待审阅版本的临时副本 · ") + runId : tr("当前项目"),
          steps.map((step, index) => index + 1 + '. ' + describeStep(step)).join('\n'),
          tr("仅检查此应用中的已识别控件。操作可能触发应用自己的代码，请只在可信测试环境中继续。遇到登录或敏感操作时请手动接管。"),
          capture ? tr("允许截取本次应用窗口。截图可能包含私人内容，保留在本次会话内，反馈前需另行选附。") : tr("本次不截图。"),
          tr("不会调用模型或自动发送报告。"),
        ].join('\n\n'),
        signal,
        buttons: [tr("取消"), tr("确认本次验收")],
        defaultId: 0,
        cancelId: 0,
      });
      return (
        !signal.aborted &&
        answer.response === 1 &&
        this.host() === owner &&
        !owner.isDestroyed() &&
        owner.isVisible() &&
        !owner.isMinimized() &&
        this.identity(dir) === key
      );
    });
    return run.report;
  }
}
