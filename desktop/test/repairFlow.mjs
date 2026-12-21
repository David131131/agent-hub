// Run following npm run desktop:build. Two independent launches share only the
// temporary profile and Git project. No credentials or installed CLIs needed.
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
    execFileSync(electron, [runner, ...args], {
      env: { ...process.env, AGENT_HUB_BRIDGE_PROFILE: profile },
      stdio: 'inherit',
      timeout: 120000,
      killSignal: 'SIGKILL',
    });
  }
} finally {
  rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
}
