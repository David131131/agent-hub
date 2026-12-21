import type { DesktopCasesClient } from './desktopCases.js';
import type { RepairClient } from './repairs.js';
import type { DesktopCheckClient } from './desktopChecks.js';
import type { CheckClient } from './checks.js';
import type { PreviewSource, PreviewBounds } from './previews.js';
export type RuntimeKind =
  'vite' | 'next' | 'flask' | 'fastapi' | 'django' | 'streamlit' | 'gradio' | 'python' | 'electron' | 'node';
export interface RuntimeDetection {
  kind: RuntimeKind;
  title: string;
  entry: string;
  unavailable?: string;
  details?: string[];
  web: boolean;
  fingerprint: string;
}
export interface RuntimeRequest extends PreviewSource {
  desktop?: boolean; // opt into the private Electron check channel at launch
  kind: RuntimeKind;
  fingerprint: string;
}
export interface RuntimeStatus {
  window?: 'waiting' | 'ready' | 'manual';
  id: string;
  kind: RuntimeKind;
  phase: 'checking' | 'confirming' | 'starting' | 'running' | 'failed' | 'stopping' | 'stopped' | 'exited';
  logs: string[];
  error?: string;
  command?: string;
  port?: number;
  startedAt?: number;
  exitCode?: number;
  web: boolean;
  docsPath?: string;
}
export interface RuntimeClient extends CheckClient, DesktopCheckClient, RepairClient, DesktopCasesClient {
  onPageExit?(fn: (token: string, error: string) => void): () => void;
  detectRuntime?(source: PreviewSource): Promise<RuntimeDetection[]>;
  startRuntime?(request: RuntimeRequest): Promise<RuntimeStatus>;
  getRuntimeStatus?(id: string): Promise<RuntimeStatus>;
  stopRuntime?(id: string): Promise<void>;
  showRuntime?(id: string, token: string, bounds: PreviewBounds, docs?: boolean): Promise<void>;
  closePage?(token: string): Promise<void>;
  resizePage?(token: string, bounds: PreviewBounds): Promise<void>;
  capturePage?(token: string): Promise<Uint8Array>;
}
