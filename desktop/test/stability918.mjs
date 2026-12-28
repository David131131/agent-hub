// Two real launches against one synthetic Electron profile. The test does not
// launch a model or display a window, modify local settings or use the clipboard.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import electron from 'electron';
import assert from 'node:assert/strict';

const profile = mkdtempSync(join(realpathSync(tmpdir()), 'hub-restart-'));
const entry = fileURLToPath(new URL('./stability918.electron.mjs', import.meta.url));
try {
  for (const action of ['edit', 'recover']) {
    if (action === 'recover')
      writeFileSync(join(profile, 'projects', 'Orbit', 'rules.ts'), 'export const count = 501;\n');
    const test = spawnSync(electron, [entry, profile, action, process.argv[2] || ''], {
      stdio: 'inherit',
      timeout: 75000,
    });
    if (test.error) throw test.error;
    assert.equal(test.status, 0, action);
  }
} finally {
  rmSync(profile, { recursive: true, force: true, maxRetries: 4 });
}
