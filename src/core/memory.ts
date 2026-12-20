import { z } from 'zod';
import { containsSecret } from './assistance.js';

// Shared with the renderer so previews, the CLI and the desktop all use the same selection rules.
export const categories = { decision: '项目决策', preference: '工作偏好', fact: '项目事实', todo: '后续事项' };
export const memoryLimit = 400;
export const privateText = (s: string) =>
  containsSecret(s) ||
  /(?:\bbearer\s+\S{6,}|(?:secret|token|密钥|令牌|口令|私钥|凭据|cookie|密码|验证码)\s*(?:是|为|[:=：])\s*\S+|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b)/i.test(
    s,
  );
const text = z
  .string()
  .trim()
  .min(1)
  .max(memoryLimit)
  .refine((t) => !privateText(t));
const draft = z
  .object({
    category: z.enum(['decision', 'preference', 'fact', 'todo']),
    text,
    pinned: z.boolean(),
    enabled: z.boolean(),
  })
  .strict();
const id = z.string().uuid();
const entry = draft.extend({ id, updatedAt: z.number().int().nonnegative() }).strict();
export const memorySchema = z
  .object({
    enabled: z.boolean(),
    revision: z.number().int().nonnegative().safe(),
    items: z.array(entry).max(100),
  })
  .strict();
export const changeSchema = z
  .object({
    revision: z.number().int().nonnegative().safe(),
    action: z.discriminatedUnion('type', [
      z.object({ type: z.literal('toggle'), enabled: z.boolean() }).strict(),
      z.object({ type: z.literal('remove'), id }).strict(),
      z.object({ type: z.literal('save'), id: id.optional(), value: draft }).strict(),
    ]),
  })
  .strict();
export type MemoryItem = z.infer<typeof entry>;
export type MemoryDraft = z.infer<typeof draft>;
export type MemoryBook = z.infer<typeof memorySchema>;
export type MemoryChange = z.infer<typeof changeSchema>;

export const emptyBook = (): MemoryBook => ({ enabled: true, revision: 0, items: [] });
export function changeBook(current: MemoryBook, change: MemoryChange, newId: () => string): MemoryBook {
  const { action, revision } = changeSchema.parse(change);
  if (revision !== current.revision) throw Error('记忆已在别处更新，请刷新后重试。');
  const next = { ...current, revision: revision + 1 };
  if (action.type === 'toggle') return { ...next, enabled: action.enabled };
  if (action.id && !current.items.some((i) => i.id === action.id)) throw Error('这条记忆已被移除。');
  const items = current.items.filter((i) => i.id !== action.id);
  if (action.type === 'remove') return { ...next, items };
  if (items.length >= 100) throw Error('每个项目最多保存 100 条记忆，请先整理已有内容。');
  const key = (s: string) => s.normalize('NFKC').replace(/\s+/g, ' ').toLowerCase();
  if (items.some((i) => key(i.text) === key(action.value.text))) throw Error('这条内容已保存在项目记忆中。');
  return { ...next, items: [{ ...action.value, id: action.id ?? newId(), updatedAt: Date.now() }, ...items] };
}

function terms(input: string) {
  const words =
    input
      .toLowerCase()
      .slice(0, 2000)
      .match(/[a-z0-9_-]{2,}|[\p{Script=Han}]+/gu) ?? [];
  const terms = new Set<string>();
  for (const w of words) {
    if (/^[a-z0-9_-]/.test(w)) terms.add(w);
    else for (let j = 1; j < w.length; j++) terms.add(w.slice(j - 1, j + 1));
  }
  return terms;
}
export function selectMemory(book: MemoryBook, query = '', budget = 1200) {
  if (!book.enabled) return [];
  const keys = terms(query);
  const score = (s: string) => Array.from(terms(s)).filter((t) => keys.has(t)).length;
  const ranked = book.items
    .filter((i) => i.enabled)
    .map((item) => ({ item, score: score(item.text) }))
    .sort(
      (a, b) =>
        Number(b.item.pinned) - Number(a.item.pinned) || b.score - a.score || b.item.updatedAt - a.item.updatedAt,
    );
  const chosen: MemoryItem[] = [];
  for (const { item } of ranked) {
    const size = formatMemory(item).length + 1;
    if (size > budget) continue;
    chosen.push(item);
    budget -= size;
    if (chosen.length === 8) break;
  }
  return chosen;
}
export function formatMemory(item: MemoryItem) {
  return '· ' + categories[item.category] + ' ' + JSON.stringify(item.text.replace(/\s+/g, ' '));
}
