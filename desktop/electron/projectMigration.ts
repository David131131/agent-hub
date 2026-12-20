import { createHash } from 'node:crypto';
import { cpSync, existsSync, lstatSync, mkdtempSync, renameSync, rmSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { expandHome, hubHome } from '../../src/core/config.js';
import { atomicJson } from '../../src/core/configFiles.js';
import { assertProject, projectKey } from '../../src/core/projectIdentity.js';
import { canonicalPath } from '../../src/core/windowsPaths.js';

const hash = (path: string) => createHash('sha256').update(path).digest('hex');

// Pre-identity versions keyed notes and teams by the supplied path, usage by the
// canonical path, and memory by path + inode. Never infer consent from any of them.
export function pendingProjectData(dir: string) {
  const path = resolve(expandHome(dir));
  const root = canonicalPath(path);
  const identity = projectKey(path);
  const stat = statSync(root, { bigint: true });
  const canonical = process.platform === 'win32' ? root.toLowerCase() : root;
  const home = hubHome();
  const decision = join(home, 'migrations', hash(canonical) + '.json');
  if (existsSync(decision)) return;
  const oldChat = createHash('sha1').update(path).digest('hex').slice(0, 16);
  const data = [
    ['预算和工作模式', 'usage', hash(canonical), ''],
    ['团队', 'teams', hash(path), '.json'],
    ['备注', 'notes', hash(path), '.txt'],
    ['项目记忆', 'memory', hash(canonical + '\0' + stat.ino), '.json'],
    ['当前对话', 'workspaces', oldChat, '.json'],
    ['历史对话', 'workspaces', oldChat, '.chats'],
    ['附件', 'workspaces', oldChat, '.media'],
  ].map(([kind, folder, old, suffix]) => ({
    kind,
    source: join(home, folder, old + suffix),
    target: join(home, folder, identity + suffix),
  })).filter((item) => existsSync(item.source));
  if (!data.length) return;

  // An older record is positive evidence of another folder at the same path.
  // Decline to mix records if any part would predate this folder or replace new data.
  const eligible = () => data.every(({ source, target }) => {
    const info = lstatSync(source, { bigint: true });
    return !existsSync(target) && info.mtimeNs >= stat.birthtimeNs && !info.isSymbolicLink() &&
      canonicalPath(source) === join(canonicalPath(home), relative(home, source));
  });
  if (!eligible()) return;
  return {
    kinds: data.map((item) => item.kind),
    decide(choice: 'import' | 'fresh') {
      assertProject(path, identity);
      if (existsSync(decision) || !eligible()) throw new Error('项目资料已变化，请重新打开项目。');
      if (choice === 'import') {
        // Finish copying before making any imported data visible. Keep all source
        // files in place, including an unreadable conversation needing recovery.
        const stage = mkdtempSync(join(home, '.project-import-'));
        try {
          const staged = data.map(({ source, target }, index) => {
            const pending = join(stage, String(index));
            cpSync(source, pending, {
              recursive: true,
              force: false,
              errorOnExist: true,
              filter(file) {
                const entry = lstatSync(file);
                if (!entry.isDirectory() && !(entry.isFile() && entry.nlink === 1))
                  throw new Error('旧资料包含链接或特殊文件，已停止导入。');
                return true;
              },
            });
            return { pending, target };
          });
          assertProject(path, identity);
          if (!eligible()) throw new Error('项目资料已变化，请重新打开项目。');
          for (const { pending, target } of staged) renameSync(pending, target);
        } finally {
          rmSync(stage, { recursive: true, force: true });
        }
      }
      atomicJson(decision, { identity, choice });
    },
  };
}
