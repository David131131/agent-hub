import type { HubClient } from '../shared/client';

export function createIpcClient(): HubClient {
  const api = window.agentHub;
  if (!api) {
    throw new Error('Electron IPC bridge (window.agentHub) is not available.');
  }
  return api;
}
