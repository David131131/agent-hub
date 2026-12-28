import { records } from './gitRecords.js';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync } from 'node:fs';
import { setImmediate } from 'node:timers/promises';
import { devNull, homedir } from 'node:os';
import { dirname, delimiter, join, resolve } from 'node:path';
import { metadata } from '../../../src/core/hubTools/git.js';
import { executable } from '../../../src/core/hubTools/process.js';
import { masked, sensitive } from '../../../src/core/hubTools/safety.js';
import { assertProject } from '../../../src/core/projectIdentity.js';
import { windows, system32 } from '../../../src/core/commands.js';
import type {
  ProjectScope,
  Repository,
  RepositoryCommand,
  RepositoryResponse,
  RevisionAction,
  WorkspaceChange,
} from '../../src/shared/development.js';
import { readEditorFile } from '../editor/index.js';
import { legalPart, target, stamp as fileStamp } from '../editor/paths.js';

type Failure = Extract<RepositoryResponse, { ok: false }>['reason'];
class GitIssue extends Error {
  constructor(readonly reason: Failure) {
    super(reason);
  }
}
function fail(reason: Failure): never {
  throw new GitIssue(reason);
}
export interface RepositoryHost {
  root: (dir: string) => string;
  lock: <T>(dir: string, run: () => Promise<T>) => Promise<T>;
  confirm: (root: string, repo: Repository, action: RevisionAction) => Promise<boolean>;
  blocked: () => boolean;
}
const sha = /^(?:[\da-f]{40}|[\da-f]{64})$/;
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const branchName = (value: string) =>
  value.length > 0 &&
  value.length <= 160 &&
  !/^(?:HEAD$|agent-hub(?:\/|$)|-|@|\.)|[\0-\x20\x7f~^:?*[\]\\\u202a-\u202e\u2066-\u2069]|\.\.|\/\/|\/\.|\.lock(?:\/|$)|[./]$/i.test(
    value,
  ) &&
  !sensitive(value);
const safeFile = (value: string) =>
  value.length <= 1024 && !value.includes('\\') && value.split('/').length <= 40 && value.split('/').every(legalPart);
function marker(root: string) {
  if (!existsSync(join(root, '.git'))) return fail('missing');
  try {
    return metadata(root);
  } catch {
    return fail('unsupported');
  }
}
const gid = (dir: string) => lstatSync(dir, { bigint: true });
const stamp = (file: string) => {
  const s = gid(file);
  return [s.dev, s.ino, s.birthtimeNs, s.mtimeNs, s.ctimeNs, s.size].join('.');
};

interface StatusCache {
  configuration?: string;
  keys?: string;
  history?: { head: string; log: string };
  files?: Map<string, { stamp: string; revision: string }>;
  previous?: { status: Repository; metadata: string };
  pending?: Promise<Repository>;
}
// Read-only acceleration. A write always obtains two fresh snapshots (before
// asking, then under the project lock), even if the preview is still current.
const recent = new Map<string, StatusCache>();
function forProject(key: string) {
  const cache = recent.get(key) ?? {};
  recent.delete(key);
  recent.set(key, cache);
  if (recent.size > 8) recent.delete(recent.keys().next().value!);
  return cache;
}
export function clearGitStatus() {
  recent.clear();
}

function repository(root: string, validate: () => void, hot?: StatusCache) {
  const dir = marker(root);
  const common = dir === join(root, '.git') ? dir : dirname(dirname(dir));
  const exe = executable(root, 'git');
  const base = [
    '--no-pager',
    '--no-replace-objects',
    '--literal-pathspecs',
    '--git-dir=' + dir,
    '--work-tree=' + root,
    '-c',
    'core.fsmonitor=false',
    '-c',
    'core.hooksPath=' + devNull,
    '-c',
    'core.untrackedCache=false',
    '-c',
    'submodule.recurse=false',
    '-c',
    'core.pager=cat',
    '-c',
    'maintenance.auto=false',
    '-c',
    'gc.auto=0',
    '-c',
    'diff.external=',
    '-c',
    'color.ui=false',
    '-c',
    'core.quotePath=false',
  ];
  // Never load a project shim, external diff, clean/smudge filter, editor,
  // prompt, hook or user alias. Respect signing/hooks by leaving such writes to Git.
  const env: NodeJS.ProcessEnv = {
    PATH: dirname(exe) + delimiter + (windows ? system32 : '/usr/bin:/bin'),
    HOME: homedir(),
    LC_ALL: 'C',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: devNull,
    GIT_TERMINAL_PROMPT: '0',
    GIT_ATTR_NOSYSTEM: '1',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_ALLOW_PROTOCOL: '',
    GIT_NO_LAZY_FETCH: '1',
    ...(windows ? { SystemRoot: process.env.SystemRoot, USERPROFILE: homedir(), TEMP: process.env.TEMP } : {}),
  };
  let configuration = '';
  function check() {
    validate();
    if (marker(root) !== dir || (configuration && configuration !== stamp(join(common, 'config')))) fail('stale');
  }
  async function git(args: string[], allow: number[] = [], global = false) {
    check();
    return new Promise<string>((done, reject) => {
      const child = execFile(
        exe,
        global ? args : [...base, ...args],
        {
          cwd: root,
          env: global ? { ...env, GIT_CONFIG_GLOBAL: undefined } : env,
          maxBuffer: 2 * 1024 * 1024,
          timeout: 20_000,
          windowsHide: true,
        },
        (error, out, err) => {
          if (!error) return done(out);
          if (allow.includes(Number(error.code))) return done('');
          const reason = /Author identity unknown|tell me who you are|unable to auto-detect/i.test(err)
            ? 'identity'
            : /would be overwritten|not uptodate|already checked out|index.lock/i.test(err)
              ? 'dirty'
              : 'failed';
          reject(new GitIssue(reason));
        },
      );
      child.stdin?.end();
    });
  }
  async function configure() {
    configuration = stamp(join(common, 'config'));
    const keys =
      hot?.configuration === configuration && hot.keys !== undefined
        ? hot.keys
        : await git(['config', '--local', '--no-includes', '--name-only', '--list', '-z']);
    check();
    if (
      keys
        .split('\0')
        .some((k) =>
          /^(?:filter\.|include(?:if)?\.|extensions\.(?:worktreeconfig|partialclone)|core\.worktree|core\.sshcommand|merge\..*\.driver|diff\..*\.(?:command|textconv)|remote\..*\.promisor)/i.test(
            k,
          ),
        )
    )
      fail('unsupported');
    if (hot) {
      hot.keys = keys;
      hot.configuration = configuration;
    }
    const hooks = join(common, 'hooks');
    const extra =
      keys
        .split('\0')
        .some((k) => /^(?:core\.hookspath|commit\.gpgsign|core\.sparsecheckout|core\.splitindex)$/i.test(k)) ||
      (existsSync(hooks) && readdirSync(hooks).some((name) => !name.endsWith('.sample'))) ||
      ['MERGE_HEAD', 'REVERT_HEAD', 'CHERRY_PICK_HEAD', 'rebase-merge', 'rebase-apply', 'index.lock', 'sequencer'].some(
        (name) => existsSync(join(dir, name)),
      );
    return !extra;
  }
  function metadataStamp() {
    const index = join(dir, 'index');
    return [dir, configuration, stamp(join(dir, 'HEAD')), existsSync(index) ? stamp(index) : 'empty'].join('\0');
  }
  async function read() {
    const writable = await configure();
    const before = metadataStamp();
    const stream = (args: string[], capacity = 0) => {
      check();
      return records(exe, [...base, ...args], root, env, capacity);
    };
    const [symbol, refRows, working, staged] = await Promise.all([
      git(['symbolic-ref', '--quiet', 'HEAD'], [1]),
      git(['for-each-ref', '--format=%(refname)%00%(objectname)', 'refs/heads']),
      stream(
        ['status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all', '--ignore-submodules=none'],
        512 * 1024,
      ),
      stream(['diff', '--cached', '--raw', '--no-renames', '--no-ext-diff', '--no-textconv', '--abbrev=64', '-z']),
    ]);
    const ref = symbol.trim();
    const refs = new Map<string, string>();
    for (const row of refRows.split('\n')) {
      const [full, id] = row.split('\0');
      if (full?.startsWith('refs/heads/') && sha.test(id)) refs.set(full.slice(11), id);
    }
    const name = ref.startsWith('refs/heads/') ? ref.slice(11) : '';
    const branch = branchName(name) ? name : undefined;
    const head = name ? refs.get(name) : (await git(['rev-parse', '--verify', 'HEAD'])).trim();
    if (head && !sha.test(head)) fail('unsupported');
    const history = head
      ? hot?.history?.head === head
        ? hot.history.log
        : await git(['log', '-25', '--no-show-signature', '--format=%H%x00%ct%x00%s', head, '--'])
      : '';
    if (hot && head) hot.history = { head, log: history };
    const commits = history.split('\n').flatMap((row) => {
      const [id, at, title] = row.split('\0');
      return sha.test(id) && Number.isFinite(+at)
        ? [{ id, at: Number(at) * 1000, title: masked(title || '').slice(0, 180) }]
        : [];
    });
    const changes: WorkspaceChange[] = [];
    let hidden = 0,
      hasMore = working.partial;
    const fingerprints = [ref, refRows, head || '', configuration, working.fingerprint, staged.fingerprint];
    const files: NonNullable<StatusCache['files']> = new Map();
    let total = 0;
    let tick = performance.now();
    for (const row of working.raw.split('\0')) {
      if (performance.now() - tick > 5) {
        await setImmediate();
        check();
        tick = performance.now();
      }
      if (!row) continue;
      if (changes.length >= 200) {
        hasMore = true;
        break;
      }
      const path = row.slice(3),
        status = row.slice(0, 2);
      if (row[2] !== ' ' || !safeFile(path)) {
        hidden++;
        continue;
      }
      // Never silently replace a partially staged version with the working copy.
      let selectable = /^(?:\?\?| [MD]|[MAD] )$/.test(status);
      if (!status.includes('D')) {
        try {
          const location = target(root, path);
          const size = Number(location.stats?.size ?? 0);
          if (!location.stats || size > 1048576 || (total += size) > 16 * 1048576) selectable = false;
          else {
            const stamp = location.parent.key + '/' + fileStamp(location.stats);
            const previous = hot?.files?.get(path);
            const revision =
              previous?.stamp === stamp ? previous.revision : (await readEditorFile(root, path)).revision;
            fingerprints.push(revision);
            files.set(path, { stamp, revision });
          }
        } catch {
          selectable = false;
        }
      }
      changes.push({ path, status, selectable });
    }
    check();
    if (before !== metadataStamp()) fail('stale');
    const branches = [...refs.keys()].filter(branchName).slice(0, 500);
    const status: Repository = {
      branch,
      head,
      revision: hash(JSON.stringify(fingerprints)),
      commits,
      branches,
      changes,
      hidden,
      hasMore,
      clean: working.empty,
      writable: writable && !!branch && !working.conflict,
    };
    if (hot) {
      hot.files = files;
      hot.previous = { status, metadata: before };
    }
    return { status, refs };
  }
  async function diff(repo: Repository, path: string): Promise<RepositoryResponse> {
    const entry = repo.changes.find((c) => c.path === path);
    if (!entry) return fail('invalid');
    let text = '';
    if (entry.status === '??' || !repo.head) {
      text = (await readEditorFile(root, path)).text
        .split('\n')
        .map((line) => '+' + line)
        .join('\n');
    } else {
      if (!entry.status.includes('D')) target(root, path);
      text = await git(['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', repo.head, '--', path]);
      if (!text && entry.status.trim())
        text = await git(['diff', '--cached', '--no-color', '--no-ext-diff', '--no-textconv', repo.head, '--', path]);
    }
    check();
    const safe = masked(text);
    return { ok: true, diff: safe.slice(0, 96 * 1024), truncated: safe.length > 96 * 1024 };
  }
  // Opening one patch does not need status/log for the entire repository.
  // Revalidate the configured Git directory, index, branch, exact commit and
  // the selected file on BOTH sides of the read. Never reuse patch contents.
  async function inspectPatch(revision: string, path: string) {
    const cached = hot?.previous;
    const pin = hot?.files?.get(path);
    if (!cached || cached.status.revision !== revision || !pin || !cached.status.head) return;
    await configure();
    const verify = async () => {
      check();
      if (metadataStamp() !== cached.metadata) fail('stale');
      try {
        if ((await readEditorFile(root, path)).revision !== pin.revision) fail('stale');
      } catch {
        fail('stale');
      }
    };
    await verify();
    const [out, current] = await Promise.all([diff(cached.status, path), git(['rev-parse', '--verify', 'HEAD'])]);
    if (current.trim() !== cached.status.head) fail('stale');
    await verify();
    return out;
  }
  async function author() {
    // Only read identity settings. Do not import global filters or helpers.
    const settings = await git(
      [
        'config',
        '--global',
        '--no-includes',
        '-z',
        '--get-regexp',
        '^(user\\.(name|email)|commit\\.gpgsign|core\\.hookspath)$',
      ],
      [1],
      true,
    );
    for (const item of settings.split('\0')) {
      const pos = item.indexOf('\n');
      if (pos < 0) continue;
      const key = item.slice(0, pos),
        value = item.slice(pos + 1);
      if (/^(?:commit\.gpgsign|core\.hookspath)$/i.test(key) && !/^(?:false|0|no)$/i.test(value)) fail('unsupported');
      if (
        /^user\.(?:name|email)$/.test(key) &&
        !/[\x00-\x1f]/.test(value) &&
        !(await git(['config', '--local', '--get', key], [1])).trim()
      )
        base.push('-c', key + '=' + value);
    }
  }
  async function prepare(repo: Repository, refs: Map<string, string>, action: RevisionAction) {
    if (!repo.writable) fail('unsupported');
    if (action.type === 'commit') {
      if (
        !action.paths.length ||
        new Set(action.paths).size !== action.paths.length ||
        !action.message.trim() ||
        sensitive(action.message) ||
        /[\0\r\n]/.test(action.message)
      )
        fail('invalid');
      const fresh: string[] = [];
      for (const path of action.paths) {
        const change = repo.changes.find((c) => c.path === path);
        if (!change?.selectable) fail('invalid');
        if (change.status === '??') fresh.push(path);
      }
      const attrs = await git(['check-attr', '-z', 'filter', '--', ...action.paths]);
      if (attrs.split('\0').some((a, i) => i % 3 === 2 && a !== 'unspecified' && a !== 'unset')) fail('unsupported');
      return async () => {
        await author();
        await git(['var', 'GIT_AUTHOR_IDENT']);
        if (fresh.length) await git(['add', '--intent-to-add', '--', ...fresh]);
        await git(['commit', '--only', '-m', action.message, '--', ...action.paths]);
      };
    }
    if (!repo.head) return fail('invalid');
    if (action.type === 'create') {
      if (!branchName(action.branch) || refs.has(action.branch)) fail('invalid');
      return () => git(['switch', '--no-overwrite-ignore', '-c', action.branch, repo.head!]);
    }
    if (!repo.clean) fail('dirty');
    if (action.type === 'revert') {
      const parents = (await git(['rev-list', '--parents', '-n', '1', repo.head])).trim().split(' ');
      if (parents.length !== 2 || !sha.test(parents[1])) fail('invalid');
      // Revert only the latest non-merge commit. Publish its parent's tree as
      // a new descendant. Fast-forward protects ignored and untracked files.
      const tree = (await git(['rev-parse', '--verify', parents[1] + '^{tree}'])).trim();
      if (!sha.test(tree)) fail('invalid');
      return async () => {
        await author();
        const id = (await git(['commit-tree', tree, '-p', repo.head!, '-m', 'Revert ' + repo.head])).trim();
        if (!sha.test(id)) fail('failed');
        await git(['merge', '--ff-only', '--no-overwrite-ignore', id]);
      };
    }
    if (!branchName(action.branch) || action.branch === repo.branch || !repo.branches.includes(action.branch))
      fail('invalid');
    const id = refs.get(action.branch);
    if (!id) return fail('invalid');
    if (action.type === 'switch') return () => git(['switch', '--no-guess', '--no-overwrite-ignore', action.branch]);
    const base = (await git(['merge-base', repo.head, id], [1])).trim();
    if (base !== repo.head || id === repo.head) fail('diverged');
    return () => git(['merge', '--ff-only', '--no-overwrite-ignore', id]);
  }
  return { read, diff, prepare, check, inspectPatch };
}

export async function projectRepository(
  host: RepositoryHost,
  source: ProjectScope,
  cmd: RepositoryCommand,
): Promise<RepositoryResponse> {
  try {
    const root = host.root(source.dir);
    function validate() {
      if (host.root(source.dir) !== root) fail('stale');
      try {
        assertProject(root, source.projectKey);
      } catch {
        fail('stale');
      }
    }
    validate();
    const readOnly = cmd.type === 'status' || cmd.type === 'diff';
    const hot = readOnly ? forProject(source.projectKey) : undefined;
    if (!readOnly) recent.delete(source.projectKey);
    const session = repository(root, validate, hot);
    if (cmd.type === 'status') {
      const cached = hot!;
      const current = (cached.pending ??= session.read().then((s) => s.status));
      try {
        const status = await current;
        validate();
        return { ok: true, status: structuredClone(status) };
      } finally {
        if (cached.pending === current) cached.pending = undefined;
      }
    }
    if (cmd.type === 'diff') {
      const preview = await session.inspectPatch(cmd.revision, cmd.path);
      if (preview) return preview;
    }
    const snapshot = await session.read();
    if (snapshot.status.revision !== cmd.revision) fail('stale');
    if (cmd.type === 'diff') return await session.diff(snapshot.status, cmd.path);
    if (host.blocked()) fail('busy');
    // Check eligibility before asking. The signed-off version is checked again
    // inside the same exclusive project lock used for delivery decisions.
    await session.prepare(snapshot.status, snapshot.refs, cmd);
    if (!(await host.confirm(root, snapshot.status, cmd))) fail('cancelled');
    try {
      return await host.lock<RepositoryResponse>(source.dir, async () => {
        try {
          if (host.blocked()) fail('busy');
          const fresh = await session.read();
          if (fresh.status.revision !== cmd.revision) fail('stale');
          const run = await session.prepare(fresh.status, fresh.refs, cmd);
          session.check();
          if (host.blocked()) fail('busy');
          await run();
          return { ok: true, status: (await session.read()).status };
        } catch (e) {
          return { ok: false, reason: e instanceof GitIssue ? e.reason : 'failed' };
        }
      });
    } catch {
      return fail('busy');
    }
  } catch (e) {
    return { ok: false, reason: e instanceof GitIssue ? e.reason : 'failed' };
  }
}
