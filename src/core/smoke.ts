import { checkEnvironment } from './checkEnvironment.js';
import { createServer } from 'node:net';
import { get } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { runCommand } from './exec.js';
import type { Check } from './verification.js';

const host = '127.0.0.1';

function freePort() {
  return new Promise<number>((resolve, reject) => {
    const socket = createServer();
    socket.once('error', reject);
    socket.listen(0, host, () => {
      const address = socket.address();
      socket.close(() => {
        if (address && typeof address === 'object') resolve(address.port);
        else reject(new Error('未分配本地端口'));
      });
    });
  });
}

function probe(port: number) {
  return new Promise<number>((resolve) => {
    const req = get({ host, port, path: '/', timeout: 750 }, (response) => {
      response.destroy();
      resolve(response.statusCode ?? 0);
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(0));
  });
}

/** Probe only simple Node HTTP entries that take HOST and PORT from the environment. */
export async function smoke(
  dir: string,
  entry: string,
  name: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<Check> {
  const start = Date.now();
  let port: number;
  try {
    port = await freePort();
  } catch {
    return { name, state: 'skipped', detail: '无法分配本地测试端口' };
  }
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  let exited = false;
  const child = runCommand('node', [entry], {
    cwd: dir,
    signal: controller.signal,
    timeoutMs,
    maxOutputChars: 2000,
    env: { ...checkEnvironment(), HOST: host, PORT: String(port) },
  }).finally(() => {
    exited = true;
  });
  let status = 0;
  try {
    while (!signal?.aborted && !exited && Date.now() - start < timeoutMs) {
      await delay(120);
      if (!exited) status = await probe(port);
      if (status) break;
    }
  } finally {
    abort();
    signal?.removeEventListener('abort', abort);
  }
  const result = await child;
  return {
    name,
    state: signal?.aborted || result.spawnError ? 'skipped' : status && status < 500 ? 'passed' : 'failed',
    detail: status ? 'HTTP ' + status : result.spawnError || result.stderr.trim() || '启动检查未收到 HTTP 响应',
    durationMs: Date.now() - start,
  };
}
