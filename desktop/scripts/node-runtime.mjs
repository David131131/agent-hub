import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const { version, sha256, windowsSha256 } = JSON.parse(readFileSync(join(root, 'node-runtime.json'), 'utf8'));
const win = process.platform === 'win32';
const base = 'node-v' + version + (win ? '-win-' : '-darwin-') + process.arch;
const expected = (win ? windowsSha256 : sha256)[process.arch];
const name = base + (win ? '.zip' : '.tar.gz');
const url = 'https://nodejs.org/dist/v' + version + '/' + name;

function verify(path) {
  if (
    !statSync(path).isFile() ||
    statSync(path).size > 128 * 1024 * 1024 ||
    createHash('sha256').update(readFileSync(path)).digest('hex') !== expected
  )
    throw new Error('Node.js archive failed SHA-256 verification: ' + name);
}

// Only the packaging machine contacts nodejs.org. Never package the builder's own global modules or npm configuration.
export function runtimeArchive() {
  if ((!win && process.platform !== 'darwin') || !expected) throw new Error('Unsupported Node.js target: ' + base);
  const cache = join(root, 'dist-runtime');
  const supplied = process.env.AGENT_HUB_NODE_ARCHIVE;
  const archive = supplied ? resolve(supplied) : join(cache, name);
  if (!supplied && !existsSync(archive)) {
    mkdirSync(cache, { recursive: true });
    const tmp = mkdtempSync(join(cache, '.fetch-'));
    try {
      const part = join(tmp, name);
      console.log('[node] Fetching ' + url);
      execFileSync(
        win ? join(process.env.SystemRoot, 'System32', 'curl.exe') : '/usr/bin/curl',
        [
          '--disable',
          '--fail',
          '--silent',
          '--show-error',
          '--proto',
          '=https',
          '--connect-timeout',
          '20',
          '--max-time',
          '240',
          '--retry',
          '2',
          '--output',
          part,
          url,
        ],
        { stdio: 'inherit' },
      );
      verify(part);
      renameSync(part, archive);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }
  verify(archive);
  return archive;
}
