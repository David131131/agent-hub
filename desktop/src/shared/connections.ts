import type { LocalServiceViewState, LocalProviderId } from './localModels.js';

export type ServiceSettings = { port: number; model?: string };
export type ApiForm = { url: string; model: string; key: string };
export type ConnectionSettings = Record<LocalProviderId, ServiceSettings> & { api?: Omit<ApiForm, 'key'> };
export type LocalAction =
  | { type: 'scan'; provider: LocalProviderId; port: number }
  | { type: 'test' | 'select'; provider: LocalProviderId; port: number; model: string }
  | { type: 'cancel'; provider: LocalProviderId };
export type LocalReply = Pick<LocalServiceViewState, 'status' | 'models' | 'feedback'>;
