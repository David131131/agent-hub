import type { ChatMessage } from '../../shared/types.js';

// Only pair the two records emitted together by Workspace.executePlan. Keep raw
// indices for history paging, search, memory, copy and model context.
export function pairedReviews(messages: ChatMessage[], start: number, end: number, located?: string) {
  const counts = new Map<string, number>();
  const pairs = new Map<string, ChatMessage>();
  for (const m of messages) {
    if (m.runId && (m.delivery || m.role === 'review')) counts.set(m.runId, (counts.get(m.runId) ?? 0) + 1);
  }
  for (let i = start; i + 1 < end; i++) {
    const a = messages[i],
      b = messages[i + 1];
    if (
      a.role !== 'system' ||
      !a.delivery ||
      !a.runId ||
      counts.get(a.runId) !== 2 ||
      b.role !== 'review' ||
      b.runId !== a.runId ||
      b.delivery ||
      b.isError ||
      b.assistance ||
      b.artifact ||
      b.plan ||
      b.files?.length ||
      !b.content.trim() ||
      a.assistance ||
      a.isError ||
      b.id === located
    )
      continue;
    pairs.set(a.id, b);
  }
  return pairs;
}
