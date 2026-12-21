// Run following npm run desktop:build. Two independent launches share only the
// temporary profile and Git project. No credentials or installed CLIs needed.
// Pass --candidate to use a pending worktree as source instead of the project.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import electron from 'electron';

const profile = mkdtempSync(join(tmpdir(), 'hub-restart-'));
const runner = fileURLToPath(new URL('./repairFlow.electron.mjs', import.meta.url));
try {
  for (const args of [[], ['--check-restart']]) {
    const source = process.argv.includes('--candidate') ? ['--old-candidate'] : [];
    execFileSync(electron, [runner, ...source, ...args], {
      env: { ...process.env, AGENT_HUB_BRIDGE_PROFILE: profile },
      stdio: 'inherit',
      timeout: 120000,
      killSignal: 'SIGKILL',
    });
  }
} finally {
  rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
}
