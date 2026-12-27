import type { Asset, Upload } from '../../../src/core/mediaTypes.js';

/** A small, project-bound handle. Never a path or a capability to read other files. */
export interface ReferencePin extends Asset {
  scope: 'project' | 'chat';
  conversationId?: string;
  revision: string;
}
export interface ReferenceItem extends ReferencePin {
  created: number;
  conversation?: string;
}
export type ReferenceCommand = { projectKey: string } & (
  | { type: 'list'; scope: 'project'|'chat'; query?: string; offset?: number }
  | { type: 'add'; files: Upload[] }
  | { type: 'read'; pin: ReferencePin }
  | { type: 'keep'; pin: ReferencePin }
  | { type: 'remove'; pin: ReferencePin }
);
export interface ReferenceResult {
  items: ReferenceItem[];
  bytes?: Uint8Array;
  next?: number;
  warning?: string;
}
export interface ReferenceClient {
  references?(dir: string, command: ReferenceCommand): Promise<ReferenceResult>;
}
