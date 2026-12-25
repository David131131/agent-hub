import type { SearchKind, SearchStatus, WorkspaceQuery } from '../../shared/workspaceSearch.js';

export const pageSize = 50;
export type TimeRange = '' | 'today' | 'week' | 'month';
export type Filters = { kind: SearchKind | ''; status: SearchStatus | ''; member: string; time: TimeRange };
export const emptyFilters: Filters = { kind: '', member: '', status: '', time: '' };

export function searchRequest(query: string, filters: Filters, offset: number, now = new Date()): WorkspaceQuery {
  const request: WorkspaceQuery = { query: query.trim(), offset };
  if (filters.kind) request.kind = filters.kind;
  if (filters.member) request.member = filters.member;
  if (filters.status) request.status = filters.status;
  if (filters.time) {
    const days = filters.time === 'today' ? 1 : filters.time === 'week' ? 7 : 30;
    // Calendar days respect local midnight and daylight saving changes.
    request.since = new Date(now.getFullYear(), now.getMonth(), now.getDate() - days + 1).getTime();
  }
  return request;
}

export function nextCursor(index: number, key: string, count: number) {
  if (!count) return 0;
  if (key === 'ArrowDown') return (index + 1) % count;
  if (key === 'ArrowUp') return (index + count - 1) % count;
  return Math.min(index, count - 1);
}
