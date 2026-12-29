import { tr } from '../i18n/index.js';
export type UpdateChannel = 'stable' | 'beta';
export type UpdateAction = 'useStable' | 'useBeta' | 'status' | 'check' | 'download' | 'cancel' | 'install' | 'releases';
export interface UpdateState {
  current: string;
  channel?: UpdateChannel;
  phase:
    'idle' | 'checking' | 'current' | 'available' | 'downloading' | 'verifying' | 'ready' | 'installing' | 'failed';
  latest?: string;
  checkedAt?: number;
  size?: number;
  received?: number;
  notes?: string;
  rollback?: boolean;
  error?: string;
  // Development builds and unsupported platforms can check releases but cannot replace themselves.
  manual?: string;
}
export function updateBlocker(
  busy: boolean,
  drafts: Record<string, string>,
  media: Record<string, { files: unknown[] }>,
  configDirty: boolean,
) {
  if (busy) return tr("还有任务在运行，请等所有项目空闲后再重启。");
  if (configDirty) return tr("配置尚未保存，请先保存或还原。");
  if (Object.values(drafts).some((s) => s.trim()) || Object.values(media).some((d) => d.files.length))
    return tr("对话中还有未发送的草稿或附件，请先发送或清空。");
  return '';
}
