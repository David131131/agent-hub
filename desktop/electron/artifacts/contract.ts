import type { Artifact, ArtifactCollection, ArtifactQuery, ArtifactRef } from '../../src/shared/artifacts.js';
import type { ProjectPreview } from '../../src/shared/previews.js';

export interface SnapshotRequest {
  dir: string;
  runId: string;
  conversationId?: string;
}

export interface SnapshotInfo {
  runId: string;
  created: number;
  size: number;
  count: number;
  pinned?: boolean;
}

export interface AdditionalFile {
  name: string;
  bytes: Uint8Array;
}

export interface ArtifactService {
  list(query: ArtifactQuery): Promise<ArtifactCollection>;
  capture(request: SnapshotRequest): Promise<void>;
  snapshots(dir: string): Promise<SnapshotInfo[]>;
  clearSnapshots(dir: string, runIds: string[]): Promise<void>;
  pinSnapshot(dir: string, runId: string, pinned: boolean): Promise<void>;
  read(item: ArtifactRef): Promise<ProjectPreview>;
  bytes(item: ArtifactRef): Promise<Uint8Array>;
  exportTo(
    items: ArtifactRef[],
    format: 'file' | 'zip' | 'report',
    destination: string,
    query: ArtifactQuery,
    extras?: AdditionalFile[],
  ): Promise<void>;
  reveal(item: ArtifactRef): Promise<string>;
}
export type { Artifact };
