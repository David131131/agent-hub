import { spawn } from 'node:child_process';

const liveChildren = new Set<() => void>();
export function stopHubCommands() {
  for (const stop of liveChildren) stop();
}

export interface ExecOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  signal?: AbortSignal;
  maxOutputChars?: number;
  onOutput?: (chunk: string, stream: 'stdout' | 'stderr') => void;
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

    const group = process.platform !== 'win32';
    const child = spawn(cmd, args, {
      detached: group,
      cwd: opts.cwd,
      env: opts.env ?? process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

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
        else child.kill(signal);
      } catch {
        /* process already stopped */
      }
    };
    const terminate = () => interrupt('SIGKILL');
    liveChildren.add(terminate);
    const stop = () => {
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
    const child = spawn(cmd, args, { cwd, stdio: 'inherit' });
    child.on('error', () => resolve(null));
    child.on('close', (code) => resolve(code));
  });
}
