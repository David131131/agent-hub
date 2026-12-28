// Reproduce one local starter repository. No agent or application is run.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { devNull } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

const projects = {
  E: { files: ['app.js', 'index.html', 'style.css'], base: '41e991afcd72e40bb32137e143bd973e75f085fd' },
  G: { files: ['ledger.mjs', 'ledger.test.mjs'], base: '72bf81ae4ab00270a48972933417e6977b1dd34b' },
  H: { files: ['lookup.mjs', 'lookup.test.mjs'], base: '20b8ada5cec7592abd3b0aac9ae1bad17baa0801' },
};

function create(kind, target) {
  if (process.argv.length !== 4 || !/^[EFGH]$/.test(kind) || !target || target.startsWith('-')) {
    throw Error('node prepare.mjs <E|F|G|H> <new directory>');
  }
  const id = kind === 'F' ? 'E' : kind;
  const { files, base } = projects[id];
  const sources = ['README.md', ...files].map((name) => {
    const file = new URL('./seed/' + id + '/' + name + '.source', import.meta.url);
    const body = readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
    return [name, body];
  });
  const abs = resolve(target);
  const root = join(realpathSync(dirname(abs)), basename(abs));
  // Refuse existing paths, including an empty directory or a symlink.
  mkdirSync(root, { mode: 0o700 });
  for (const [name, body] of sources) writeFileSync(join(root, name), body, { flag: 'wx', mode: 0o644 });

  const env = {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: root, LC_ALL: 'C',
    GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0',
    GIT_AUTHOR_DATE: '1798336800 +0000', GIT_COMMITTER_DATE: '1798336800 +0000',
  };
  const git = (...args) => execFileSync('git', args, { cwd: root, env, encoding: 'utf8', timeout: 15000 }).trim();
  git('init', '-q', '--template=', '--object-format=sha1', '--initial-branch=main');
  git('config', 'user.name', 'Trial');
  git('config', 'user.email', 'trial@example.invalid');
  git('config', 'core.autocrlf', 'false');
  git('add', '--chmod=-x', '--', ...sources.map(([name]) => name));
  git('commit', '-q', '-m', 'Static fixture');
  if (git('rev-parse', 'HEAD') !== base || git('remote') || git('status', '--porcelain')) {
    throw Error('The generated fixture differs from the measured baseline.');
  }
  return { task: kind, base, directory: root };
}

try {
  console.log(JSON.stringify(create(process.argv[2], process.argv[3]), null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
