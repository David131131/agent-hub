import type { ProjectEntry } from './types.js';

export type GitProbe =
  | { state:'ready'; version:string }
  | { state:'missing'|'tools'|'failed' };

export interface SetupCheck {
  git: GitProbe;
  // Installed bundles may have been launched directly from the download image.
  moveToApplications: boolean;
  storage: 'ready'|'restricted'|'unknown';
}

export type StarterReply =
  | { ok:true; project:ProjectEntry; isGit:boolean }
  | { ok:false; reason:'cancelled'|'busy'|'nested'|'location'|'create'|'register' };

export interface GettingStartedClient {
  setupCheck?(): Promise<SetupCheck>;
  gitInstructions?(): Promise<void>;
  // The main process owns the destination picker and the bundled template.
  createStarter?(): Promise<StarterReply>;
}
