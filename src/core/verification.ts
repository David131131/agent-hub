import { createHash } from 'node:crypto';
import { stripVTControlCharacters } from 'node:util';
import type { WorkerPolicy } from './permissions.js';
import { checkEnvironment } from './checkEnvironment.js';
import { existsSync, lstatSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { cp, mkdtemp, rm, symlink } from 'node:fs/promises';
import { basename, dirname, join, relative, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { smoke } from './smoke.js';
import { runCommand } from './exec.js';
import { canonicalPath } from './windowsPaths.js';
import { SiteCache, staticSite } from './verification914/site.js';
export { verificationFeedback } from './verification914/feedback.js';
import type { HubConfig } from './config.js';
import type { AgentId } from './types.js';

export type Check = {
  name: string;
  state: 'passed' | 'failed' | 'existing' | 'skipped';
  detail?: string;
  durationMs?: number;
};
export interface Verification {
  status: 'passed' | 'failed' | 'unverified' | 'cancelled';
  baseline: Check[];
  checks: Check[];
  repairs: { agent: AgentId; errors: string[]; error?: string }[];
  files: string[];
  added?: number;
  removed?: number;
}
export interface CheckCommand {
  name: string;
  argv: string[];
  smokeEntry?: string;
}
type Settings = HubConfig['verification'];
export const skippedDirs: ReadonlySet<string> = new Set([
  '.git',
  'node_modules',
  '.venv',
  'venv',
  'dist',
  'target',
  '.build',
  '.next',
  '__pycache__',
  '.cache',
  'coverage',
]);

function manifest(dir: string) {
  try {
    const json = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    return json?.scripts ?? {};
  } catch {
    return {};
  }
}

// In a macOS worker sandbox a GUI launch can abort before the app even reaches JS.
// Match direct Electron launches, not electron-builder or the Node-only Electron runtime.
export function electronGuiScripts(dir: string, platform = process.platform) {
  if (platform !== 'darwin') return [];
  return Object.entries(manifest(dir))
    .filter(
      ([key, cmd]) =>
        /^[\w:.-]+$/.test(key) &&
        typeof cmd === 'string' &&
        !/\bELECTRON_RUN_AS_NODE=1\b/.test(cmd) &&
        /(?:^|[;&|])\s*(?:cross-env\s+)?(?:\w+=\S+\s+)*(?:[.\w/-]*\/)?electron\s+(?:\.|[.\w/-]+\.[cm]?js\b|--(?:smoke|mobile)-test\b)/.test(
          cmd.trim(),
        ),
    )
    .map(([key]) => key)
    .slice(0, 20);
}

export function discoverChecks(dir: string, settings: Settings, options?: { extendedTests: boolean }): CheckCommand[] {
  if (!settings.enabled) return [];
  const commands: CheckCommand[] = [];
  const has = (file: string) => existsSync(join(dir, file));
  const add = (...argv: string[]) => commands.push({ argv, name: argv.join(' ') });
  if (has('package.json')) {
    const scripts = manifest(dir);
    const pm = has('pnpm-lock.yaml') ? 'pnpm' : has('yarn.lock') ? 'yarn' : has('bun.lock') ? 'bun' : 'npm';
    for (const key of ['typecheck', 'test', 'build']) {
      if (typeof scripts[key] === 'string' && scripts[key].trim() && !/no test specified/i.test(scripts[key])) {
        if (options?.extendedTests && key === 'test' && pm === 'npm' && /^vitest\s+run$/.test(scripts[key].trim())) {
          add(pm, 'run', key, '--', '--testTimeout=60000');
        } else add(pm, 'run', key);
      }
    }
    if (typeof scripts['test:smoke'] === 'string') add(pm, 'run', 'test:smoke');
    else if (typeof scripts.start === 'string') {
      const entry = /^node\s+([\w./-]+\.[cm]?js)$/.exec(scripts.start.trim())?.[1];
      if (entry && !entry.startsWith('/') && !entry.includes('..')) {
        add('node', '--check', entry);
        if (has(entry) && lstatSync(join(dir, entry)).isFile()) {
          const source = readFileSync(join(dir, entry), 'utf8');
          if (
            source.includes('process.env.PORT') &&
            source.includes('process.env.HOST') &&
            /\.listen\s*\(/.test(source)
          ) {
            commands.push({ name: 'HTTP 启动检查 · node ' + entry, argv: ['node', entry], smokeEntry: entry });
          }
        }
      }
    }
  }
  const names = readdirSync(dir);
  if (has('pyproject.toml') || has('requirements.txt') || has('setup.py') || names.some((n) => n.endsWith('.py'))) {
    add('python3', '-m', 'compileall', '-q', '.');
    if (has('tests') || has('pytest.ini') || names.some((n) => /^test_.*\.py$/.test(n)))
      add('python3', '-m', 'pytest', '-q');
  }
  if (has('Cargo.toml')) {
    add('cargo', 'check');
    add('cargo', 'test');
  }
  if (has('Package.swift')) {
    add('swift', 'build');
    if (has('Tests')) add('swift', 'test');
  }
  for (const argv of settings.commands) add(...argv);
  return commands;
}

function relativeFiles(dir: string, base = dir): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (skippedDirs.has(e.name)) return [];
    const path = join(dir, e.name);
    return e.isDirectory() ? relativeFiles(path, base) : e.isFile() || e.isSymbolicLink() ? [relative(base, path).split(sep).join('/')] : [];
  });
}

// In-place tasks can edit files which were dirty before the run, including outside git.
export function snapshot(dir: string) {
  return new Map(
    relativeFiles(dir).map((file) => {
      const st = lstatSync(join(dir, file), { bigint: true });
      return [file, `${st.ctimeNs}:${st.size}`];
    }),
  );
}
export function changes(dir: string, before: Map<string, string>) {
  const after = snapshot(dir);
  return [...new Set([...before.keys(), ...after.keys()])].filter((f) => before.get(f) !== after.get(f));
}

// Per run, shared by worktrees and repairs. Only pure checks of identical bytes
// at the same relative path qualify. Never cache project commands or HTML assets.
export class FileChecks {
  private readonly passed = new Map<string, string>();
  readonly site = new SiteCache();
  hits = 0;

  alreadyPassed(file: string, digest: string) {
    if (this.passed.get(file) !== digest) return false;
    this.hits++;
    return true;
  }

  remember(file: string, digest: string) {
    if (this.passed.size < 512) this.passed.set(file, digest);
  }
}

function inspectFiles(dir: string, files: string[], cache?: FileChecks): Check {
  const hitsBefore = cache?.hits ?? 0;
  const problems: string[] = [];
  const root = canonicalPath(dir);
  for (const file of files) {
    if (file.includes('\\') || file.includes('\0') || file.split('/').some(part => !part || part === '..')) continue;
    const path = join(root, file);
    if (!existsSync(path) || !lstatSync(path).isFile()) continue; // valid deletions
    if (!/\.(?:md|txt|html?|json|[cm]?[jt]sx?|py|rs|swift|css)$/i.test(file)) continue;
    if (canonicalPath(path) !== path || statSync(path).size > 4_000_000) continue;
    const bytes = readFileSync(path);
    const digest = cache && !/\.html?$/i.test(file) && file.length <= 512
      ? createHash('sha256').update(bytes).digest('hex') : undefined;
    if (digest && cache?.alreadyPassed(file, digest)) continue;
    const before = problems.length;
    const text = bytes.toString('utf8');
    if (/^<<<<<<< .*\r?\n[\s\S]*^=======\r?\n[\s\S]*^>>>>>>> /m.test(text)) problems.push(file + ' 存在冲突标记');
    if (/\.(?:md|txt|html?)$/i.test(file) && !text.trim()) problems.push(file + ' 内容为空');
    if (file.endsWith('.json') && !/(?:tsconfig|jsconfig|\.vscode)/.test(file)) {
      try {
        JSON.parse(text);
      } catch {
        problems.push(file + ' JSON 格式无效');
      }
    }
    if (digest && problems.length === before) cache?.remember(file, digest);
  }
  return {
    name: '文件完整性',
    state: problems.length ? 'failed' : 'passed',
    detail: problems.slice(0, 8).join('\n') || '检查改动清单 · ' + files.length + ' 个文件' +
      (cache && cache.hits > hitsBefore ? ' · 同路径同内容复用 ' + (cache.hits - hitsBefore) + ' 项' : ''),
  };
}

export function taskCheck(dir: string, files: string[], cache?: FileChecks): Check {
  if (!files.length) return { name: '任务产物', state: 'failed', detail: '未检测到文件改动，无法确认任务已保存' };
  const integrity = inspectFiles(dir, files, cache);
  const site = staticSite(dir, files.filter(file => /\.html?$/i.test(file)), cache?.site);
  if (!site || site.state === 'passed') return integrity;
  if (integrity.state === 'failed') return { ...integrity, detail: integrity.detail + '\n' + site.detail };
  return { ...site, name: integrity.name };
}

// Run trusted project tools in a disposable copy. Never stage their build output.
// The copy shares installed packages, not working files or Git metadata. This is not a sandbox.
async function checkCopy(dir: string, original: string, target: string) {
  const links: [string, string][] = [];
  await cp(dir, target, {
    recursive: true,
    verbatimSymlinks: true,
    filter: (path) => {
      if (path === dir) return true;
      if (skippedDirs.has(basename(path)) || /^\.env($|\.)/.test(basename(path)) || path === target) return false;
      if (basename(path) === 'package.json') {
        const rel = relative(dir, dirname(path));
        const deps = join(original, rel, 'node_modules');
        if (existsSync(deps)) links.push([deps, join(target, rel, 'node_modules')]);
      }
      return true;
    },
  });
  for (const [src, dest] of links) await symlink(src, dest, process.platform === 'win32' ? 'junction' : 'dir');
}

/** Live hints only. Never include stdout, stderr or an estimated percentage. */
export interface CheckProgress {
  index: number;
  total: number;
  name: string;
  started?: number;
  lastOutput?: number;
}

async function runCheck(dir: string, command: CheckCommand, settings: Settings, signal?: AbortSignal,
  onOutput?: () => void): Promise<Check> {
  if (command.smokeEntry)
    return smoke(dir, command.smokeEntry, command.name, Math.min(settings.timeoutSeconds * 1000, 10000), signal);
  const [bin, ...args] = command.argv;
  const r = await runCommand(bin, args, {
    cwd: dir,
    signal,
    timeoutMs: settings.timeoutSeconds * 1000,
    maxOutputChars: 12000,
    onOutput,
    env: checkEnvironment(),
  });
  const output = [r.stdout, r.stderr].join('\n').replaceAll(dir, '.').trim().slice(-3000);
  const missing =
    /(?:^|\n)(?:(?:sh|bash): [^\n]+: (?:command )?not found|[^\n]*python[^\n]*: No module named pytest)\b/i.test(
      output,
    );
  const state =
    r.aborted || r.spawnError
      ? 'skipped'
      : r.timedOut
        ? 'failed'
        : r.exitCode === 0
          ? 'passed'
          : missing
            ? 'skipped'
            : 'failed';
  const detail = r.aborted ? '已取消' : r.timedOut ? '验收超时' : r.spawnError || output || 'exit ' + r.exitCode;
  // Warnings on stderr often bury a successful suite's counts. Extract only
  // bounded numeric summaries. The exit status above remains authoritative.
  const summary = state === 'passed' && command.argv[1] === 'run' && command.argv[2] === 'test'
    ? stripVTControlCharacters(r.stdout).split(/\r?\n/).map(line=>line.trim())
        .filter(line=>/^(Test Files|Tests)\s+\d+ passed(?:\s+\|\s+\d+ skipped)?\s+\(\d+\)$/.test(line)).slice(-2).join('\n')
    : '';
  return {
    name: command.name,
    durationMs: r.durationMs,
    state,
    detail: state === 'passed' ? (summary || detail.slice(-220)) : detail,
  };
}

export async function verify(opts: {
  batchChecks?: boolean;
  candidateHead?: string;
  dir: string;
  original: string;
  commands: CheckCommand[];
  permissions?: WorkerPolicy;
  settings: Settings;
  baseline?: Check[];
  files?: string[];
  fileChecks?: FileChecks;
  signal?: AbortSignal;
  progress: (message: string) => void;
  /** In-progress summary only. Command output belongs in the final, redacted report. */
  onProgress?: (value: CheckProgress | undefined) => void;
  onCheck?: (summary: Pick<Check, 'name' | 'state' | 'durationMs'>) => void;
}): Promise<Check[]> {
  const { dir, original, commands, settings, baseline, files, signal, progress } = opts;
  const checks: Check[] = [];
  function record(check: Check) {
    checks.push(check);
    if (!signal?.aborted) opts.onCheck?.({name: check.name, state: check.state, durationMs: check.durationMs});
  }
  if (!settings.enabled) {
    record({ name: '自动验收', state: 'skipped', detail: '已关闭' });
    return checks;
  }
  if (files) {
    record(inspectFiles(dir, files, opts.fileChecks));
  }
  const index = existsSync(join(dir, 'index.html'));
  const pages = new Set(files?.filter(file => /\.html?$/i.test(file)));
  if (index) pages.add('index.html');
  const entry = staticSite(dir, [...pages], opts.fileChecks?.site, signal);
  if (entry) {
    if (entry.state === 'failed' && baseline?.some((b) => b.name === entry.name && b.detail === entry.detail))
      entry.state = 'existing';
    record(entry);
  }
  if (commands.length && !signal?.aborted) {
    const temp = await mkdtemp(join(tmpdir(), 'agent-hub-verify-'));
    try {
      await checkCopy(dir, original, temp);
      // Only group one stage in one disposable directory. Keep the individual
      // path for custom commands and long lists. No cross-version command cache.
      const queued = commands.map(c => ({ ...c, argv: [...c.argv] }));
      const prefix = opts.candidateHead ? '候选 ' + opts.candidateHead.slice(0, 10) + ' · ' : '';
      let batch: boolean | undefined;
      const total = checks.length + queued.length;
      const approvedScripts = JSON.stringify(manifest(temp));
      if (opts.batchChecks && opts.permissions?.mode === 'ask' && queued.length > 1 &&
          queued.every(c => !c.smokeEntry && c.argv.length === 3 && /^(npm|pnpm|yarn)$/.test(c.argv[0]) &&
            c.argv[1] === 'run' && /^(typecheck|test|build)$/.test(c.argv[2]))) {
        const detail = queued.map(c => JSON.stringify(c.argv)).join('\n');
        if (detail.length <= 580) {
          let individual = false;
          opts.onProgress?.({ index: checks.length + 1, total, name: '本阶段检查' });
          const allowed = await opts.permissions.approve({
            kind: 'check', title: prefix + '验收 · ' + queued.length + ' 项检查', cwd: temp, detail,
            askSeparately: () => { individual = true; },
          }, signal);
          if (!individual) batch = allowed;
        }
      }
      for (const cmd of queued) {
        if (signal?.aborted) break;
        const title = (baseline ? '验收 · ' : '基线 · ') + cmd.name;
        const current = { index: checks.length + 1, total,
          name: /^(npm|pnpm|yarn|bun) run (typecheck|test|build|test:smoke)( -- --testTimeout=60000)?$/.test(cmd.name)
            ? cmd.name : '项目检查' };
        if (opts.permissions?.mode === 'ask') {
          const detail = cmd.smokeEntry || JSON.stringify(cmd.argv);
          if (batch && JSON.stringify(manifest(temp)) !== approvedScripts) batch = undefined;
          if (batch === undefined) opts.onProgress?.(current);
          const allowed = batch ?? await opts.permissions.approve({ kind: 'check', title: prefix + title, detail, cwd: temp }, signal);
          if (signal?.aborted) break;
          if (!allowed) {
            opts.onProgress?.(undefined);
            progress('已跳过 · ' + cmd.name);
            record({ name: cmd.name, state: 'skipped', detail: '你已拒绝运行这项检查' });
            continue;
          }
        }
        progress(title);
        const started = Date.now();
        opts.onProgress?.({ ...current, started });
        let lastOutput = 0;
        let published = 0;
        // Report the first activity promptly, then coalesce even very noisy test runners.
        const timer = opts.onProgress && setInterval(() => {
          if (lastOutput > published && !signal?.aborted) {
            published = lastOutput;
            opts.onProgress?.({ ...current, started, lastOutput });
          }
        }, 1500);
        let result: Check;
        try {
          result = await runCheck(temp, cmd, settings, signal, opts.onProgress && (() => {
            lastOutput = Date.now();
            if (!published && !signal?.aborted) {
              published = lastOutput;
              opts.onProgress?.({ ...current, started, lastOutput });
            }
          }));
        } finally {
          clearInterval(timer);
          opts.onProgress?.(undefined);
        }
        const prior = baseline?.find((b) => b.name === cmd.name);
        if (prior?.state === 'passed' && result.state === 'skipped' && !signal?.aborted) result.state = 'failed';
        if (
          prior?.state === 'failed' &&
          result.state === 'failed' &&
          result.detail !== '验收超时' &&
          prior.detail === result.detail &&
          !!result.detail &&
          !/^exit /.test(result.detail)
        )
          result.state = 'existing';
        record(result);
      }
    } finally {
      opts.onProgress?.(undefined);
      await rm(temp, { recursive: true, force: true });
    }
  }
  if (files && (checks.length === 1 || (entry && !index && !commands.length)))
    record({ name: '功能验收', state: 'skipped', detail: '没有可运行的项目检查，需人工核对完成标准' });
  return checks;
}

export function checkStatus(checks: Check[]): Verification['status'] {
  if (checks.some((c) => c.state === 'failed')) return 'failed';
  if (!checks.length || checks.some((c) => c.state !== 'passed')) return 'unverified';
  return 'passed';
}
