import { createRequire } from 'node:module';
import * as native from 'node:fs/promises';
import { isAbsolute, join, parse, resolve } from 'node:path';
import type { CommunityStorage } from '../src/shared/community.js';

// Treat asar files as regular files. Nothing in these groups may be cleaned.
// The renderer gets totals only. Never open a workspace DB or load a project.
const fs: typeof native = process.versions.electron ? createRequire(import.meta.url)('original-fs').promises : native;
type Group = 'history' | 'cache' | 'media' | 'logs' | 'workspaces';
type Route = (name: string, directory: boolean) => Group | Route | undefined;
const workspaces: Route = (name, directory) => {
  if (!directory) return /^[a-f0-9]{64}\.json$/.test(name) ? 'history' : undefined;
  if (/^[a-f0-9]{64}\.media$/.test(name)) return 'media';
  if (/^[a-f0-9]{64}\.(?:chats|work-sessions|consultations)$/.test(name)) return 'history';
};
const artifacts: Route = (name, dir) => dir && /^[a-f0-9]{64}$/.test(name) ? 'media' : undefined;
const run = /^\d{8}-\d{6}-[a-f0-9]{4}$/;
const log: Route = (name, dir) => !dir && name.endsWith('.log') ? 'logs' : undefined;
const runs: Route = (name, dir) => dir && run.test(name) ? log : undefined;
const candidates: Route = (name, dir) => dir && run.test(name) ? 'workspaces' : undefined;
const copies: Route = (name, dir) => dir && /-[a-f0-9]{8}$/.test(name) ? candidates : undefined;

export async function inventory(userData: string, home: string, current = () => true) {
  const groups = new Map<Group, { group: Group; count: number; bytes: number }>();
  const deadline = performance.now() + 3000;
  let left = 20000;
  let incomplete = false;
  const budget = () => left > 0 && performance.now() < deadline && current();
  async function visit(path: string, route: Group | Route, depth = 0, device?: number) {
    if (!budget() || depth > 24) { incomplete = true; return; }
    try {
      const s = await fs.lstat(path);
      if (s.isSymbolicLink() || (device !== undefined && s.dev !== device)) { incomplete = true; return; }
      if (!s.isDirectory()) {
        if (typeof route !== 'string' || !s.isFile() || s.nlink !== 1) { incomplete = true; return; }
        const group = groups.get(route) ?? { group: route, bytes: 0, count: 0 };
        if (!Number.isSafeInteger(group.bytes + s.size) || s.size < 0) { incomplete = true; return; }
        group.count++;
        group.bytes += s.size;
        groups.set(route, group);
        return;
      }
      if ((await fs.realpath(path)) !== path) { incomplete = true; return; }
      for await (const entry of await fs.opendir(path)) {
        if (!budget()) { incomplete = true; break; }
        left--;
        const next = typeof route === 'string' ? route : route(entry.name, entry.isDirectory());
        if (next) await visit(join(path, entry.name), next, depth + 1, s.dev);
      }
    } catch (error) {
      if (depth !== 0 || (error as NodeJS.ErrnoException).code !== 'ENOENT') incomplete = true;
    }
  }
  async function inspect(root: string, targets: [string, Group | Route][]) {
    try {
      if (!isAbsolute(root) || resolve(root) === parse(root).root || (await fs.realpath(root)) !== resolve(root)) {
        incomplete = true;
        return;
      }
      const base = await fs.lstat(root);
      if (!base.isDirectory() || base.isSymbolicLink()) { incomplete = true; return; }
      for (const [name, route] of targets) await visit(join(root, name), route, 0, base.dev);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') incomplete = true;
    }
  }
  // Fixed roots only. A large candidate checkout cannot starve chat totals.
  await inspect(userData, [['desktop-health.json', 'logs']]);
  await inspect(home, [['workspaces', workspaces], ['artifacts', artifacts], ['runs', runs]]);
  await inspect(userData, [['Cache', 'cache'], ['Code Cache', 'cache'], ['GPUCache', 'cache']]);
  await inspect(home, [['worktrees', copies]]);
  return { groups: [...groups.values()], incomplete } satisfies Pick<CommunityStorage, 'groups' | 'incomplete'>;
}
