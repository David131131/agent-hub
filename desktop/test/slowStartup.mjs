// Run with Node after desktop:build. Keep the temporary folder alive until
// Chromium and any in-flight project reads have finished in the child.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import electron from 'electron';

const test = fileURLToPath(new URL('./slowStartup.electron.mjs', import.meta.url));
for (const flag of [...(process.platform==='darwin'?['--folder']:[]), '--retry', '--timeout', '--slow-member']) {
  const profile = mkdtempSync(join(tmpdir(), 'hub-restart-'));
  try {
    console.log('Testing slow startup', flag);
    execFileSync(electron, [test, flag], {
      env: { ...process.env, AGENT_HUB_BRIDGE_PROFILE: profile },
      stdio: 'inherit',
      timeout: 45000,
      killSignal: 'SIGKILL',
    });
  } finally {
    rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  }
}
