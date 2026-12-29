import type { HistoricalRun } from './types.js';

/** A damaged entry stays locatable, without passing invalid task data to the detail view. */
export interface HistoryRow extends HistoricalRun {
  hasSuccessor?: true;
  previousProject?: true;
  unreadable?: 'plan.json' | 'result.json' | 'checkpoint.json';
}
