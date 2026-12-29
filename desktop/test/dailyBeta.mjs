// macOS after desktop:build. Never attach a real profile to these deterministic fixtures.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import electron from 'electron';

const profile = mkdtempSync(join(tmpdir(), 'hub-restart-'));
try {
  const fixture = fileURLToPath(new URL('./dailyBeta.electron.mjs', import.meta.url));
  const args = process.argv.slice(2).filter(s => s.startsWith('--resources=') || s.startsWith('--shots='));
  if (process.env.AGENT_HUB_TEST_CODEX_LOOPBACK === '1') args.push('--codex-loopback');
  const env = Object.fromEntries(['PATH','LANG','LC_ALL','TMPDIR'].filter(k=>process.env[k]).map(k=>[k,process.env[k]]));
  for (const flags of [[], ['--restarted']]) {
    execFileSync(electron, [fixture, ...args, ...flags], {
      env: { ...env, HOME: profile, AGENT_HUB_BRIDGE_PROFILE: profile },
      stdio: 'inherit', timeout: 200000, killSignal: 'SIGKILL',
    });
  }
} finally {
  rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
}
