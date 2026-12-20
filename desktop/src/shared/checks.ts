// Public desktop protocol. No URLs, selectors, code, raw console streams or file paths from the page.
import type { PreviewSource } from './previews.js';
export type Device = 'desktop' | 'tablet' | 'phone';
export type Scheme = 'light' | 'dark';
export type StepState = 'pending' | 'running' | 'passed' | 'failed' | 'skipped' | 'attention';
export type CheckPhase = 'confirming' | 'running' | 'paused' | 'manual' | 'passed' | 'failed' | 'stopped' | 'incomplete';
export type CheckCommand = 'pause' | 'takeover' | 'resume' | 'stop';
export interface BrowserStep {
  title: string;
  kind: 'page' | 'function' | 'visual' | 'model' | 'console' | 'network' | 'repair';
  state: StepState;
  detail?: string;
  device?: Device;
  scheme?: Scheme;
  shot?: string;
}
export interface BrowserCheck {
  id: string;
  phase: CheckPhase;
  startedAt: number;
  endedAt?: number;
  steps: BrowserStep[];
  message?: string;
  runId?: string;
  title: string;
  rounds: number;
}
export interface CheckRequest extends PreviewSource {
  token: string;
  devices: Device[];
  schemes: Scheme[];
  interact: boolean;
  vision: boolean;
  fullPage?: boolean;
  goal?: string;
}
export interface CheckClient {
  startBrowserCheck?(request: CheckRequest): Promise<BrowserCheck>;
  browserCheckStatus?(id: string): Promise<BrowserCheck>;
  controlBrowserCheck?(id: string, command: CheckCommand): Promise<BrowserCheck>;
  browserCheckShot?(id: string, shot: string): Promise<Uint8Array>;
  latestBrowserCheck?(source: PreviewSource): Promise<BrowserCheck | undefined>;
}
