// Generate deterministic, disposable local projects. No clones, no downloads.
import { mkdirSync, realpathSync, writeFileSync, appendFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { devNull } from 'node:os';
import { pathToFileURL } from 'node:url';

export const sizes = [1000, 10000, 50000, 100000];
export const sourcePath = (i) =>
  'src/area-' + String(Math.floor(i / 100)).padStart(4, '0') + '/record-' + String(i).padStart(6, '0') + '.ts';
export const anchors = (n) => [...new Set([0, 233, 927, Math.floor(n / 2), n - 1])];
export const location = (base, n) => join(base, 'project-' + n);
export const uniqueText = 'Monitor_Balance_Rule_918';
export const version = 1;
export function generate(base, n) {
  if (!sizes.includes(n)) throw Error('Unsupported fixture size');
  const dir = location(base, n);
  if (existsSync(dir)) throw Error('Refusing to overwrite ' + dir);
  mkdirSync(dir, { mode: 0o700 });
  const fixed = new Set(anchors(n));
  const rows = [];
  for (let j = 0; j < 8; j++) rows.push('  subtotal += adjustments[' + j + '] ?? 0;');
  for (let i = 0; i < n; i++) {
    if (i % 100 === 0) mkdirSync(join(dir, sourcePath(i), '..'), { recursive: true });
    writeFileSync(
      join(dir, sourcePath(i)),
      (fixed.has(i) ? '// ' + uniqueText + '\n' : '') +
        'export function balance' +
        i +
        '(base: number, adjustments: number[]) {\n  let subtotal = base;\n' +
        rows.join('\n') +
        '\n  return Math.max(0, subtotal);\n}\n',
    );
  }
  writeFileSync(join(dir, '.gitignore'), '/reports/\n');
  for (const folder of ['reports', 'node_modules']) {
    mkdirSync(join(dir, folder));
    writeFileSync(join(dir, folder, 'omit.ts'), '// ignore-check-only\n');
  }
  writeFileSync(join(dir, '.env'), 'TEST_MARKER=ignore-check-only\n');
  writeFileSync(
    join(dir, 'index.html'),
    '<title>Workspace</title><button>Local preview</button>\n<script src="counter.js"></script>',
  );
  writeFileSync(
    join(dir, 'counter.js'),
    "let i=0;\ndocument.querySelector('button').onclick=()=>{document.title='Count '+ ++i;};",
  );
  const git = (...args) =>
    execFileSync('git', ['-c', 'core.hooksPath=' + devNull, '-c', 'gc.auto=0', '-c', 'core.fsmonitor=false', ...args], {
      cwd: dir,
      stdio: ['ignore', 'ignore', 'inherit'],
      env: {
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: devNull,
        HOME: base,
        PATH: process.env.PATH,
        GIT_AUTHOR_NAME: 'Local example',
        GIT_AUTHOR_EMAIL: 'example@example.invalid',
        GIT_COMMITTER_NAME: 'Local example',
        GIT_COMMITTER_EMAIL: 'example@example.invalid',
      },
    });
  git('init', '-q', '-b', 'main');
  git('add', '--', 'src', 'counter.js', 'index.html', '.gitignore');
  git('commit', '-qm', 'Populate sample');
  for (let i = 0; i < Math.min(1000, n / 10); i++) appendFileSync(join(dir, sourcePath(i)), '// Updated amount\n');
  writeFileSync(
    join(base, 'project-' + n + '.json'),
    JSON.stringify({ version, n, anchors: [...fixed], changed: Math.min(1000, n / 10) }),
  );
  return dir;
}
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!process.argv[2]) throw Error('Pass a new output directory');
  const base = resolve(process.argv[2]);
  mkdirSync(base, { mode: 0o700 });
  for (const n of sizes) {
    const start = performance.now();
    console.log('Generated', generate(realpathSync(base), n), Math.round(performance.now() - start), 'ms');
  }
}
