import { afterEach, it, expect, vi } from 'vitest';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ConfigSchema, createProject } from '../src/core/index.js';
import { tempDir } from './helpers.js';
import * as commands from '../src/core/exec.js';
import * as git from '../src/core/git.js';

afterEach(() => {
  vi.restoreAllMocks();
});
const setting = () => ConfigSchema.parse({ projectsDir: tempDir() });
it('does not create files when git cannot be run', async () => {
  const config = setting();
  vi.spyOn(commands, 'runCommand').mockResolvedValue({
    exitCode: null,
    stdout: '',
    stderr: '',
    timedOut: false,
    spawnError: 'missing git',
  } as commands.ExecResult);
  await expect(createProject('missing', config)).rejects.toThrow(/Git/);
  expect(existsSync(join(config.projectsDir, 'missing'))).toBe(false);
});
it('offers the exact directory after partial initialization and never rewrites it', async () => {
  const config = setting();
  const dir = join(config.projectsDir, 'article');
  vi.spyOn(git, 'initRepo').mockRejectedValueOnce(new Error('broken'));
  await expect(createProject({ name: 'article', context: 'hello' }, config)).rejects.toMatchObject({ createdDir: dir });
  const file = join(dir, 'PROJECT.md');
  expect(readFileSync(file, 'utf8')).toContain('hello');
  writeFileSync(file, 'personal');
  await expect(createProject({ name: 'article', initGit: false }, config)).rejects.toThrow(/已存在/);
  expect(await createProject({ name: 'article', existingDir: dir, initGit: false }, config)).toEqual(dir);
  expect(readFileSync(file, 'utf8')).toEqual('personal');
  mkdirSync(join(config.projectsDir, 'other'));
  await expect(createProject({ name: 'other', initGit: false }, config)).rejects.toThrow(/已存在/);
});
