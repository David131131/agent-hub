// A Node parent owns the disposable profile. Electron may still be writing
// preferences during quit, and the fixture contains a physical .asar archive.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import electron from 'electron';

const profile = mkdtempSync(join(tmpdir(), 'hub-restart-'));
try {
  execFileSync(electron, [fileURLToPath(new URL('./desktopCheck.electron.mjs', import.meta.url))], {
    env: { ...process.env, AGENT_HUB_BRIDGE_PROFILE: profile },
    stdio: 'inherit',
    timeout: 95000,
    killSignal: 'SIGKILL',
  });
} finally {
  rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
}
