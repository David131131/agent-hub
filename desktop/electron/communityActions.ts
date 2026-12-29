import { closeSync, fsyncSync, openSync, writeFileSync } from 'node:fs';
import { basename, isAbsolute } from 'node:path';
import type { CommunityLink } from '../src/shared/community.js';

const repo = 'https://github.com/David131131/agent-hub';
const destinations: Record<CommunityLink, string> = {
  repository: repo,
  bug: repo + '/issues/new?template=bug_report.yml',
  feature: repo + '/issues/new?template=feature_request.yml',
  known: repo + '/blob/main/docs/BETA_2.md',
  security: repo + '/blob/main/SECURITY.md',
};

// This function cannot receive a report, account, return URL or project name.
export function communityURL(link: CommunityLink): string {
  if (!Object.hasOwn(destinations, link)) throw Error('无效的社区链接。');
  return destinations[link];
}

export async function saveFeedback(
  text: string, pick: () => Promise<string | undefined>, current: () => boolean,
): Promise<boolean> {
  if (!text.trim() || text.length > 16_000 || text.includes('\0') || !current()) return false;
  try {
    const path = await pick();
    if (!path || !current()) return false;
    // Only write the actual selection. A new, local plain-text file is the only
    // supported destination. Do not overwrite an existing file or follow a link.
    if (!isAbsolute(path) || !/^.+\.txt$/i.test(basename(path)) ||
        /[\u0000-\u001f]/.test(path) || (process.platform === 'win32' &&
        (!/^[A-Za-z]:\\/.test(path) || path.slice(2).includes(':') ||
         /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i.test(basename(path))))) throw Error();
    const fd = openSync(path, 'wx', 0o600);
    try {
      writeFileSync(fd, text, 'utf8');
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    return true;
  } catch {
    throw Error('无法保存反馈摘要，请选择新的文本文件。');
  }
}
