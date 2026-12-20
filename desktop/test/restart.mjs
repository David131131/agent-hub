// Run with Node after desktop:build. Both Electron processes use the same disposable home.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import electron from 'electron';

const profile = mkdtempSync(join(tmpdir(), 'hub-restart-'));
const test = fileURLToPath(new URL('./startup.electron.mjs', import.meta.url));
try {
  for (const flags of [[], ['--check-restart']]) {
    execFileSync(electron, [test, ...flags], {
      env: { ...process.env, AGENT_HUB_BRIDGE_PROFILE: profile },
      stdio: 'inherit',
      timeout: 95000,
    });
  }
} finally {
  rmSync(profile, { recursive: true, force: true });
}
