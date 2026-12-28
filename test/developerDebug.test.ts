import { expect, it } from 'vitest';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { validateIpc } from '../desktop/electron/ipcValidation.js';
import { pageScript, breakpointPosition, position } from '../desktop/electron/development/source.js';
import { projectEnvironment } from '../desktop/electron/development/environment.js';
import { tempDir } from './helpers.js';
const url = new URL('http://127.0.0.1:59766/index.html');
const origin = url.origin;
const source = { dir: '/example', projectKey: 'e'.repeat(64) };
const token = randomUUID();

it('limits inspection to constrained controls on one specific page', () => {
  const valid = (cmd: unknown) => validateIpc('hub:debugPage', [source, token, cmd]);
  valid({ type: 'attach', exceptions: true });
  valid({ type: 'control', action: 'over', pauseId: 1 });
  valid({ type: 'breakpoints', paths: [{ path: 'src/app.ts', line: 3 }], exceptions: false });
  for (const bad of [
    { type: 'attach', exceptions: true, url: 'file:///something' },
    { type: 'control', action: 'eval' },
    { type: 'read', expression: 'anything' },
    { type: 'Runtime.evaluate' },
    { type: 'control', action: 'into', args: [] },
    { type: 'breakpoints', paths: [{ path: '../parent', line: 1 }], exceptions: true },
    { type: 'breakpoints', paths: Array(25).fill({ path: 'index.html', line: 3 }), exceptions: true },
  ]) {
    expect(() => valid(bad)).toThrow();
  }
});
it('resolves only scripts on this origin and respects nested static HTML directories', () => {
  for (const bad of [
    'file:///app.js',
    'http://127.0.0.1:59767/app.js',
    origin + '/node_modules/code.js',
    origin + '/.env',
    origin + '/%2E%2E%2Fsecret',
    origin + '/src/%00.js',
    origin + '/@fs/file.ts',
    'ws://127.0.0.1:59766/script.js',
  ])
    expect(pageScript(url, '', bad)).toBeUndefined();
  const staticPage = new URL('hub-preview://app/index.html');
  expect(pageScript(staticPage, 'web/', staticPage.href)?.path).toBe('web/index.html');
  expect(pageScript(staticPage, 'web/', 'hub-preview://app/scripts/main.js')?.path).toBe('web/scripts/main.js');
  expect(pageScript(staticPage, 'web/', 'hub-preview://other/scripts/main.js')).toBeUndefined();
});
it('maps exact positions both ways using only a bounded inline map', () => {
  const map = (name: string) =>
    'data:application/json;base64,' +
    Buffer.from(
      JSON.stringify({
        version: 3,
        sources: [name],
        names: [],
        mappings: ';;AAEA;AACA',
      }),
    ).toString('base64');
  const script = pageScript(url, '', origin + '/src/app.ts?v=abc', map('app.ts'))!;
  expect(script.map).toBeTruthy();
  expect(position(script, 2, 0)).toEqual({ path: 'src/app.ts', line: 3, column: 1 });
  expect(breakpointPosition(script, 4)).toEqual({ lineNumber: 3, columnNumber: 0 });
  expect(pageScript(url, '', origin + '/src/app.ts', map('else.ts'))!.map).toBeUndefined();
  expect(pageScript(url, '', origin + '/src/app.ts', 'http://example.invalid/test')!.map).toBeUndefined();
});
it('reports dependency presence without running scripts or following custom package paths', async () => {
  const root = realpathSync(tempDir());
  try {
    mkdirSync(join(root, 'node_modules/lib'), { recursive: true });
    writeFileSync(join(root, 'node_modules/lib/package.json'), '{}');
    writeFileSync(join(root, 'pnpm-lock.yaml'), '');
    writeFileSync(
      join(root, 'package.json'),
      JSON.stringify({
        dependencies: { lib: '*', missing: '*', '../not-a-package': '*' },
        scripts: { install: 'exit 88' },
      }),
    );
    expect(await projectEnvironment(root, { source: 'system', node: '22.1', npm: '10' })).toMatchObject({
      node: '22.1',
      npm: '10',
      lockfiles: ['pnpm-lock.yaml'],
      packages: { found: 1, missing: ['missing'], partial: true },
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
