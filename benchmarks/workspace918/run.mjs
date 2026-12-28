// Run from a built 0.9.18 checkout. Only benchmark local builds you trust.
import { existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { generate, sizes } from './fixtures.mjs';
import { collect } from './compare.mjs';

const [baseline, run, profile = 'paired'] = process.argv.slice(2);
if (!baseline || !run || process.argv.length > 5 || !['paired', 'retention', 'soak', 'teardown'].includes(profile)) {
  console.error(
    'Usage: node benchmarks/workspace918/run.mjs /path/to/v0.9.17 /path/to/lab [paired|retention|soak|teardown]',
  );
  process.exit(2);
}
assert.equal(process.platform, 'darwin', 'This runner requires hidden background windows on macOS.');
const root = realpathSync(resolve(dirname(fileURLToPath(import.meta.url)), '../..'));
const builds = { 917: realpathSync(baseline), 918: root };
const electron = join(root, 'desktop/node_modules/.bin/electron');
const main = join(root, 'desktop/test/performance918.electron.mjs');
assert(existsSync(electron), 'Install desktop dependencies first');
for (const id of ['917', '918']) {
  const desktop = join(builds[id], 'desktop');
  assert.equal(JSON.parse(readFileSync(join(desktop, 'package.json'), 'utf8')).version, '0.9.' + id.slice(1));
  for (const f of ['dist/index.html', 'dist-electron/preload.cjs', 'dist-electron/main.mjs'])
    assert(existsSync(join(desktop, f)), 'Missing build in ' + desktop);
}
assert(existsSync(join(root, 'desktop/dist-electron/workspace-index.cjs')));
const lab = resolve(run);
if (!existsSync(lab)) mkdirSync(lab, { mode: 0o700 });
const corpus = ['soak', 'teardown'].includes(profile) ? realpathSync(lab) : join(realpathSync(lab), 'corpus');
const directory = join(realpathSync(lab), 'results');
if (!existsSync(directory)) mkdirSync(directory, { mode: 0o700 });
const pairs = [
  ['cold', '', 9],
  ['warm', '9', 1],
  ['files', '7', 1],
  ['interaction', '', 2],
  ['history', '', 2],
  ['activity', '5', 1],
  ['idle', '', 3],
  ['transcript', '', 2],
];
const runs = [];
if (profile === 'paired') {
  for (const [mode, param, reps] of pairs) {
    for (let i = 0; i < reps; i++)
      for (const id of i % 2 ? [918, 917] : [917, 918]) runs.push([id, mode, param, `round1-${id}-${mode}`]);
  }
} else if (profile === 'teardown') {
  runs.push([918, 'teardown', '', 'teardown-918']);
} else if (profile === 'soak') {
  for (const id of [917, 918]) runs.push([id, 'soak', '14400', `soak-${id}`]);
} else {
  for (const policy of ['economy', 'auto', 'performance']) runs.push([918, 'retention', policy, 'retention-' + policy]);
}
const output = (name) => join(directory, name + '.jsonl');
for (const [, , , name] of runs) assert(!existsSync(output(name)), 'Results already exist for ' + name);
if (!existsSync(corpus)) {
  mkdirSync(corpus, { mode: 0o700 });
  for (const n of sizes) generate(corpus, n);
}

// Do not pass any provider authentication environment to an Electron fixture.
const environment = {};
for (const key of ['PATH', 'LANG', 'TMPDIR', 'LC_ALL', 'HOME'])
  if (process.env[key]) environment[key] = process.env[key];
for (const [id, mode, param, name] of runs) {
  console.error('Running', id, mode, param);
  const done = spawnSync(electron, [main, builds[id], corpus, output(name), mode, param], {
    cwd: root,
    stdio: ['ignore', 'ignore', 'inherit'],
    env: { ...environment, AH_START_MS: String(Date.now()) },
  });
  if (done.error) throw done.error;
  assert.equal(done.status, 0, mode + ' did not complete');
  if (mode === 'teardown' || mode === 'soak') {
    const rows = readFileSync(output(name), 'utf8')
      .trim()
      .split('\n')
      .map((s) => JSON.parse(s));
    assert.equal(rows.at(-1)?.metric, 'complete');
    if (mode === 'teardown') assert.equal(rows.find((r) => r.metric === 'destroyed')?.terminals, 2);
    else {
      const closed = rows.find((r) => r.metric === 'closed');
      assert.deepEqual([closed?.children, closed?.terminals, closed?.previews], [3, 2, 1]);
      assert.equal(rows.filter((r) => r.metric === 'steady').length, 240);
      assert.equal(rows.filter((r) => r.metric === 'busyInput').length, 2400);
      assert.equal(rows.findLast((r) => r.metric === 'burst')?.events, 28800);
    }
  }
}
if (profile === 'paired')
  console.log(
    JSON.stringify(
      [917, 918].map((id) => collect(directory, 'round1', id)),
      null,
      2,
    ),
  );
else console.log('Stored raw data under ' + directory);
