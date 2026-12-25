import { tr } from '../src/i18n/index.js';
import { dialog, type BrowserWindow } from 'electron';
import { CorruptWorkspaceError, pendingProjectData } from './workspaces.js';
import type { ProjectSessions } from './sessions.js';

export async function offerMigration(win: BrowserWindow, dir: string) {
  const data = pendingProjectData(dir);
  if (!data) return;
  const { response } = await dialog.showMessageBox(win, {
    type: 'question',
    message: data.resuming ? tr("上次导入没有完成，要继续吗？") : tr("要找回这个项目的旧版资料吗？"),
    detail: [
      dir,
      data.kinds.join('、'),
      data.resuming
        ? tr("原文件已保留，还有 {0} 类资料待导入。继续前会检查是否有新内容。选择保留现状会停止导入，请核对预算与仅本地模式。取消可稍后再决定。", data.remaining)
        : tr("请核对目录。导入后，团队可在对话中使用这些资料。选择单独开始会保留原文件，但旧预算与仅本地模式不会自动生效。旧版执行配置需要重新确认。"),
    ].join('\n\n'),
    buttons: data.resuming ? [tr("取消"), tr("保留现状"), tr("继续导入")] : [tr("取消"), tr("单独开始"), tr("导入旧资料")],
    defaultId: 0,
    cancelId: 0,
  });
  if (win.isDestroyed() || ![1, 2].includes(response)) throw Error('已取消打开项目。');
  try {
    data.decide(response === 2 ? 'import' : data.resuming ? 'keep' : 'fresh');
  } catch {
    throw new Error('旧版资料导入未完成。请核对资料和目录权限后重新打开项目，原文件已保留。');
  }
}

export async function openWithRecovery(win: BrowserWindow, sessions: ProjectSessions, dir: string) {
  try {
    return await sessions.open(dir);
  } catch (error) {
    if (!(error instanceof CorruptWorkspaceError)) throw error;
    const { response } = await dialog.showMessageBox(win, {
      type: 'warning',
      message: tr("对话记录无法读取，原文件已保留"),
      detail: [
        dir,
        error.path,
        error.canRestore ? tr("可从上一次正常保存的记录恢复，或另开对话。") : tr("可以另开一段对话，稍后手动检查原文件。"),
      ].join('\n\n'),
      buttons: error.canRestore ? [tr("取消"), tr("另开对话"), tr("恢复备份")] : [tr("取消"), tr("另开对话")],
      defaultId: 0,
      cancelId: 0,
    });
    if (win.isDestroyed() || ![1, 2].includes(response)) throw Error('未修改对话记录。');
    sessions.assertFree(dir);
    error.recover(response === 2 ? 'restore' : 'new');
    return sessions.open(dir);
  }
}
