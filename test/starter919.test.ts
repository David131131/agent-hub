import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync,
  renameSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { basename, join } from 'node:path';
import { devNull } from 'node:os';
import { git, tempDir } from './helpers.js';
import * as commands from '../src/core/exec.js';
import * as editor from '../desktop/electron/editor/index.js';
import { checkCheckout } from '../src/core/checkoutGuard.js';
import { projectKey } from '../src/core/projectIdentity.js';
import { createStarter, StarterError } from '../desktop/electron/starter/index.js';
import { pageResources, pageUrl, projectPreviews } from '../desktop/electron/projectPreview.js';

const expected = ['README.md', 'app.js', 'index.html', 'styles.css'];
const first = 'Agent-Hub-Starter';
let parent: string;
const get = (dir: string, name: string) => readFileSync(join(dir, name), 'utf8');
const directory = (dir: string) => { mkdirSync(dir); return dir; };
beforeEach(() => { parent = realpathSync(tempDir('新手 项目 919 ')); });
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(parent, { recursive: true, force: true });
});

it.each(['en', 'zh'] as const)('generates the %s site without launching anything, including detection', async lang => {
  const run = vi.spyOn(commands, 'runCommand');
  const project = await createStarter(parent, lang, false);
  const dir = join(parent, first);
  expect(project).toEqual({ dir, isGit: false, projectKey: projectKey(dir) });
  expect(readdirSync(dir).sort()).toEqual(expected);
  expect(run).not.toHaveBeenCalled();
  for (const file of expected) {
    expect(lstatSync(join(dir, file)).nlink).toBe(1);
    expect(get(dir, file)).not.toMatch(/https?:|<iframe|fetch\(|XMLHttpRequest|localStorage|navigator\./);
  }
  expect(get(dir, 'index.html')).toContain(lang === 'en' ? 'Focus Garden' : '专注花园');
  expect(get(dir, 'README.md')).toContain(lang === 'en' ? 'light and dark' : '深浅主题');
  expect((await projectPreviews(dir)).entries.map(file => file.name)).toEqual(['index.html', 'README.md']);
  for (const interactive of [false, true]) {
    const site = await pageResources(dir, 'index.html', 'example', interactive);
    const page = await site.respond(new Request(site.url));
    expect(page.status).toEqual(200);
    expect(page.headers.get('Content-Security-Policy')).toContain(interactive ? "script-src 'self'" : "script-src 'none'");
    const resource = (file: string) => site.respond(new Request(pageUrl('example', file)));
    expect((await resource('styles.css')).status).toEqual(200);
    expect((await resource('app.js')).status).toEqual(interactive ? 200 : 403);
    expect((await resource('README.md')).status).toEqual(403);
  }
});

it('makes a clean, portable initial commit with no global config, author or signing requirements', async () => {
  const global = join(parent, 'user.gitconfig');
  const hooks = directory(join(parent, 'hooks'));
  const marker = join(hooks, 'pre-commit');
  writeFileSync(marker, '#!/bin/sh\nexit 23\n');
  chmodSync(marker, 0o755);
  const env = '[commit]\n\tgpgSign = true\n[core]\n\thooksPath = "' + hooks.replaceAll('\\', '/') + '"\n';
  writeFileSync(global, env);
  const empty = directory(join(parent, 'unrelated'));
  const run = vi.spyOn(commands, 'runCommand');
  vi.stubEnv('GIT_CONFIG_GLOBAL', global);
  vi.stubEnv('GIT_DIR', empty);
  vi.stubEnv('GIT_WORK_TREE', empty);
  vi.stubEnv('GIT_TEMPLATE_DIR', hooks);
  vi.stubEnv('GIT_AUTHOR_EMAIL', 'fake@example.invalid');
  const project = await createStarter(parent, 'en');
  vi.unstubAllEnvs();
  expect(project.isGit).toBe(true);
  expect(readFileSync(global, 'utf8')).toBe(env);
  expect(readdirSync(empty)).toEqual([]);
  for (const [file, args, options] of run.mock.calls) {
    if (file.endsWith('xcode-select')) continue;
    expect(args).toContain('core.hooksPath=' + devNull);
    expect(options?.env?.GIT_CONFIG_GLOBAL).toBe(process.platform === 'win32' ? 'NUL' : devNull);
    expect(options?.env?.GIT_TEMPLATE_DIR).toBeUndefined();
    expect(options?.env?.GIT_DIR).toBeUndefined();
  }
  const moved = join(parent, '移动 后');
  renameSync(project.dir, moved);
  expect(git(moved, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('main');
  expect(git(moved, 'rev-list', '--count', 'HEAD')).toBe('1');
  expect(git(moved, 'log', '-1', '--format=%ae')).toBe('agent-hub@localhost');
  expect(git(moved, 'status', '--porcelain')).toBe('');
  expect(git(moved, 'ls-tree', '-r', '--name-only', 'HEAD').split('\n')).toEqual(expected);
  expect(git(moved, 'remote')).toBe('');
});

it('can apply and undo a first change without broadening private user files', async () => {
  const { dir } = await createStarter(parent, 'zh');
  const base=git(dir,'rev-parse','HEAD');
  const copy=join(parent,'worker');
  git(dir,'worktree','add','--detach',copy,base);
  for(const path of expected) writeFileSync(join(copy,path), get(copy,path)+'\n');
  git(copy,'commit','-am','first task');
  const head=git(copy,'rev-parse','HEAD');
  if (process.platform!=='win32') expect(lstatSync(dir).mode & 0o077).toBe(0);
  await checkCheckout(dir,base,head);
  const personal=await editor.saveEditorFile(dir,{path:'notes.md',revision:null,text:'note'},async()=>{});
  if (process.platform!=='win32') expect(lstatSync(join(dir,personal.path)).mode & 0o077).toBe(0);
  git(dir,'merge','--ff-only',head);
  await checkCheckout(dir,head,base);
  expect(get(dir,'notes.md')).toBe('note');
},20000);

it('preserves the same four usable files when Git is missing', async () => {
  vi.stubEnv('PATH', '');
  const project = await createStarter(parent, 'zh');
  expect(project.isGit).toBe(false);
  expect(readdirSync(project.dir).sort()).toEqual(expected);
});

it.each(['init', 'add', 'commit'])('leaves no partial metadata on a failed Git %s', async step => {
  const command = commands.runCommand;
  vi.spyOn(commands, 'runCommand').mockImplementation(async (file, args, options) =>
    args.includes(step) ? { exitCode: 1, timedOut: false, aborted: false, stdout: '', stderr: '', durationMs: 1 }
      : command(file, args, options));
  const result = await createStarter(parent, 'en');
  expect(result.isGit).toEqual(false);
  expect(readdirSync(result.dir).sort()).toEqual(expected);
});

it('claims a fresh directory under contention, skipping existing files and folders', async () => {
  const original = directory(join(parent, first));
  writeFileSync(join(original, 'index.html'), 'mine');
  writeFileSync(join(parent, first + '-2'), 'untouched');
  const sites = await Promise.all(Array.from({ length: 4 }, () => createStarter(parent, 'en', false)));
  expect(sites.map(item => basename(item.dir)).sort()).toEqual([3, 4, 5, 6].map(n => first + '-' + n));
  expect(new Set(sites.map(item => item.projectKey)).size).toBe(4);
  expect(get(original, 'index.html')).toBe('mine');
  expect(get(parent, first + '-2')).toBe('untouched');
});

it('skips a linked name and rejects a linked destination', async () => {
  const other = directory(join(parent, 'elsewhere'));
  const alias = join(parent, first);
  symlinkSync(other, alias, process.platform === 'win32' ? 'junction' : 'dir');
  await expect(createStarter(alias, 'en', false)).rejects.toMatchObject({ code: 'location' });
  expect((await createStarter(parent, 'en', false)).dir).toBe(join(parent, first + '-2'));
  expect(readdirSync(other)).toEqual([]);
});

it('rejects an invalid location or language before writes', async () => {
  for (const invalid of ['.', '', join(parent, 'missing')]) {
    await expect(createStarter(invalid, 'zh')).rejects.toMatchObject({ code: 'location' });
  }
  await expect(createStarter(parent, 'bad' as 'en')).rejects.toBeInstanceOf(StarterError);
  expect(readdirSync(parent)).toEqual([]);
});

it.each(['worktree', 'normal', 'bare'])('refuses to nest under a %s repository even with Git disabled', async kind => {
  if (kind === 'worktree') writeFileSync(join(parent, '.git'), 'gitdir: ../other');
  if (kind === 'normal') directory(join(parent, '.git'));
  if (kind === 'bare') git(parent, 'init', '--bare', '-b', 'main');
  const sub = directory(join(parent, 'sub'));
  await expect(createStarter(sub, 'en', false)).rejects.toMatchObject({ code: 'nested' });
  expect(readdirSync(sub)).toEqual([]);
});

it('does not overwrite a late file or roll back anyone else’s changes', async () => {
  const save = editor.saveEditorFile;
  vi.spyOn(editor, 'saveEditorFile').mockImplementation(async (dir, input, validate) => {
    if (input.path === 'app.js') {
      writeFileSync(join(dir, 'styles.css'), 'edited');
      writeFileSync(join(dir, 'app.js'), 'new');
    }
    return save(dir, input, validate);
  });
  await expect(createStarter(parent, 'en')).rejects.toMatchObject({ code: 'create' });
  const dir = join(parent, first);
  expect(get(dir, 'app.js')).toBe('new');
  expect(get(dir, 'styles.css')).toBe('edited');
  expect(readdirSync(dir).sort()).toEqual(['app.js', 'styles.css']);
});

it('refuses a directory replaced while its baseline is being prepared', async () => {
  const original = commands.runCommand;
  const dir = join(parent, first);
  vi.spyOn(commands, 'runCommand').mockImplementation(async (exe, args, options) => {
    const result = await original(exe, args, options);
    if (args.includes('init')) {
      renameSync(dir, join(parent, 'moved'));
      directory(dir);
      writeFileSync(join(dir, 'mine'), 'keep');
    }
    return result;
  });
  await expect(createStarter(parent, 'zh')).rejects.toMatchObject({ code: 'location' });
  expect(readdirSync(dir)).toEqual(['mine']);
});

it('refuses a foreign source file introduced after the user approved the sample', async () => {
  const command = commands.runCommand;
  const dir = join(parent, first);
  vi.spyOn(commands, 'runCommand').mockImplementation(async (file, args, options) => {
    const result = await command(file, args, options);
    if (args.includes('init')) writeFileSync(join(dir, 'extra.md'), 'not in the sample');
    return result;
  });
  await expect(createStarter(parent, 'en')).rejects.toMatchObject({ code: 'create' });
  expect(get(dir, 'extra.md')).toBe('not in the sample');
  expect(existsSync(join(dir, '.git'))).toBe(false);
});

it('rejects changes to the private Git config before commit', async () => {
  const command = commands.runCommand;
  const calls: string[][] = [];
  vi.spyOn(commands, 'runCommand').mockImplementation(async (file, args, options) => {
    calls.push(args);
    const result = await command(file, args, options);
    if (args.includes('add')) {
      const marker = args.find(arg => arg.startsWith('--git-dir='))!.slice('--git-dir='.length);
      writeFileSync(join(marker, 'config'), '[core]\\n\\tbare = true\\n');
    }
    return result;
  });
  await expect(createStarter(parent, 'en')).rejects.toMatchObject({ code: 'create' });
  expect(calls.some(args => args.includes('commit'))).toBe(false);
  expect(existsSync(join(parent, first, '.git'))).toBe(false);
});

it('rejects a private Git directory replaced by an unrelated one before staging', async () => {
  const command = commands.runCommand;
  const dir = join(parent, first);
  const other = directory(join(parent, 'other'));
  git(other, 'init', '-b', 'main');
  vi.spyOn(commands, 'runCommand').mockImplementation(async (file, args, options) => {
    const result = await command(file, args, options);
    if (args.includes('init')) {
      const marker = join(options!.cwd!, '.git');
      renameSync(marker, join(parent, 'original'));
      symlinkSync(join(other, '.git'), marker, process.platform === 'win32' ? 'junction' : 'dir');
    }
    return result;
  });
  await expect(createStarter(parent, 'zh')).rejects.toMatchObject({ code: 'create' });
  expect(existsSync(join(dir, '.git'))).toBe(false);
  expect(existsSync(join(other, '.git/index'))).toBe(false);
});
