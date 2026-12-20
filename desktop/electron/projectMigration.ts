import { createHash } from 'node:crypto';
import {
  cpSync, existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmdirSync, rmSync, statSync, unlinkSync,
} from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { z } from 'zod';
import { expandHome, hubHome } from '../../src/core/config.js';
import { atomicJson } from '../../src/core/configFiles.js';
import { assertProject, projectKey } from '../../src/core/projectIdentity.js';
import { canonicalPath } from '../../src/core/windowsPaths.js';

const hash = (path: string) => createHash('sha256').update(path).digest('hex');
const changed = () => new Error('项目资料已变化，已保留原文件。请检查后重新打开项目。');
const present = (path: string) => !!lstatSync(path, { throwIfNoEntry: false });
const ordinary = (info: ReturnType<typeof lstatSync>) =>
  !!info && (info.isDirectory() || (info.isFile() && Number(info.nlink) === 1));

// The journal contains only fixed slot numbers and hashes of file metadata.
// Use the fields preserved by a rename to distinguish our own published
// records from files a user created after the interruption.
const stepsSchema = z.array(z.object({
  slot: z.number().int().nonnegative(), stamp: z.string().regex(/^[0-9a-f]{64}$/),
}).strict()).min(1).max(7);
function stamp(path: string, nested = false): string {
  const info = lstatSync(path, { bigint: true });
  if (!info.isDirectory() && !(info.isFile() && info.nlink === 1n)) throw changed();
  const fields = [info.dev, info.ino, info.birthtimeNs, info.mtimeNs, info.size].join('/');
  if (!nested || !info.isDirectory()) return hash(fields);
  const children = readdirSync(path).sort().map((name) => [name, stamp(join(path, name), true)]);
  return hash(fields + JSON.stringify(children));
}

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
  // Slot numbers are stable across restarts. Append new categories at the end.
  const slots = [
    ['预算和工作模式', 'usage', hash(canonical), ''],
    ['团队', 'teams', hash(path), '.json'],
    ['备注', 'notes', hash(path), '.txt'],
    ['项目记忆', 'memory', hash(canonical + '\0' + stat.ino), '.json'],
    ['当前对话', 'workspaces', oldChat, '.json'],
    ['历史对话', 'workspaces', oldChat, '.chats'],
    ['附件', 'workspaces', oldChat, '.media'],
  ].map(([kind, folder, old, suffix], slot) => ({
    slot, kind,
    source: join(home, folder, old + suffix),
    target: join(home, folder, identity + suffix),
  }));
  const stage = join(home, '.project-import-' + identity);
  const journal = join(stage, 'manifest.json');
  const resuming = present(stage);
  const internal = (file: string) => canonicalPath(file) === join(canonicalPath(home), relative(home, file));
  function readSteps() {
    try {
      if (!lstatSync(stage).isDirectory() || !internal(stage)) throw changed();
      const info = lstatSync(journal);
      if (!info.isFile() || info.nlink !== 1 || info.size > 4096) throw changed();
      const steps = stepsSchema.parse(JSON.parse(readFileSync(journal, 'utf8')));
      if (steps.some((s) => s.slot >= slots.length) || new Set(steps.map((s) => s.slot)).size !== steps.length)
        throw changed();
      return steps;
    } catch {
      throw new Error('旧资料导入记录无法验证，原文件和暂存副本已保留。');
    }
  }
  const previous = resuming ? readSteps() : undefined;
  const data = previous ? previous.map((s) => slots[s.slot]) : slots.filter((item) => existsSync(item.source));
  if (!data.length) return;

  // An older record is positive evidence of another folder at the same path.
  // Decline to mix records if any part would predate this folder or replace new data.
  const eligible = () => data.every(({ source, target }) => {
    const info = lstatSync(source, { bigint: true, throwIfNoEntry: false });
    return !!info && !present(target) && info.birthtimeNs >= stat.birthtimeNs && info.mtimeNs >= stat.birthtimeNs &&
      (info.isDirectory() || (info.isFile() && info.nlink === 1n)) && internal(source);
  });
  if (!resuming && !eligible()) return;
  const sources = resuming ? [] : data.map((item) => stamp(item.source));
  function checkSources() {
    if (present(stage) || !eligible() || data.some((item, i) => stamp(item.source) !== sources[i])) throw changed();
  }

  function prepare() {
    const temp = mkdtempSync(join(home, '.project-import-tmp-'));
    try {
      const steps = data.map(({ source, slot }) => {
        const copy = join(temp, String(slot));
        cpSync(source, copy, {
          recursive: true,
          force: false,
          errorOnExist: true,
          filter(file) {
            if (!ordinary(lstatSync(file))) throw new Error('旧资料包含链接或特殊文件，已停止导入。');
            return true;
          },
        });
        return { slot, stamp: stamp(copy, true) };
      });
      atomicJson(join(temp, 'manifest.json'), steps);
      assertProject(path, identity);
      checkSources();
      renameSync(temp, stage);
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  }

  return {
    resuming,
    remaining: previous?.filter(({ slot }) => present(join(stage, String(slot)))).length ?? data.length,
    kinds: data.map((item) => item.kind),
    decide(choice: 'import' | 'fresh' | 'keep') {
      assertProject(path, identity);
      if (present(decision) || (present(dirname(decision)) && !internal(dirname(decision)))) throw changed();
      if (!resuming) checkSources();
      if ((choice === 'fresh' && !resuming) || (choice === 'keep' && resuming))
        return atomicJson(decision, { identity, choice });
      if (choice !== 'import') throw changed();
      if (!resuming) prepare();
      const steps = readSteps();
      if (previous && JSON.stringify(previous) !== JSON.stringify(steps)) throw changed();
      for (const step of steps) {
        const staged = join(stage, String(step.slot));
        const { target } = slots[step.slot];
        const waiting = present(staged);
        if (!internal(dirname(target)) || present(target) === waiting ||
            stamp(waiting ? staged : target, true) !== step.stamp) throw changed();
        if (waiting) {
          // A failure leaves the journal and all uncommitted categories in place.
          renameSync(staged, target);
        }
      }
      atomicJson(decision, { identity, choice });
      try {
        unlinkSync(journal);
        rmdirSync(stage);
      } catch {
        // The decision is durable. Never remove unexpected user files.
      }
    },
  };
}
