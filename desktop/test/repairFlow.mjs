// Run following npm run desktop:build. Two independent launches share only the
// temporary profile and Git project. No credentials or installed CLIs needed.
// Pass --candidate to use a pending worktree as source instead of the project.
// --deps adds direct and transitive npm dependencies. --stress runs three
// consecutive partial/full replay pairs after a cancellation and a failed launch.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import electron from 'electron';

// --assist simulates an explicit login request and one separately approved call.
const flags = ['--deps', '--stress', '--assist'].filter((flag) => process.argv.includes(flag));
if (process.argv.includes('--candidate')) flags.push('--old-candidate');
const profile = mkdtempSync(join(tmpdir(), 'hub-restart-'));
const runner = fileURLToPath(new URL('./repairFlow.electron.mjs', import.meta.url));
try {
  for (const args of [[], ['--check-restart']]) {
    execFileSync(electron, [runner, ...flags, ...args], {
      env: { ...process.env, AGENT_HUB_BRIDGE_PROFILE: profile },
      stdio: 'inherit',
      timeout: flags.includes('--stress') ? 300000 : 150000,
      killSignal: 'SIGKILL',
    });
  }
} finally {
  rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
}
