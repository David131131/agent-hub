import { tr } from '../i18n/index.js';
export const storageLabels = {
  get logs() { return tr("任务日志"); },
  get snapshots() { return tr("快照与工作目录"); },
  get media() { return tr("附件与生成文件"); },
  get chats() { return tr("对话与历史"); },
  get records() { return tr("记忆、用量与运行记录"); },
};
export type StorageGroup = keyof typeof storageLabels;
export type Retention = 7 | 30 | 90;
export interface StorageItem {
  id: string;
  group: 'logs' | 'snapshots' | 'media';
  name: string;
  size: number;
  modified: number;
}
export interface ProjectStorage {
  totals: Record<StorageGroup, number>;
  candidates: StorageItem[];
  incomplete: boolean;
}
export interface CleanupResult {
  moved: number;
  bytes: number;
  failed: number;
}
export function fileSize(bytes: number) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let n = bytes;
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return (i === 0 ? n : n.toFixed(1)) + ' ' + units[i];
}
