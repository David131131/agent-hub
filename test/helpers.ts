import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import type { AgentAdapter, AgentId, AgentRunOptions, AgentRunResult, AgentStatus } from '../src/core/index.js';

export function tempDir(prefix = 'agent-hub-test-'): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

export function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' }).trim();
}

export function makeRepo(): string {
  const dir = tempDir('agent-hub-repo-');
  git(dir, 'init', '-b', 'main');
  git(dir, 'config', 'core.autocrlf', 'false');
  writeFileSync(join(dir, 'README.md'), '# test\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-m', 'init');
  return dir;
}

/** Write an executable Node script that stands in for a real CLI. */
export function fakeBin(dir: string, name: string, body: string): string {
  const p = join(dir, process.platform === 'win32' ? name + '.cjs' : name);
  writeFileSync(p, `#!/usr/bin/env node\n${body}\n`);
  chmodSync(p, 0o755);
  return p;
}

type Handler = (prompt: string, opts: AgentRunOptions) => Promise<Partial<AgentRunResult>> | Partial<AgentRunResult>;

/** In-process agent for executor tests. */
export class MockAdapter implements AgentAdapter {
  readonly name: string;
  readonly strengths = 'test';
  readonly installCommand = 'true';
  calls: { prompt: string; opts: AgentRunOptions }[] = [];

  constructor(
    readonly id: AgentId,
    private readonly handler: Handler,
    private readonly status: Partial<AgentStatus> = {},
  ) {
    this.name = `mock-${id}`;
  }

  loginCommand() {
    return { cmd: 'true', args: [], hint: '' };
  }

  async detect(): Promise<AgentStatus> {
    return { id: this.id, name: this.name, installed: true, auth: 'ok', ...this.status };
  }

  async run(prompt: string, opts: AgentRunOptions): Promise<AgentRunResult> {
    this.calls.push({ prompt, opts });
    const r = await this.handler(prompt, opts);
    return { ok: true, text: '', exitCode: 0, durationMs: 1, stdout: '', stderr: '', ...r };
  }
}
