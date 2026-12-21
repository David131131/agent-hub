import type { PreviewSource } from './previews.js';
import type { CheckCommand, CheckPhase, StepState } from './checks.js';

export type DesktopAction = 'window' | 'tab' | 'expand' | 'scroll' | 'search' | 'assert';
// window is always first. One to eight steps total. No selectors, commands,
// coordinates or free-form input. Search always uses a non-sensitive test word.
export const DESKTOP_TEST_WORD = '测试';
export interface DesktopCase {
  action: DesktopAction;
  target?: string; // tab or expand only, exact visible label, 1–48 characters
  expected?: string; // visible text (1–80), required for search and assert
}
export interface DesktopStep extends DesktopCase {
  state: StepState;
  actual?: string;
  elapsedMs?: number;
  shot?: string;
}
export interface DesktopCheckRequest extends PreviewSource {
  runtimeId: string;
  steps: DesktopCase[];
  capture: boolean;
}
export interface DesktopCheck extends PreviewSource {
  id: string;
  runtimeId: string;
  phase: CheckPhase;
  startedAt: number;
  endedAt?: number;
  message: string;
  steps: DesktopStep[];
  capture: boolean;
}
export interface DesktopCheckClient {
  startDesktopCheck?(request: DesktopCheckRequest): Promise<DesktopCheck>;
  desktopCheckStatus?(id: string): Promise<DesktopCheck>;
  controlDesktopCheck?(id: string, command: CheckCommand): Promise<DesktopCheck>;
  desktopCheckShot?(id: string, shot: string): Promise<Uint8Array>;
  // Most recent first, this project across versions. No screenshots in history.
  desktopCheckHistory?(source: PreviewSource): Promise<DesktopCheck[]>;
  desktopCheckPlan?(source: PreviewSource, save?: DesktopCase[]): Promise<DesktopCase[]>;
}
