import { prepareNotices } from './notices.mjs';
import { build } from 'esbuild';
import { chmodSync, cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const outDir = resolve(root, 'dist-electron');
mkdirSync(outDir, { recursive: true });
prepareNotices(outDir);

const shared = {
  bundle: true,
  platform: 'node',
  target: 'node20',
  sourcemap: true,
  external: ['electron', 'node-pty'],
  logLevel: 'info',
};

// Main process bundled as ESM to match root & desktop "type": "module" and Node APIs.
await build({
  ...shared,
  entryPoints: [resolve(root, 'electron/main.ts')],
  outfile: resolve(outDir, 'main.mjs'),
  format: 'esm',
  banner: {
    js: `import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);`,
  },
});

// Keep recursive directory and text scanning away from the main event loop.
await build({
  ...shared,
  entryPoints: [resolve(root, 'electron/editor/worker.ts')],
  outfile: resolve(outDir, 'workspace-index.cjs'),
  format: 'cjs',
});

// Preload script bundled as CJS for full compatibility with Electron sandboxed renderers.
await build({
  ...shared,
  entryPoints: [resolve(root, 'electron/preload.ts')],
  outfile: resolve(outDir, 'preload.cjs'),
  format: 'cjs',
});

// node-pty locates its binding relative to lib/ and needs a real executable
// on macOS. Never ship another architecture or copy the developer module tree.
const src = resolve(root, 'node_modules/node-pty');
const dst = resolve(outDir, 'pty');
const pre = 'prebuilds/' + process.platform + '-' + process.arch;
const binary = existsSync(resolve(src, pre, 'pty.node')) ? pre : 'build/Release';
rmSync(dst, {recursive:true, force:true});
if (existsSync(resolve(src, binary, 'pty.node'))) {
  for (const part of ['LICENSE', 'package.json', 'lib', binary]) {
    cpSync(resolve(src, part), resolve(dst, part), {
      recursive:true,
      filter:file => !/\.(?:map|ts|pdb)$|\.test\.js$|[/\\](?:obj|obj\.target|test|fixtures)$/.test(file),
    });
  }
  if (process.platform === 'darwin') chmodSync(resolve(dst, binary, 'spawn-helper'), 0o755);
} else if (['darwin','win32'].includes(process.platform)) {
  throw Error('Missing local PTY binary for ' + process.platform + '-' + process.arch);
} else {
  console.warn('Native terminal unavailable. Install node-pty for this platform to enable it.');
}
