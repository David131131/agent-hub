import type { HubClient } from '../shared/client';
import { createIpcClient } from './ipcClient';
import { createMockClient } from './mockClient';

let cached: HubClient | null = null;

export function getHubClient(): HubClient {
  if (!cached) {
    cached = window.agentHub ? createIpcClient() : createMockClient();
  }
  return cached;
}

export function isElectronRuntime(): boolean {
  return typeof window !== 'undefined' && !!window.agentHub;
}
