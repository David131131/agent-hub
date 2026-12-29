import { lstatSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmdirSync, rmSync, unlinkSync } from 'node:fs';
import { devNull } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { projectKey } from '../../../src/core/projectIdentity.js';
import { runCommand } from '../../../src/core/exec.js';
import { metadata } from '../../../src/core/hubTools/git.js';
import { executable } from '../../../src/core/hubTools/process.js';
import { saveEditorFile } from '../editor/index.js';
import { snapshot } from '../editor/content.js';
import { directory, identity, stamp, target } from '../editor/paths.js';
import { garden } from './template.js';

export class StarterError extends Error {
  constructor(readonly code: 'nested' | 'location' | 'create') {
    super(code);
  }
}

const present = (path: string) => !!lstatSync(path, { throwIfNoEntry: false });

function location(parent: string) {
  try {
    const root = directory(parent, '');
    for (let dir = root.full;; dir = dirname(dir)) {
      if (basename(dir).toLowerCase() === '.git' || present(join(dir, '.git')) ||
        ['HEAD', 'objects', 'refs'].every(name => present(join(dir, name)))) {
        throw new StarterError('nested');
      }
      if (dirname(dir) === dir) return root;
    }
  } catch (error) {
    if (error instanceof StarterError) throw error;
    throw new StarterError('location');
  }
}

function claim(parent: string) {
  for (let n = 1; n <= 1000; n++) {
    const dir = join(parent, 'Agent-Hub-Starter' + (n === 1 ? '' : '-' + n));
    try {
      mkdirSync(dir, { mode: 0o700 });
      return directory(dir, '');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  throw new StarterError('create');
}

// Prepare the initial commit privately. Missing or broken Git leaves a working
// HTML project, never a half-initialized .git picked up by the project switcher.
async function baseline(dir: string, names: string[], guard: (extra?: string) => void) {
  let exe: string;
  try {
    exe = executable(dirname(dir), 'git');
  } catch {
    return false;
  }
  if (process.platform === 'darwin' && exe === '/usr/bin/git') {
    // Apple's shim can show an installation prompt on a fresh Mac.
    const check = await runCommand('/usr/bin/xcode-select', ['-p'], { timeoutMs: 3000 });
    if (check.exitCode !== 0 || check.timedOut) return false;
  }
  guard();
  const dirKey = directory(dir, '').key;
  const temp = mkdtempSync(join(dir, '.starter-'));
  const key = directory(temp, '').key;
  const marker = join(temp, '.git');
  mkdirSync(marker, { mode: 0o700 });
  const repoId = identity(directory(marker, '').stats);
  const ownsRepo = () => identity(directory(marker, '').stats) === repoId;
  let config: string | undefined;
  const check = (init = false) => {
    guard(basename(temp));
    if (directory(temp, '').key !== key || !ownsRepo() || readdirSync(temp).length !== 1)
      throw new StarterError('create');
    if (init) {
      if (readdirSync(marker).length) throw new StarterError('create');
      return;
    }
    if (metadata(temp) !== marker) throw new StarterError('create');
    const current = stamp(lstatSync(join(marker, 'config'), { bigint: true }));
    if (config && config !== current) throw new StarterError('create');
    config = current;
  };
  const git = async (args: string[], init = false) => {
    check(init);
    const result = await runCommand(exe, [
      '--git-dir=' + (init ? '.git' : marker), '--work-tree=.',
      '-c', 'core.hooksPath=' + devNull, '-c', 'core.fsmonitor=false',
      '-c', 'user.name=Agent Hub', '-c', 'user.email=agent-hub@localhost', ...args,
    ], {
      cwd: init ? temp : dir, timeoutMs: 5000, maxOutputChars: 2048,
      env: {
        PATH: dirname(exe), SystemRoot: process.env.SystemRoot, HOME: temp,
        GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: '1', GIT_ATTR_NOSYSTEM: '1',
        GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: '', GIT_NO_LAZY_FETCH: '1',
      },
    });
    return result.exitCode === 0 && !result.timedOut && !result.aborted;
  };
  try {
    if (!await git(['init', '--template=', '-q', '-b', 'main'], true) ||
        !await git(['add', '--', ...names]) ||
        !await git(['commit', '--no-gpg-sign', '-qm', 'Start Focus Garden', '--only', '--', ...names])) return false;
    check();
    if (!present(join(marker, 'refs/heads/main'))) return false;
    renameSync(marker, join(dir, '.git'));
    return repoId;
  } finally {
    // Never remove an unrelated file or a replacement scratch directory.
    if (present(dir) && directory(dir, '').key === dirKey && present(temp) && directory(temp, '').key === key &&
        readdirSync(temp).every(name => name === '.git' && ownsRepo())) {
      rmSync(temp, { recursive: true, force: true });
    }
  }
}

export async function createStarter(parent: string, language: 'en' | 'zh', gitEnabled = true) {
  const root = location(parent);
  if (language !== 'en' && language !== 'zh') throw new StarterError('create');
  try {
    const { full: dir, key } = claim(root.full);
    const id = projectKey(dir);
    const files = garden(language);
    const revisions = new Map<string, string>();
    const guard = () => {
      if (directory(parent, '').key !== root.key || directory(dir, '').key !== key) throw new StarterError('location');
    };
    const validate = (extra?: string) => {
      guard();
      if (readdirSync(dir).some(name => name !== extra && !revisions.has(name))) throw new StarterError('create');
      for (const [path, revision] of revisions) {
        if (snapshot(dir, target(dir, path)).revision !== revision) throw new StarterError('create');
      }
    };
    try {
      // Reuse the editor's exclusive, flushed publication. The entry page goes last.
      for (const [path, text] of Object.entries(files)) {
        const file = await saveEditorFile(dir, { path, text, revision: null }, async () => guard());
        revisions.set(path, file.revision);
      }
    } catch (error) {
      guard();
      for (const [path, revision] of revisions) {
        if (snapshot(dir, target(dir, path)).revision === revision) unlinkSync(join(dir, path));
      }
      if (!readdirSync(dir).length) rmdirSync(dir);
      throw error;
    }
    const repoId = gitEnabled === true && await baseline(dir, Object.keys(files), validate);
    validate(repoId ? '.git' : undefined);
    if (location(parent).key !== root.key || projectKey(dir) !== id ||
      (repoId && identity(directory(join(dir, '.git'), '').stats) !== repoId)) throw new StarterError('location');
    return { dir, isGit: !!repoId, projectKey: id };
  } catch (error) {
    if (error instanceof StarterError) throw error;
    throw new StarterError('create');
  }
}
