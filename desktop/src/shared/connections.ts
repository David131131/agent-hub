import type { LocalServiceViewState, LocalProviderId } from './localModels.js';

export type ServiceSettings = { port: number; model?: string };
export type ApiForm = NonNullable<import('../../../src/core/connections.js').ApiChange>;
export type ConnectionSettings = ReturnType<typeof import('../../../src/core/connections.js').connectionSummary>;
export type LocalAction =
  | { type: 'scan'; provider: LocalProviderId; port: number }
  | { type: 'test' | 'select'; provider: LocalProviderId; port: number; model: string }
  | { type: 'cancel'; provider: LocalProviderId };
export type LocalReply = Pick<LocalServiceViewState, 'status' | 'models' | 'feedback'>;
