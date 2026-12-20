import { agentMeta, isAgentId } from './registry.js';
import { canonicalPath } from './windowsPaths.js';
import { projectKey } from './projectIdentity.js';
import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export function hubHome(): string {
  return process.env.AGENT_HUB_HOME ?? join(homedir(), '.agent-hub');
}

export function atomicJson(path: string, data: unknown) {
  const json = JSON.stringify(data, null, 2) + '\n';
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = path + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(tmp, json, { flag: 'wx', mode: 0o600, flush: true });
    renameSync(tmp, path);
  } finally {
    rmSync(tmp, { force: true });
  }
}

type Raw = Record<string, unknown>;
export function isRecord(x: unknown): x is Raw {
  return (
    x !== null &&
    typeof x === 'object' &&
    !Array.isArray(x) &&
    (Object.getPrototypeOf(x) === Object.prototype || Object.getPrototypeOf(x) === null)
  );
}
export function checkConfigInput(raw: unknown): asserts raw is Raw {
  if (!isRecord(raw)) throw new Error('配置必须为 JSON 对象。');
  function visit(v: unknown, depth = 0) {
    if (depth > 32) throw new Error('配置嵌套层级过多。');
    if (v === null || typeof v !== 'object') return;
    if (!Array.isArray(v) && !isRecord(v)) throw new Error('不支持的配置对象。');
    for (const [key, value] of Object.entries(v)) {
      if (['__proto__', 'prototype', 'constructor'].includes(key)) throw new Error('不允许的配置键 ' + key);
      visit(value, depth + 1);
    }
  }
  visit(raw);
}

export function deepMerge(a: Raw, b: Raw): Raw {
  checkConfigInput(a);
  checkConfigInput(b);
  function merge(left: Raw, right: Raw): Raw {
    const result = { ...left };
    for (const [k, v] of Object.entries(right)) {
      const prev = result[k];
      result[k] = isRecord(v) && isRecord(prev) ? merge(prev, v) : v;
    }
    return result;
  }
  return merge(a, b);
}

const hash = (text: string) => createHash('sha256').update(text).digest('hex');
function readFile(path: string) {
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > 1024 * 1024) throw new Error('配置必须是 1 MB 以内的普通文件。');
    return readFileSync(fd, 'utf8');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return undefined;
    if (code === 'ELOOP') throw new Error('拒绝读取符号链接配置文件 ' + path);
    throw error;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
export function backupInvalidJson(path: string, text: string) {
  const dir = join(hubHome(), 'backups');
  const file = join(dir, 'invalid-' + hash(path + '\0' + text).slice(0, 24) + '.json');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    writeFileSync(file, text, { flag: 'wx', mode: 0o600 });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
  }
  return file;
}

function parse(text: string, path: string) {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    const backup = backupInvalidJson(path, text);
    throw new Error('配置文件不是有效的 JSON，请修复后重试。' + path + '，原文已备份至 ' + backup);
  }
  checkConfigInput(data);
  return data;
}
export function readJson(path: string): Raw {
  const text = readFile(path);
  return text === undefined ? {} : parse(text, path);
}

// Repository preferences may influence scheduling. Execution settings need a separate,
// local decision. Unknown keys are denied so new settings cannot silently become trusted.
const preferences = new Set([
  'lead',
  'reviewer',
  'review',
  'enabledAgents',
  'routing',
  'smartRouting',
  'trustLeadAgentChoice',
  'fallbackOrder',
  'compactContext',
  'parallelWorkers',
  'concurrency',
  'adaptivePlanning',
  'maxTaskRetries',
  'taskTimeoutMinutes',
]);
function limitProject(raw: Raw) {
  const safe: Raw = {};
  const blocked: string[] = [];
  for (const [key, value] of Object.entries(raw)) {
    // A cloned repository cannot opt the user into a separately billed provider.
    if (key === 'enabledAgents' && Array.isArray(value) && value.some((id) => isAgentId(id) && agentMeta(id).optIn)) {
      blocked.push(key);
      const existing = value.filter((id) => isAgentId(id) && !agentMeta(id).optIn);
      if (existing.length) safe[key] = existing;
    } else if (preferences.has(key)) safe[key] = value;
    else if (key === 'agents' && isRecord(value)) {
      const agents: Raw = {};
      for (const [id, opts] of Object.entries(value)) {
        if (!isRecord(opts) || !isAgentId(id)) {
          blocked.push('agents.' + id);
          continue;
        }
        const allowed: Raw = {};
        for (const [k, v] of Object.entries(opts)) {
          if (
            (k === 'model' || k === 'effort') &&
            typeof v === 'string' &&
            /^(?:[a-z0-9][a-z0-9_./:+-]{0,199})?$/i.test(v)
          )
            allowed[k] = v;
          else blocked.push('agents.' + id + '.' + k);
        }
        agents[id] = allowed;
      }
      safe.agents = agents;
    } else if (key === 'verification' && isRecord(value)) {
      const checks: Raw = {};
      for (const [k, v] of Object.entries(value)) {
        if (['maxRepairRounds', 'repairAgent', 'timeoutSeconds'].includes(k) || (k === 'enabled' && v === true))
          checks[k] = v;
        else blocked.push('verification.' + k);
      }
      safe.verification = checks;
    } else blocked.push(key);
  }
  return { safe, blocked };
}

export type ProjectTrust = { fingerprint: string; fields: string[]; status: 'pending' | 'restricted' | 'trusted' };
function decisionPath(key: string) {
  return join(hubHome(), 'trust', key + '.json');
}
export function projectConfig(dir: string): { raw: Raw | null; effective: Raw; trust?: ProjectTrust } {
  const path = join(dir, '.agent-hub.json');
  const text = readFile(path);
  if (text === undefined) return { raw: null, effective: {} };
  const raw = parse(text, path);
  const { safe, blocked } = limitProject(raw);
  if (!blocked.length) return { raw, effective: safe };
  const key = projectKey(dir);
  const fingerprint = hash(key + '\0' + text);
  let saved: Raw = {};
  try {
    saved = readJson(decisionPath(key));
  } catch {
    /* damaged decisions never grant trust */
  }
  const status = saved.fingerprint !== fingerprint ? 'pending' : saved.trusted === true ? 'trusted' : 'restricted';
  return { raw, effective: status === 'trusted' ? raw : safe, trust: { fingerprint, fields: blocked, status } };
}
export function decideProjectConfig(dir: string, fingerprint: string, trusted: boolean) {
  const root = canonicalPath(dir);
  const key = projectKey(root);
  const current = projectConfig(root).trust;
  if (!current || current.fingerprint !== fingerprint || typeof trusted !== 'boolean')
    throw new Error('项目配置已改变，请重新检查后再确认。');
  atomicJson(decisionPath(key), { fingerprint, trusted });
}
