import { tr } from '../i18n/index.js';
import { useEffect, useState } from 'react';
import type { ReviewRecovery } from '../../../src/core/review';

const checking: ReviewRecovery = { get reason() { return tr("正在核对采纳记录…"); }, actions: [] };
const unknown: ReviewRecovery = { get reason() { return tr("无法核对写入结果。请检查项目目录和任务记录后重试。"); }, actions: [] };

// A failed result write can leave the last saved report behind the actual project files.
export function useReviewRecovery(id: string | undefined, active: boolean) {
  const [version, setVersion] = useState(0);
  const [last, setLast] = useState<{ id: string; version: number; value?: ReviewRecovery }>();
  const read = window.agentHub?.reviewRecovery;
  useEffect(() => {
    if (!id || !active || !read) return;
    let stale = false;
    void read(id)
      .catch(() => unknown)
      .then((value) => {
        if (!stale) setLast({ id, version, value });
      });
    return () => {
      stale = true;
    };
  }, [id, read, active, version]);
  const recovery =
    !id || !active || !read ? undefined : last?.id === id && last.version === version ? last.value : checking;
  return { recovery, recheck: () => setVersion((v) => v + 1) };
}
