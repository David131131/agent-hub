import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { delimiter, isAbsolute, join, relative, sep } from 'node:path';
import type { IPty } from 'node-pty';
import { system32, windows } from '../../../src/core/commands.js';
import { assertProject } from '../../../src/core/projectIdentity.js';
import type { TerminalCommand, TerminalEvent } from '../../src/shared/development.js';

type Host = {
  root: (dir: string) => string;
  confirm: (root: string) => Promise<boolean>;
  focused: () => boolean;
  emit: (event: TerminalEvent) => void;
};
type Shell = Pick<IPty, 'pid' | 'kill' | 'resize' | 'write' | 'pause' | 'resume' | 'onExit' | 'onData'>;
type Session = {
  dir: string;
  root: string;
  key: string;
  pty?: Shell;
  outstanding: number;
  pending: string;
  timer?: ReturnType<typeof setTimeout>;
  paused: boolean;
};
const limit = 128 * 1024;
export function terminalEnvironment(root: string) {
  // Do not forward Electron flags, vendor API keys, cloud credentials or shell startup hooks.
  const env: Record<string, string> = {};
  for (const key of [
    'USER',
    'USERNAME',
    'LOGNAME',
    'LANG',
    'LC_CTYPE',
    'SystemRoot',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
    'PATHEXT',
    'HOMEDRIVE',
    'HOMEPATH',
    'ProgramFiles',
    'ProgramFiles(x86)',
    'ProgramData',
  ]) {
    const value = process.env[key];
    if (value) env[key] = value;
  }
  env.PATH = (process.env.PATH || '')
    .split(delimiter)
    .filter((path) => {
      if (!isAbsolute(path)) return false;
      const rel = relative(root, path);
      return isAbsolute(rel) || rel.startsWith('..' + sep) || rel === '..';
    })
    .join(delimiter);
  env.HOME = homedir();
  env.TMPDIR = env.TEMP = env.TMP = tmpdir();
  env.TERM = 'xterm-256color';
  env.COLORTERM = 'truecolor';
  env.LANG ||= 'en_US.UTF-8';
  env.HISTFILE = windows ? 'NUL' : '/dev/null';
  // Show the working folder instead of exposing the machine and account name.
  if (!windows) {
    env.PROMPT = '%1~ %# ';
    env.PS1 = '\\W \\$ ';
  }
  if (windows) env.NoDefaultCurrentDirectoryInExePath = '1';
  return env;
}
function launch(root: string, cols: number, rows: number): Shell {
  const load = createRequire(import.meta.url);
  // A packaged app may only resolve the binding in the sealed app bundle.
  const pty: typeof import('node-pty') = load('./pty/lib/index.js');
  const zsh = !windows && existsSync('/bin/zsh');
  const shell = windows ? join(system32, 'cmd.exe') : zsh ? '/bin/zsh' : '/bin/bash';
  const args = windows ? ['/d', '/q'] : zsh ? ['-f'] : ['--noprofile', '--norc'];
  return pty.spawn(shell, args, {
    name: 'xterm-256color',
    cols,
    rows,
    cwd: root,
    env: { ...terminalEnvironment(root), ...(!windows && zsh ? { PS1: '%1~ %# ' } : {}), SHELL: shell },
  });
}

// Shell job control can put foreground commands in a different process group.
// Limit cleanup to descendants on the PTY we created. Never kill by executable,
// port, or a PID supplied by the renderer. ConPTY owns its console tree.
function shutdown(pty: Shell) {
  if (!windows && pty.pid > 1) {
    try {
      const lines = execFileSync('/bin/ps', ['-A', '-o', 'pid=,ppid=,tty='], {
        encoding: 'utf8',
        timeout: 500,
        maxBuffer: 4 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      const rows = lines
        .trim()
        .split('\n')
        .map((line) => line.trim().split(/\s+/));
      const tty = rows.find(([id]) => Number(id) === pty.pid)?.[2];
      if (tty && !tty.includes('?') && tty !== '-') {
        const owned = new Set([pty.pid]);
        for (let last = 0; last !== owned.size;) {
          last = owned.size;
          for (const [pid, ppid, name] of rows) if (name === tty && owned.has(+ppid)) owned.add(+pid);
        }
        for (const pid of [...owned].reverse())
          if (pid !== pty.pid && pid > 1) {
            try {
              process.kill(pid, 'SIGHUP');
            } catch {
              /* already exited */
            }
          }
      }
    } catch {
      /* Closing the terminal still hangs up the controlling process. */
    }
  }
  try {
    pty.kill();
  } catch {
    /* already exited */
  }
}

export class ProjectTerminals {
  private entries = new Map<string, Session>();
  constructor(
    private host: Host,
    private spawn = launch,
  ) {}
  get busy() {
    return this.entries.size > 0;
  }
  // A disappearing renderer cannot acknowledge data. Stop the affected PTY
  // without letting a late send prevent the other PTYs from being released.
  private emit(event: TerminalEvent) {
    try {
      this.host.emit(event);
      return true;
    } catch {
      return false;
    }
  }
  // Acknowledge bytes only after xterm has consumed them. Coalescing many
  // small writes must not weaken flow control or reorder the final output.
  private flush(id:string,item:Session) {
    clearTimeout(item.timer);
    item.timer=undefined;
    if(!item.pending || this.entries.get(id)!==item)return true;
    const data=item.pending;
    item.pending='';
    return this.emit({type:'data',id,data});
  }
  private finish(id: string, item: Session, exited = false, code?: number) {
    if (this.entries.get(id) !== item) return;
    this.flush(id,item);
    this.entries.delete(id);
    if (item.pty && !exited) shutdown(item.pty);
    this.emit({ type: 'exit', id, code });
  }
  close(dir?: string) {
    for (const [id, item] of this.entries) if (!dir || item.dir === dir) this.finish(id, item);
  }
  private valid(item: Session) {
    try {
      if (this.host.root(item.dir) !== item.root) return false;
      assertProject(item.root, item.key);
      return true;
    } catch {
      return false;
    }
  }
  async handle(cmd: TerminalCommand): Promise<boolean> {
    const { id, dir, projectKey: key } = cmd;
    const active = this.entries.get(id);
    if (cmd.type === 'open') {
      if (active || this.entries.size >= 4 || !this.host.focused()) return false;
      const item: Session = { dir, key, root: this.host.root(dir), outstanding: 0, pending:'', paused: false };
      if (!this.valid(item)) return false;
      this.entries.set(id, item);
      try {
        if (!(await this.host.confirm(item.root)) || this.entries.get(id) !== item || !this.valid(item)) {
          this.finish(id, item);
          return false;
        }
        const term = (item.pty = this.spawn(item.root, cmd.cols, cmd.rows));
        term.onExit((e) => this.finish(id, item, true, e.exitCode));
        const drain = () => {
          if (!this.flush(id, item)) this.finish(id, item);
        };
        term.onData((data) => {
          if (this.entries.get(id) !== item || !data.length) return;
          item.outstanding += data.length;
          if (item.outstanding >= limit && !item.paused) {
            item.paused = true;
            term.pause();
          }
          item.pending+=data;
          if (item.pending.length >= 32768 || item.paused) drain();
          else item.timer ??= setTimeout(drain, 10);
        });
        return true;
      } catch {
        this.finish(id, item);
        return false;
      }
    }
    if (!active || active.dir !== dir || active.key !== key) return false;
    if (cmd.type === 'close') {
      this.finish(id, active);
      return true;
    }
    const pty = active.pty;
    if (!pty) return false;
    try {
      if (cmd.type === 'ack') {
        if (cmd.count > active.outstanding - active.pending.length) return false;
        active.outstanding -= cmd.count;
        if (active.paused && active.outstanding < limit / 2) {
          active.paused = false;
          pty.resume();
        }
      } else if (cmd.type === 'resize') {
        pty.resize(cmd.cols, cmd.rows);
      } else {
        if (!this.valid(active)) {
          this.finish(id, active);
          return false;
        }
        if (!this.host.focused()) return false;
        pty.write(cmd.data);
      }
      return true;
    } catch {
      this.finish(id, active);
      return false;
    }
  }
}
