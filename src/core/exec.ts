import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';
import { resolveCommand, windows, system32 } from './commands.js';

export function stopWindowsTree(child: ChildProcess) {
  if (!windows || !child.pid || child.exitCode !== null || child.signalCode !== null) return;
  const result = spawnSync(join(system32, 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], {
    windowsHide: true,
    timeout: 5000,
    stdio: 'ignore',
  });
  if (result.status !== 0) child.kill();
}

// Neither interactive installs nor agent subprocesses should inherit the hub's API credentials.
function commandEnvironment(source: NodeJS.ProcessEnv = process.env) {
  const env = { ...source };
  for (const name of Object.keys(env)) {
    if (/^AGENT_HUB_(?:[A-Z0-9]+_)?API_KEY$/i.test(name)) delete env[name];
  }
  return env;
}

const liveChildren = new Set<() => void>();
export function stopHubCommands() {
  for (const stop of liveChildren) stop();
}

export interface ExecOptions {
  cwd?: string;
  input?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  signal?: AbortSignal;
  maxOutputChars?: number;
  onProcess?: (event: 'spawn' | 'output') => void;
  onOutput?: (chunk: string, stream: 'stdout' | 'stderr') => void;
}

// Observe the actual child, including silent CLI startup and streams that
// adapters consume privately. Do not forward arguments, PID, paths or bytes.
export function observeProcess(child: ChildProcess, { onProcess, signal }: ExecOptions) {
  if (!onProcess) return;
  const report = (event: 'spawn' | 'output') => {
    if (signal?.aborted) return;
    try {
      onProcess(event);
    } catch {
      /* Telemetry must not affect the process or its protocol. */
    }
  };
  const output = () => report('output');
  child.once('spawn', () => report('spawn'));
  child.stdout?.on('data', output);
  child.stderr?.on('data', output);
}

export interface ExecResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  aborted: boolean;
  /** Set when the binary could not be started at all (e.g. not installed). */
  spawnError?: string;
  durationMs: number;
}

/**
 * Run a command without a shell and capture its output.
 * stdin is closed so CLIs that read stdin (claude -p does) never wait for input.
 */
export function runCommand(cmd: string, args: string[], opts: ExecOptions = {}): Promise<ExecResult> {
  const started = Date.now();
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let aborted = false;
    let settled = false;

    const group = !windows;
    const launch = () => {
      const command = resolveCommand(cmd, args, opts.env);
      return spawn(command.cmd, command.args, {
        detached: group,
        windowsHide: true,
        cwd: opts.cwd,
        env: commandEnvironment(opts.env),
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    };
    let child: ReturnType<typeof launch>;
    try {
      child = launch();
    } catch (err) {
      resolve({
        exitCode: null,
        spawnError: (err as Error).message,
        stdout,
        stderr,
        timedOut,
        aborted,
        durationMs: Date.now() - started,
      });
      return;
    }
    observeProcess(child, opts);
    child.stdin.on('error', () => {
      /* CLI may close stdin without reading it. */
    });
    child.stdin.end(opts.input);

    const finish = (r: Omit<ExecResult, 'stdout' | 'stderr' | 'durationMs' | 'timedOut' | 'aborted'>) => {
      if (settled) return;
      settled = true;
      liveChildren.delete(terminate);
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      resolve({ ...r, stdout, stderr, timedOut, aborted, durationMs: Date.now() - started });
    };

    const interrupt = (signal: NodeJS.Signals) => {
      if (settled || !child.pid) return;
      try {
        if (group) process.kill(-child.pid, signal);
        else stopWindowsTree(child);
      } catch {
        /* process already stopped */
      }
    };
    const terminate = () => interrupt('SIGKILL');
    liveChildren.add(terminate);
    const stop = () => {
      if (windows) return terminate();
      interrupt('SIGINT');
      setTimeout(() => interrupt('SIGTERM'), 2_000).unref();
      setTimeout(() => interrupt('SIGKILL'), 5_000).unref();
    };

    const timer = opts.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          stop();
        }, opts.timeoutMs)
      : undefined;

    const onAbort = () => {
      aborted = true;
      stop();
    };
    if (opts.signal) {
      if (opts.signal.aborted) onAbort();
      else opts.signal.addEventListener('abort', onAbort, { once: true });
    }

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d: string) => {
      stdout += d;
      if (opts.maxOutputChars) stdout = stdout.slice(-opts.maxOutputChars);
      opts.onOutput?.(d, 'stdout');
    });
    child.stderr.on('data', (d: string) => {
      stderr += d;
      if (opts.maxOutputChars) stderr = stderr.slice(-opts.maxOutputChars);
      opts.onOutput?.(d, 'stderr');
    });

    child.on('error', (err: NodeJS.ErrnoException) => {
      finish({
        exitCode: null,
        spawnError: err.code === 'ENOENT' ? `${cmd}: command not found` : err.message,
      });
    });
    child.on('close', (code) => finish({ exitCode: code }));
  });
}

/** Run a command attached to the user's terminal (for interactive logins/installs). */
export function runInteractive(cmd: string, args: string[], cwd?: string): Promise<number | null> {
  return new Promise((resolve) => {
    let command;
    try {
      command = resolveCommand(cmd, args);
    } catch {
      return resolve(null);
    }
    const child = spawn(command.cmd, command.args, { cwd, env: commandEnvironment(), stdio: 'inherit' });
    child.on('error', () => resolve(null));
    child.on('close', (code) => resolve(code));
  });
}
