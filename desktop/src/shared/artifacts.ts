import type { AgentId, Delivery, HistoricalRun, Asset } from './types.js';
import type { ProjectPreview } from './previews.js';
import type { RuntimeClient } from './runtime.js';

export type ArtifactSource = 'before' | 'candidate' | 'current' | 'snapshot' | 'generated';
export type ArtifactType =
  'web' | 'app' | 'image' | 'video' | 'audio' | 'document' | 'table' | 'model' | 'code' | 'archive' | 'other';
export interface ArtifactQuery {
  dir: string;
  runId?: string; // omitted: browse current project
  conversationId?: string;
}
export interface ArtifactRef extends ArtifactQuery {
  source: ArtifactSource;
  name: string; // normalized relative path or display name for a generated asset
  assetId?: string;
  revision?: string;
}
export interface Artifact extends ArtifactRef {
  id: string;
  type: ArtifactType;
  mime?: string;
  availability: 'available' | 'missing' | 'changed' | 'limited';
  reason?: string;
  size?: number;
  modified?: number;
  change?: 'added' | 'modified' | 'deleted';
  agents?: AgentId[];
  taskIds?: string[];
}
export interface ArtifactCollection {
  items: Artifact[]; // one row per version
  warnings: string[];
  limited?: boolean;
  delivery?: Delivery;
  agents?: AgentId[];
  durationMs?: number;
  tokens?: number;
  conversationId?: string;
}
export interface ArtifactExportOptions extends ArtifactQuery {
  items: ArtifactRef[];
  format: 'file' | 'zip' | 'report' | 'reveal';
}
export interface ArtifactFeedbackDraft {
  item?: ArtifactRef;
  text: string;
  agent?: AgentId;
  attachment?: File;
  attachItem?: boolean;
}
export interface ArtifactClient extends RuntimeClient {
  listArtifacts?(query: ArtifactQuery): Promise<ArtifactCollection>;
  artifactAttachment?(item: ArtifactRef): Promise<Uint8Array>;
  getArtifact?(item: ArtifactRef): Promise<ProjectPreview>;
  exportArtifacts?(options: ArtifactExportOptions): Promise<boolean>;
}
export interface DeliverablesProps {
  dir: string;
  conversationId?: string;
  runs: HistoricalRun[];
  initialRunId?: string;
  initialArtifact?: ArtifactRef;
  assets: Asset[];
  agents: AgentId[];
  client: ArtifactClient;
  onFeedback: (draft: ArtifactFeedbackDraft) => Promise<void>;
  onPreview: (item?: ArtifactRef) => void;
  onReview: (runId: string) => void;
  onSelectRun?: (runId?: string) => void;
}
