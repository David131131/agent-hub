import { english } from './strings.js';

export type Language = 'en' | 'zh-CN';
export const defaultLanguage: Language = 'en';
export const languageOf = (value: unknown): Language => value === 'zh-CN' ? value : defaultLanguage;

// Strings in source are Simplified Chinese. Both desktop entry points select the
// user's language before rendering. Shared data and worker processes stay in source form.
let current: Language = 'zh-CN';
const subscribers = new Set<() => void>();
export const language = () => current;
export function subscribeLanguage(notify: () => void) {
  subscribers.add(notify);
  return () => { subscribers.delete(notify); };
}

export function setLanguage(value: Language) {
  if (typeof document !== 'undefined') document.documentElement.lang = value;
  if (value === current) return;
  current = value;
  for (const notify of subscribers) notify();
}

// Translate application-owned copy only. Substitutions are never looked up,
// even if a project name, file name or quoted message happens to match a key.
export function tr(source: string, ...values: unknown[]): string {
  const text = current === 'en' && Object.hasOwn(english, source) ? english[source] : source;
  return values.length ? text.replace(/\{(\d+)\}/g, (key, n) => +n < values.length ? String(values[+n]) : key) : text;
}
