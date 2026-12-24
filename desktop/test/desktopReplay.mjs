// node desktop/test/desktopReplay.mjs. Own the profile outside Electron so a
// crash or blocked window cannot retain the fixture or its physical .asar.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import electron from 'electron';

const profile = mkdtempSync(join(tmpdir(), 'hub-restart-'));
try {
  execFileSync(
    electron,
    [
      fileURLToPath(new URL('./desktopReplay.electron.mjs', import.meta.url)),
      ...(process.argv.includes('--electron-only') ? ['--electron-only'] : []),
    ],
    {
      env: { ...process.env, AGENT_HUB_BRIDGE_PROFILE: profile },
      stdio: 'inherit',
      timeout: 180000,
      killSignal: 'SIGKILL',
    },
  );
} finally {
  rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
}
