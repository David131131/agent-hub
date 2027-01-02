import type { ProjectEntry } from './types.js';

export type GitProbe =
  | { state:'ready'; version:string }
  | { state:'missing'|'tools'|'failed'|'timeout' };

// On a cold Windows VM even --version can take several seconds. The guide
// also allows time for PATH lookup, IPC and, on macOS, the developer tools check.
export function setupTimeouts(windows: boolean) {
  const versionMs = windows ? 12_000 : 3_200;
  return {
    versionMs,
    starterStepMs: windows ? 15_000 : 5_000,
    environmentMs: versionMs * (windows ? 1 : 2) + 3_000,
  };
}

export interface SetupCheck {
  git: GitProbe;
  // Installed bundles may have been launched directly from the download image.
  moveToApplications: boolean;
  storage: 'ready'|'restricted'|'unknown';
}

export type StarterReply =
  | { ok:true; project:ProjectEntry; isGit:boolean; gitTimedOut?:true }
  | { ok:false; reason:'cancelled'|'busy'|'nested'|'location'|'create'|'register' };

export interface GettingStartedClient {
  setupCheck?(): Promise<SetupCheck>;
  gitInstructions?(): Promise<void>;
  // The main process owns the destination picker and the bundled template.
  createStarter?(): Promise<StarterReply>;
}
