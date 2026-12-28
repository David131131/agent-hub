import type { EditorCommand, EditorResult, ContentResults } from '../../src/shared/editor.js';
import type { PerformanceMode } from '../../src/shared/scale.js';
import type { CacheLocation } from './cache.js';
export type Lookup = Extract<EditorCommand, { type: 'search' | 'list' }>;
export interface IndexStart {
  root: string;
  key: string;
  mode: PerformanceMode;
  cache?: CacheLocation;
}
export type IndexRequest =
  | { id: number; type: 'list' | 'search'; command: Lookup }
  | { type: 'cancel'; id: number }
  | { type: 'changed'; path?: string };
export type IndexReply = { id: number; result: EditorResult; bytes: number } | { id: number; progress: ContentResults };
