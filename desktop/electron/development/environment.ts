import { lstat, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import type { ProjectEnvironment } from '../../src/shared/development.js';
import type { NodeInfo } from '../../src/shared/types.js';
import { environment } from '../runtime/python/environment.js';
import { readEditorFile } from '../editor/index.js';

// Inspect manifests and ordinary installation locations, never run a package
// manager, the project's Python interpreter or any lifecycle scripts.
export async function projectEnvironment(root: string, node?: NodeInfo): Promise<ProjectEnvironment> {
  const info: ProjectEnvironment = { lockfiles: [] };
  if (node && node.source !== 'unavailable') {
    info.node = node.node;
    info.npm = node.npm;
  }
  const py = await environment(root, []).catch(() => undefined);
  if (py?.executable) info.python = py.label;
  const lockfiles = [
    'package-lock.json',
    'pnpm-lock.yaml',
    'yarn.lock',
    'bun.lock',
    'bun.lockb',
    'requirements.txt',
    'poetry.lock',
    'uv.lock',
    'pyproject.toml',
  ];
  for (const file of lockfiles) {
    if (
      await lstat(join(root, file)).then(
        (s) => s.isFile() && s.nlink === 1,
        () => false,
      )
    )
      info.lockfiles.push(file);
  }
  const pkg = await readEditorFile(root, 'package.json').catch(() => undefined);
  if (!pkg) return info;
  try {
    const data = JSON.parse(pkg.text);
    const all = Object.keys({ ...data.dependencies, ...data.devDependencies });
    const valid = all.filter((name) => name.length <= 168 && /^(?:@[\w-][\w.-]*\/)?[\w-][\w.-]*$/.test(name));
    const names = valid.slice(0, 256);
    const found = await Promise.all(
      names.map(async (name) => {
        const file = join(root, 'node_modules', name, 'package.json');
        try {
          // Links within this project (including pnpm's store) are fine for
          // presence only. No package contents are read or imported.
          const location = await realpath(file);
          if (!location.startsWith(join(root, 'node_modules') + (process.platform === 'win32' ? '\\' : '/')))
            return false;
          return (await lstat(location)).isFile();
        } catch {
          return false;
        }
      }),
    );
    const missing = names.filter((_, i) => !found[i]);
    info.packages = { found: names.length - missing.length, missing, partial: names.length !== all.length };
  } catch {
    /* An unreadable manifest must not be reported as a complete install. */
  }
  return info;
}
