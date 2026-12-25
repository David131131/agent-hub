import type { Device, Scheme } from '../../src/shared/checks.js';
export interface Control {
  id: number;
  role: string;
  name: string;
  type?: string;
  focused?: boolean;
  disabled?: boolean;
  sensitive?: boolean;
  checked?: boolean;
  expanded?: boolean;
  selected?: boolean;
  value?: string;
  href?: string;
}
export interface LayoutHint {
  element: 'button' | 'field' | 'link' | 'text' | 'control';
  x: number;
  y: number;
}
export interface Observation {
  text: string;
  title: string;
  controls: Control[];
  width: number;
  height: number;
  scrollTop?: number;
  scrollWidth: number;
  scrollHeight: number;
  brokenImages: number;
  clipped: number;
  covered: number;
  /** First visible example only. Never carry DOM labels, input values or selectors. */
  layoutHints?: Partial<Record<'covered' | 'clipped', LayoutHint>>;
  lowContrast: number;
  /** Visible non-text content like a canvas, image or video. */
  media: number;
  sensitive: boolean;
}
export type BrowserAction =
  | { type: 'click' | 'hover'; id: number }
  | { type: 'fill'; id: number; value: string }
  | { type: 'scroll'; y: number }
  | { type: 'drag'; id: number; to: number }
  | { type: 'press'; key: 'Tab' | 'Escape' | 'ArrowDown' | 'ArrowUp' };
export interface BrowserProbe {
  signal: AbortSignal;
  viewport(device: Device, scheme: Scheme): Promise<void>;
  observe(): Promise<Observation>;
  perform(action: BrowserAction): Promise<void>;
  capture(full?: boolean): Promise<Uint8Array>;
  issues(): { kind: 'console' | 'network'; detail: string }[];
  takeover?(manual: boolean): Promise<void>;
  dispose(): Promise<void>;
}
