import type { Artifact, ArtifactCollection, ArtifactQuery, ArtifactRef } from '../../src/shared/artifacts.js';
import type { ProjectPreview } from '../../src/shared/previews.js';
export interface SnapshotRequest {
  dir:string;
  runId:string;
  conversationId?:string;
}
export interface ArtifactService {
  list(query:ArtifactQuery):Promise<ArtifactCollection>;
  capture(request:SnapshotRequest):Promise<void>;
  read(item:ArtifactRef):Promise<ProjectPreview>;
  bytes(item:ArtifactRef):Promise<Uint8Array>;
  exportTo(items:ArtifactRef[], format:'file'|'zip'|'report', destination:string, query:ArtifactQuery):Promise<void>;
  reveal(item:ArtifactRef):Promise<string>;
}
export type { Artifact };
