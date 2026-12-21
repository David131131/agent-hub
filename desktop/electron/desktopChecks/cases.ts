import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { atomicJson, hubHome, readJson } from '../../../src/core/configFiles.js';
import { assertProject, projectKey } from '../../../src/core/projectIdentity.js';
import {
  MAX_SAVED_CASES,
  validCaseName,
  type DesktopCaseChange,
  type SavedCase,
} from '../../src/shared/desktopCases.js';
import { desktopPlan } from './schema.js';

const name = z.string().refine(validCaseName);
const time = z.number().int().positive().max(8640000000000000);
export const changeSchema = z.union([
  z.object({ name, steps: desktopPlan, expectedUpdatedAt: time.optional() }).strict(),
  z.object({ name, remove: z.literal(true), expectedUpdatedAt: time }).strict(),
]);
const collection = z
  .object({
    project: z.string(),
    revision: time.optional(),
    cases: z.array(z.object({ name, steps: desktopPlan, updatedAt: time }).strict()).max(MAX_SAVED_CASES),
  })
  .strict();

function readCases(folder: string, path: string, key: string): { cases: SavedCase[]; revision?: number } {
  const parent = lstatSync(folder, { throwIfNoEntry: false });
  if (!parent) return { cases: [] };
  if (!parent.isDirectory()) throw Error('用例存储目录无效，请检查本机存储。');
  const file = lstatSync(path, { throwIfNoEntry: false });
  if (!file) return { cases: [] };
  if (!file.isFile() || file.nlink !== 1 || file.size > 256 * 1024)
    throw Error('用例文件须为 256 KB 以内的独立普通文件。');
  const parsed = collection.safeParse(readJson(path));
  if (
    !parsed.success ||
    parsed.data.project !== key ||
    new Set(parsed.data.cases.map((c) => c.name)).size !== parsed.data.cases.length
  )
    throw Error('用例记录损坏或来自其他项目，已保留原文件。');
  return parsed.data;
}

// Only the main process accesses the store. Keep read/check/write synchronous
// across IPC calls, including when two project dialogs edit the same case.
export function desktopCases(dir: string, change?: DesktopCaseChange): SavedCase[] {
  const key = projectKey(dir);
  const folder = join(hubHome(), 'desktop-cases');
  const path = join(folder, key + '.json');
  const { cases: rows, revision = 0 } = readCases(folder, path, key);
  if (change === undefined) return rows;
  const input = changeSchema.parse(change);
  const old = rows.find((row) => row.name === input.name);
  if (old?.updatedAt !== input.expectedUpdatedAt) throw Error('用例已变更，请重新打开项目用例后核对。');
  const next = rows.filter((row) => row !== old);
  // Retain the last revision even for empty collections, so deleting and
  // recreating a case cannot revive a previous dialog's confirmation.
  const updatedAt = time.parse(Math.max(Date.now(), revision + 1, ...rows.map((row) => row.updatedAt + 1)));
  if ('steps' in input) {
    if (next.length >= MAX_SAVED_CASES)
      throw Error('本项目已保存 ' + MAX_SAVED_CASES + ' 套用例，请先删除不再使用的用例。');
    next.unshift({ name: input.name, steps: input.steps, updatedAt });
  }
  assertProject(dir, key);
  atomicJson(path, { project: key, revision: updatedAt, cases: next });
  return next;
}
