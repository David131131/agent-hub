// Run with Node after desktop:build. The parent owns the disposable home until
// Electron has stopped writing its caches. --check-browser runs the web flow once.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import electron from 'electron';

const profile = mkdtempSync(join(tmpdir(), 'hub-restart-'));
const test = fileURLToPath(new URL('./startup.electron.mjs', import.meta.url));
try {
  const launches = process.argv.includes('--check-browser') ? [['--check-browser']] : [[], ['--check-restart']];
  for (const flags of launches) {
    execFileSync(electron, [test, ...flags], {
      env: { ...process.env, AGENT_HUB_BRIDGE_PROFILE: profile },
      stdio: 'inherit',
      timeout: 95000,
      killSignal: 'SIGKILL',
    });
  }
} finally {
  rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
}
