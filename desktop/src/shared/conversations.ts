import { tr } from '../i18n/index.js';
import { sessionTitle } from './sessionTitle.js';
import type { ChatMessage, ConversationSummary, PersistedWorkspace } from './types.js';

/** Only the active conversation crosses IPC in full. The archive stays in the main process. */
export interface ConversationArchive {
  write(data: PersistedWorkspace): void;
  read(id: string): PersistedWorkspace;
  entries(excludeId: string): AsyncIterable<PersistedWorkspace>;
}

export function conversationTitle(chat: Pick<PersistedWorkspace, 'conversationTitle' | 'messages'>): string {
  const first = chat.messages.find((m) => m.role === 'user')?.content;
  return chat.conversationTitle || sessionTitle(first ?? '', 60) || tr("新对话");
}

export function searchableText(message: ChatMessage) {
  const plan = message.plan;
  return [
    message.content,
    message.assistance?.question,
    message.assistance?.decision,
    message.assistance?.result,
    message.artifact?.name,
    message.artifact?.source,
    ...(message.files?.map((f) => f.name) ?? []),
    plan?.goal,
    plan?.summary,
    ...(plan?.tasks.flatMap((t) => [t.title, t.instructions, t.acceptance]) ?? []),
    message.meeting?.goal,
    message.meeting?.summary,
    ...(message.meeting?.entries.map((e) => e.message) ?? []),
  ]
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function describeConversation(chat: PersistedWorkspace, query: string): ConversationSummary | undefined {
  if (!chat.conversationId) return;
  const title = conversationTitle(chat);
  const needle = query.trim().replace(/\s+/g, ' ').toLowerCase();
  let snippet = '';
  let matchId: string | undefined;
  for (let i = chat.messages.length - 1; i >= 0; i--) {
    const m = chat.messages[i];
    const text = searchableText(m);
    if (!text) continue;
    if (!snippet) snippet = text.slice(0, 120);
    if (!needle) break;
    const index = text.toLowerCase().indexOf(needle);
    if (index < 0) continue;
    const start = Math.max(0, index - 18);
    snippet = (start ? '…' : '') + text.slice(start, start + 120);
    matchId = m.id;
    break;
  }
  if (needle && !matchId && !title.toLowerCase().includes(needle)) return;
  return {
    id: chat.conversationId,
    title,
    snippet,
    matchId,
    updatedAt: chat.messages.at(-1)?.timestamp,
    count: chat.messages.length,
    pendingAssistance: chat.requests?.filter((r) => r.phase !== 'interrupted').length ?? 0,
    interruptedAssistance: chat.requests?.filter((r) => r.phase === 'interrupted').length ?? 0,
    pending: chat.messages.filter((m) => m.plan && (!m.planDecision || m.planDecision === 'pending')).length,
  };
}
