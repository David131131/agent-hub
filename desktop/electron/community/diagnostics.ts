import type { CommunityInfo } from '../../src/shared/community.js';

type Event = CommunityInfo['diagnostics'][number];
const releases = /^\d{1,5}\.\d{1,5}\.\d{1,5}(?:-(?:beta|rc)\.\d{1,5})?$/;
const issues: Event['issue'][] = ['unexpected', 'renderer', 'memory', 'utility', 'main'];
const phases: Event['phase'][] = ['idle', 'thinking', 'meeting', 'running', 'reviewing', 'mixed'];

// Project every field even for persisted events. A future desktop status field
// must never become part of the text a user may decide to share.
export function diagnostics(input: CommunityInfo): CommunityInfo {
  const events: Event[] = [];
  if (Array.isArray(input.diagnostics)) {
    for (const row of input.diagnostics.slice(-12)) {
      if (!row) continue;
      const { issue, active, phase, code, uptimeMinutes } = row;
      if (!issues.includes(issue)) continue;
      const safe: Event = {
        issue,
        active: Number.isSafeInteger(active) && active >= 0 ? Math.min(active, 999) : 0,
      };
      if (phase && phases.includes(phase)) safe.phase = phase;
      if (code !== undefined && Number.isSafeInteger(code) && Math.abs(code) < 2 ** 32) safe.code = code;
      if (uptimeMinutes !== undefined && Number.isSafeInteger(uptimeMinutes) && uptimeMinutes >= 0 && uptimeMinutes <= 525600)
        safe.uptimeMinutes = uptimeMinutes;
      events.push(safe);
    }
  }
  const { version, platform, arch } = input;
  return {
    version: typeof version === 'string' && version.length <= 32 && releases.test(version) ? version : 'unknown',
    platform: platform === 'darwin' || platform === 'win32' || platform === 'linux' ? platform : 'other',
    arch: arch === 'arm64' || arch === 'x64' ? arch : 'other',
    language: input.language === 'zh-CN' ? 'zh-CN' : 'en',
    channel: input.channel === 'beta' ? 'beta' : 'stable',
    diagnostics: events,
  };
}
