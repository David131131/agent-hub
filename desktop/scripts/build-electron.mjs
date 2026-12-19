import { build } from 'esbuild';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const outDir = resolve(root, 'dist-electron');
mkdirSync(outDir, { recursive: true });

const shared = {
  bundle: true,
  platform: 'node',
  target: 'node20',
  sourcemap: true,
  external: ['electron'],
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

// Preload script bundled as CJS for full compatibility with Electron sandboxed renderers.
await build({
  ...shared,
  entryPoints: [resolve(root, 'electron/preload.ts')],
  outfile: resolve(outDir, 'preload.cjs'),
  format: 'cjs',
});
