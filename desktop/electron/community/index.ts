import { randomUUID } from 'node:crypto';
import type { CommunityInfo, CommunityStorage } from '../../src/shared/community.js';
import type { EditorIndex } from '../editor/background.js';
import { diagnostics } from './diagnostics.js';
import { inspectIndex, recoveryGroup, removeIndex, unchanged, type Manifest } from './indexCache.js';

type Options = {
  userData: string;
  index: Pick<EditorIndex, 'size' | 'clearCache'>;
  busy: () => boolean;
  info: () => CommunityInfo;
};
type Preview = { token: string; plan: Manifest; created: number; started: number };
const valid = ({ created, started }: Preview) => {
  const age = Date.now() - created;
  return age >= 0 && age < 120_000 && performance.now() - started < 120_000;
};

export function createCommunity({ userData, index, busy, info }: Options) {
  let cleaning = false;
  let preview: Preview | undefined;
  let generation = 0;
  function active() {
    try {
      return index.size !== 0 || busy() !== false;
    } catch {
      return true;
    }
  }
  async function storage(): Promise<CommunityStorage> {
    const request = ++generation;
    preview = undefined;
    const report: CommunityStorage = { groups: [], busy: cleaning || active(), incomplete: false };
    let plan: Manifest | undefined;
    try {
      plan = await inspectIndex(userData, report, () => request === generation && !cleaning);
    } catch {
      report.incomplete = true;
    }
    try {
      const recovery = recoveryGroup(userData);
      if (recovery) report.groups.push(recovery);
    } catch {
      report.incomplete = true;
    }
    report.busy ||= cleaning || active();
    const group = report.groups.find((g) => g.group === 'index');
    if (plan && group && !report.busy && request === generation) {
      if (!unchanged(userData, plan)) report.incomplete = true;
      else {
        preview = { token: randomUUID(), created: Date.now(), started: performance.now(), plan };
        group.token = preview.token;
        group.removableBytes = plan.bytes;
        group.removableCount = plan.files.length;
      }
    }
    return report;
  }
  async function clean(token: string, confirm: (bytes: number, count: number) => Promise<boolean>): Promise<CommunityStorage> {
    const current = preview;
    if (current && !valid(current)) preview = undefined;
    if (cleaning || !current || !preview || token !== current.token)
      throw Error('存储内容已变化，请刷新后重新选择。');
    // Consume once, including on cancellation, before entering a native dialog.
    preview = undefined;
    cleaning = true;
    const { plan } = current;
    const result = { group: 'index' as const, bytes: 0, removed: 0, skipped: plan.files.length };
    const ready = () => valid(current) && !active() && unchanged(userData, plan);
    let cancelled = false;
    try {
      if (ready()) {
        cancelled = (await confirm(plan.bytes, plan.files.length)) !== true;
        if (!cancelled && ready()) {
          await index.clearCache(() => {
            if (valid(current) && !active()) removeIndex(userData, plan, result);
          });
        }
      }
    } catch {
      // A failed approval or a competing cache operation grants no permission.
      // Never relay a filesystem or dialog error containing private paths.
    } finally {
      cleaning = false;
    }
    const report = await storage();
    if (!cancelled) report.result = result;
    return report;
  }
  return {
    storage,
    clean,
    diagnostics(): CommunityInfo {
      try {
        return diagnostics(info());
      } catch {
        throw Error('无法生成本机诊断。');
      }
    },
  };
}
