import { expect, it } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FileChecks, taskCheck } from '../src/core/verification.js';
import { tempDir } from './helpers.js';

it('reuses only successful pure checks on the same relative path with identical bytes within a run', () => {
  const cache = new FileChecks();
  for (const dir of [tempDir(), tempDir()]) {
    writeFileSync(join(dir, 'data.json'), '{"a":1}');
    expect(taskCheck(dir, ['data.json'], cache).state).toBe('passed');
  }
  expect(cache.hits).toBe(1);
  const dir = tempDir();
  writeFileSync(join(dir, 'data.json'), '{"a" 1}');
  expect(taskCheck(dir, ['data.json'], cache).state).toBe('failed');
  expect(taskCheck(dir, ['data.json'], cache).state).toBe('failed');
  writeFileSync(join(dir, 'tsconfig.json'), '{"a" 1}');
  expect(taskCheck(dir, ['tsconfig.json'], cache).state).toBe('passed');
  expect(taskCheck(dir, ['data.json'], cache).state).toBe('failed');
  expect(cache.hits).toBe(1);
});

it('always rechecks resources when HTML itself is unchanged', () => {
  const cache = new FileChecks();
  const page = '<img src="logo.png">';
  const a = tempDir(), b = tempDir();
  writeFileSync(join(a, 'logo.png'), 'image');
  for (const dir of [a, b]) writeFileSync(join(dir, 'index.html'), page);
  expect(taskCheck(a, ['index.html'], cache).state).toBe('passed');
  expect(taskCheck(b, ['index.html'], cache).detail).toContain('logo.png');
  expect(cache.hits).toBe(0);
});
