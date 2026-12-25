import { tr } from './index.js';

// The workspace uses stable phase values for scheduling and recovery. Localize only
// when presenting them, including events received before a language change.
export function phaseLabelFor(phase?:string) {
  if (!phase) return '';
  const batch = /^执行第 (\d+)\/(\d+) 批任务$/.exec(phase);
  if (batch) return tr("执行第 {0}/{1} 批任务", batch[1], batch[2]);
  if (phase.startsWith('直接执行 · ')) return tr("直接执行 · ") + tr(phase.slice('直接执行 · '.length));
  return tr(phase);
}
