// Run with Node after desktop:build. The parent owns the disposable home until
// Electron has stopped writing its caches. --check-browser runs the web flow once.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import electron from 'electron';

// Single-launch checks need the same ownership rule. A 'quit' handler in
// the app can race Chromium's final Session Storage write.
const once = process.argv[2] === '--single';
const name = once ? process.argv[3] : 'startup';
if (!['startup', 'projectOverview', 'teamQuota', 'firstRun919', 'publicBeta', 'slowStartup'].includes(name))
  throw Error('Expected a supported desktop fixture');
const test = fileURLToPath(new URL('./' + name + '.electron.mjs', import.meta.url));
const profile = mkdtempSync(join(tmpdir(), 'hub-restart-'));
try {
  const launches = once ? [process.argv.slice(4)] :
    process.argv.includes('--check-browser') ? [['--check-browser']] : [[], ['--check-restart']];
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
