// macOS after desktop:build. Never attach a real profile to these deterministic fixtures.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import electron from 'electron';

// For an upgrade check, run the first half against the previous trusted
// bundle and reopen the same disposable profile in the target bundle.
const option = key => process.argv.slice(2).find(s => s.startsWith(key + '='))?.slice(key.length + 1);
const initial = option('--initial-resources');
const target = option('--resources');
if (initial !== undefined) {
  if (!initial || !target || realpathSync(initial) === realpathSync(target))
    throw Error('Two distinct, local application resource directories are required');
  const version = dir => JSON.parse(readFileSync(join(dir,'app/package.json'),'utf8')).version;
  if (version(initial) === version(target)) throw Error('Expected two distinct versions');
  console.log('Testing a fresh profile across builds', version(initial), '→', version(target));
}

const profile = mkdtempSync(join(tmpdir(), 'hub-restart-'));
try {
  const fixture = fileURLToPath(new URL('./dailyBeta.electron.mjs', import.meta.url));
  const args = process.argv.slice(2).filter(s => s.startsWith('--shots='));
  if (process.env.AGENT_HUB_TEST_CODEX_LOOPBACK === '1') args.push('--codex-loopback');
  const env = Object.fromEntries(['PATH','LANG','LC_ALL','TMPDIR'].filter(k=>process.env[k]).map(k=>[k,process.env[k]]));
  for (const flags of [[], ['--restarted']]) {
    const resources = flags.length === 0 && initial ? initial : target;
    const source = resources ? ['--resources=' + resources] : [];
    execFileSync(electron, [fixture, ...source, ...args, ...flags], {
      env: { ...env, HOME: profile, AGENT_HUB_BRIDGE_PROFILE: profile },
      stdio: 'inherit', timeout: 200000, killSignal: 'SIGKILL',
    });
  }
} finally {
  rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
}
