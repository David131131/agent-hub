// Offline. Run after desktop:build. Only disposable PTYs and a temporary project.
import assert from 'node:assert/strict';
import { cpSync, readFileSync, existsSync, realpathSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { buildSync } from 'esbuild';

const temp = realpathSync(mkdtempSync(join(tmpdir(), 'hub-terminal-')));
const desktop = resolve(import.meta.dirname, '..');
const file = join(temp, 'terminal.mjs');
const exists = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
async function until(success) {
  for (let i = 0; i < 180; i++) {
    if (success()) return;
    await wait(50);
  }
  assert.fail('Timed out waiting for terminal state');
}
let terminals;
try {
  buildSync({
    stdin: {
      contents:
        "export * from './electron/development/terminal.ts';export { projectKey } from '../src/core/projectIdentity.ts';",
      resolveDir: desktop,
    },
    platform: 'node',
    bundle: true,
    format: 'esm',
    outfile: file,
  });
  cpSync(join(desktop, 'dist-electron/pty'), join(temp, 'pty'), { recursive: true });
  const { ProjectTerminals, projectKey } = await import(pathToFileURL(file).href);
  const dir = join(temp, 'two shells');
  mkdirSync(dir);
  const scope = { dir, projectKey: projectKey(dir) };
  const give = (id, data) => terminals.handle({ ...scope, id, type: 'input', data });
  const outputs = new Map();
  const ended = [];
  terminals = new ProjectTerminals({
    root: () => dir,
    confirm: async () => true,
    focused: () => true,
    emit: (event) => {
      if (event.type === 'data') {
        outputs.set(event.id, (outputs.get(event.id) || '') + event.data);
        void terminals.handle({ ...scope, id: event.id, type: 'ack', count: event.data.length });
      } else ended.push(event);
    },
  });
  const [a, b] = [crypto.randomUUID(), crypto.randomUUID()];
  for (const id of [a, b]) {
    assert(await terminals.handle({ ...scope, id, type: 'open', cols: 82, rows: 20 }));
    assert(await terminals.handle({ ...scope, id, type: 'resize', cols: 91, rows: 26 }));
  }
  if (process.platform === 'win32') {
    await give(a, 'echo hello>one.txt\r');
    await give(b, 'echo hello>two.txt\r');
    await until(() => existsSync(join(dir, 'one.txt')) && existsSync(join(dir, 'two.txt')));
  } else {
    await give(a, 'stty size > size.txt; printf "ONE-%s\\n" 71\r');
    await give(b, 'printf "TWO-%s\\n" 72\r');
    await until(() => outputs.get(a)?.includes('ONE-71') && outputs.get(b)?.includes('TWO-72'));
    assert(!outputs.get(b).includes('ONE-71'));
    assert.equal(readFileSync(join(dir, 'size.txt'), 'utf8').trim(), '26 91');
    await give(a, 'sleep 80\r');
    await wait(100);
    await give(a, '\x03');
    await wait(80);
    await give(a, 'printf "CONTROL-%s\\n" C\r');
    await until(() => outputs.get(a)?.includes('CONTROL-C'));
    await give(a, "/bin/sh -c 'echo $$ > child.txt; exec sleep 90'\r");
    await until(() => existsSync(join(dir, 'child.txt')) && Number(readFileSync(join(dir, 'child.txt'))) > 0);
    const child = Number(readFileSync(join(dir, 'child.txt')));
    assert(exists(child));
    await terminals.handle({ ...scope, id: a, type: 'close' });
    await until(() => !exists(child));
    await give(b, 'printf "STILL-%s\\n" HERE\r');
    await until(() => outputs.get(b)?.includes('STILL-HERE'));
  }
  await give(b, 'exit 7\r');
  await until(() => ended.some((e) => e.id === b && e.code === 7));
  terminals.close();
  assert(!terminals.busy);
  console.log('Two local PTYs, input, resize, independent cleanup and exit verified');
} finally {
  terminals?.close();
  rmSync(temp, { recursive: true, force: true });
}
