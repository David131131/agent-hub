import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { createServer } from 'vite';

const root = resolve(import.meta.dirname, '..');

async function main() {
  const server = await createServer({
    configFile: resolve(root, 'vite.config.ts'),
    root,
    server: { port: 5173 },
  });
  await server.listen();
  const address = server.httpServer?.address();
  const port = typeof address === 'object' && address ? address.port : 5173;
  const url = `http://localhost:${port}`;
  console.log(`[desktop] Vite dev server ready at ${url}`);

  // Build main + preload once before opening Electron.
  await new Promise((res, rej) => {
    const b = spawn(process.execPath, [resolve(root, 'scripts/build-electron.mjs')], {
      cwd: root,
      stdio: 'inherit',
    });
    b.on('exit', (code) => (code === 0 ? res() : rej(new Error(`electron build failed (${code})`))));
  });

  const electronBin = resolve(root, 'node_modules/.bin/electron');
  const app = spawn(electronBin, ['.'], {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, VITE_DEV_SERVER_URL: url },
  });

  const cleanup = () => {
    server.close();
    if (app.exitCode === null) app.kill('SIGTERM');
  };
  process.on('SIGINT', cleanup);
  process.on('SIGTERM', cleanup);
  app.on('exit', (code) => {
    server.close();
    process.exit(code ?? 0);
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
