import { dialog, type BrowserWindow } from 'electron';
import { CorruptWorkspaceError, pendingProjectData } from './workspaces.js';
import type { ProjectSessions } from './sessions.js';

export async function offerMigration(win: BrowserWindow, dir: string) {
  const data = pendingProjectData(dir);
  if (!data) return;
  const { response } = await dialog.showMessageBox(win, {
    type: 'question',
    message: '要找回这个项目的旧版资料吗？',
    detail: [
      dir,
      data.kinds.join('、'),
      '请核对目录。导入后，团队可在对话中使用这些资料。选择单独开始会保留原文件，但旧预算与仅本地模式不会自动生效。旧版执行配置需要重新确认。',
    ].join('\n\n'),
    buttons: ['取消', '单独开始', '导入旧资料'],
    defaultId: 0,
    cancelId: 0,
  });
  if (win.isDestroyed() || ![1, 2].includes(response)) throw Error('已取消打开项目。');
  data.decide(response === 2 ? 'import' : 'fresh');
}

export async function openWithRecovery(win: BrowserWindow, sessions: ProjectSessions, dir: string) {
  try {
    return await sessions.open(dir);
  } catch (error) {
    if (!(error instanceof CorruptWorkspaceError)) throw error;
    const { response } = await dialog.showMessageBox(win, {
      type: 'warning',
      message: '对话记录无法读取，原文件已保留',
      detail: [
        dir,
        error.path,
        error.canRestore ? '可从上一次正常保存的记录恢复，或另开对话。' : '可以另开一段对话，稍后手动检查原文件。',
      ].join('\n\n'),
      buttons: error.canRestore ? ['取消', '另开对话', '恢复备份'] : ['取消', '另开对话'],
      defaultId: 0,
      cancelId: 0,
    });
    if (win.isDestroyed() || ![1, 2].includes(response)) throw Error('未修改对话记录。');
    sessions.assertFree(dir);
    error.recover(response === 2 ? 'restore' : 'new');
    return sessions.open(dir);
  }
}
