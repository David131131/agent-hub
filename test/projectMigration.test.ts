import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { existsSync, linkSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { pendingProjectData } from '../desktop/electron/projectMigration.js';
import { notePath, readNote, saveNote } from '../src/core/context.js';
import { localTeam } from '../src/core/config.js';
import { tempDir } from './helpers.js';

const fault = vi.hoisted(() => ({ failAt: '' }));
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return {
    ...fs,
    renameSync(source: string, target: string) {
      if (target === fault.failAt) throw new Error('sensitive operating system error');
      fs.renameSync(source, target);
    },
  };
});

let home: string, project: string, oldNote: string;
beforeEach(() => {
  home = tempDir();
  project = tempDir();
  vi.stubEnv('AGENT_HUB_HOME', home);
  const hash = createHash('sha256').update(project).digest('hex');
  mkdirSync(join(home, 'notes'));
  mkdirSync(join(home, 'teams'));
  oldNote = join(home, 'notes', hash + '.txt');
  fault.failAt = '';
});
afterEach(() => vi.unstubAllEnvs());

function interrupt() {
  writeFileSync(oldNote, 'private note body');
  const file = join(home, 'teams', basename(oldNote, '.txt') + '.json');
  writeFileSync(file, JSON.stringify({ enabledAgents: ['codex'], reviewer: 'codex', lead: 'codex' }));
  const data = pendingProjectData(project)!;
  fault.failAt = notePath(project);
  expect(() => data.decide('import')).toThrow();
  fault.failAt = '';
  expect(localTeam(project)?.lead).toBe('codex');
  expect(readNote(project)).toBe('');
  return pendingProjectData(project);
}

it('offers explicit continuation after an interrupted import without exposing paths or note bodies in its journal', () => {
  const pending = interrupt();
  expect(pending?.resuming).toBe(true);
  expect(pending?.remaining).toBe(1);
  expect(() => pending!.decide('fresh')).toThrow();
  const stage = join(home, readdirSync(home).find((name) => name.startsWith('.project-import-'))!);
  const journal = readFileSync(join(stage, 'manifest.json'), 'utf8');
  expect(journal).not.toContain(project);
  expect(journal).not.toContain('private note body');
  expect(readNote(project)).toBe('');
  pending!.decide('import');
  expect(readNote(project)).toBe('private note body');
  expect(readFileSync(oldNote, 'utf8')).toBe('private note body');
  expect(localTeam(project)?.lead).toBe('codex');
  expect(existsSync(stage)).toBe(false);
  expect(pendingProjectData(project)).toBeUndefined();
});

it('does not replace a new destination if it appears before continuation', () => {
  const pending = interrupt();
  expect(pending?.resuming).toBe(true);
  saveNote(project, 'new note');
  expect(() => pending!.decide('import')).toThrow('变化');
  expect(readNote(project)).toBe('new note');
  expect(readFileSync(oldNote, 'utf8')).toBe('private note body');
  pending!.decide('keep');
  expect(pendingProjectData(project)).toBeUndefined();
  expect(readNote(project)).toBe('new note');
  expect(readFileSync(oldNote, 'utf8')).toBe('private note body');
});

it('declines an unverified continuation journal without including file bodies in the error', () => {
  interrupt();
  const stage = join(home, readdirSync(home).find((name) => name.startsWith('.project-import-'))!);
  writeFileSync(join(stage, 'manifest.json'), 'private diagnostic text');
  expect(() => pendingProjectData(project)).toThrow(/^旧资料导入记录无法验证，原文件和暂存副本已保留。$/);
  expect(readNote(project)).toBe('');
  expect(readFileSync(oldNote, 'utf8')).toBe('private note body');
});

it('rechecks the selected source before copying instead of importing replacement data', () => {
  writeFileSync(oldNote, 'old text');
  const pending = pendingProjectData(project)!;
  writeFileSync(oldNote, 'replacement text');
  expect(() => pending.decide('import')).toThrow('变化');
  expect(readNote(project)).toBe('');
});

it('does not offer hard-linked private files as old project material', () => {
  const path = join(tempDir(), 'unrelated');
  writeFileSync(path, 'private');
  linkSync(path, oldNote);
  expect(pendingProjectData(project)).toBeUndefined();
});
