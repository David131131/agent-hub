export const storageLabels = {
  logs: '任务日志',
  snapshots: '快照与工作目录',
  media: '附件与生成文件',
  chats: '对话与历史',
  records: '记忆、用量与运行记录',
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
