import type { Diagnostic } from './desktop.js';
import type { Language } from '../i18n/index.js';

// A deliberately small, local snapshot. Never expose the desktop status object,
// paths, account names, raw errors, messages, timestamps or command lines here.
export interface CommunityInfo {
  version: string;
  platform: 'darwin' | 'win32' | 'linux' | 'other';
  arch: 'arm64' | 'x64' | 'other';
  language: Language;
  channel: 'stable' | 'beta';
  diagnostics: Omit<Diagnostic, 'at'>[];
}

export const communityLinks = ['bug', 'feature', 'known', 'repository', 'security'] as const;
export type CommunityLink = (typeof communityLinks)[number];
export type CommunityGroup = 'index' | 'recovery' | 'trials' | 'cache' | 'history' | 'media' | 'logs' | 'workspaces';

export interface CommunityStorage {
  groups: {
    group: CommunityGroup;
    bytes: number;
    count: number;
    // An opaque, short-lived preview. Omitted for protected or unavailable data.
    token?: string;
    removableBytes?: number;
    removableCount?: number;
  }[];
  incomplete: boolean;
  busy: boolean;
  cancelled?: boolean;
  result?: { group: CommunityGroup; removed: number; bytes: number; skipped: number };
}
export type CommunityStorageAction =
  | { type: 'inspect' }
  | { type: 'clean'; token: string };

export interface CommunityClient {
  communityInfo?(): Promise<CommunityInfo>;
  communityStorage?(action: CommunityStorageAction): Promise<CommunityStorage>;
  communityOpen?(link: CommunityLink): Promise<void>;
  /** A user-edited local text file, only after the user chooses a destination. */
  communityExport?(text: string): Promise<boolean>;
}
