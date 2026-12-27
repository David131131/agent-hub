import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Workspace } from '../hubTools/workspace.js';
import { relativeName } from '../hubTools/safety.js';
import type { Check } from '../verification.js';
import { parseStatic, type Kind, type Resource } from './parse.js';
import { ClassicScriptChecks } from '../verification915/reuse/index.js';

type Parsed = ReturnType<typeof parseStatic>;

// Shared by one job's file checks, never global. A hit only avoids parsing:
// each pass still resolves every edge and reads and hashes each text dependency.
export class SiteCache {
  readonly classic = new ClassicScriptChecks();
  private readonly entries = new Map<string, { hash: string; result: Parsed }>();
  hits = 0;
  parsed = 0;

  inspect(file: string, kind: Exclude<Kind, 'asset'>, text: string) {
    const key = kind + ':' + file;
    const hash = createHash('sha256').update(text).digest('hex');
    const previous = this.entries.get(key);
    if (previous?.hash === hash) {
      this.hits++;
      return previous.result;
    }
    this.parsed++;
    const result = parseStatic(file, kind, text, this.classic);
    if (!result.failures.length && !result.limited && result.refs.length <= 256) {
      if (this.entries.size >= 128) this.entries.delete(this.entries.keys().next().value!);
      this.entries.set(key, { hash, result });
    }
    return result;
  }
}

export function staticSite(
  dir: string,
  files: readonly string[],
  cache = new SiteCache(),
  signal = new AbortController().signal,
): Check | undefined {
  if (!files.length || existsSync(join(dir, 'package.json'))) return;
  const name = '静态入口与本地资源';
  const queue: (Resource & { owner?: string })[] = [];
  const seen = new Set<string>(), problems = new Set<string>();
  const hits = cache.hits;
  let limited = false, bytes = 0, pages = 0, scripts = 0, modules = 0, external = 0, dynamic = 0;
  function add(item: Resource, owner?: string) {
    const key = item.kind + ':' + item.file;
    if (seen.has(key)) return;
    if (seen.size >= 512) { limited = true; return; }
    seen.add(key);
    queue.push({ ...item, owner });
  }
  try {
    const workspace = new Workspace(dir, signal);
    for (const file of files) {
      if (signal.aborted || seen.size >= 512) { limited = true; break; }
      if (!/\.html?$/i.test(file)) continue;
      // Omit deleted pages as roots. References to one are still checked.
      try {
        const path = relativeName(file);
        if (workspace.info(path)) add({ file: path, kind: 'html' });
      } catch {
        limited = true;
      }
    }
    for (const { file, kind, owner } of queue) {
      if (signal.aborted) break;
      try {
        const stat = workspace.info(file);
        if (!stat?.isFile()) {
          problems.add((owner ?? '入口') + ' 缺少资源 ' + file);
          continue;
        }
        if (kind === 'asset') continue;
        if (stat.size > 1048576n || bytes + Number(stat.size) > 8388608) {
          limited = true;
          continue;
        }
        const { text } = workspace.read(file);
        bytes += Number(stat.size);
        const result = cache.inspect(file, kind, text);
        if (kind === 'html') pages++;
        for (const failure of result.failures) problems.add(file + ' ' + failure);
        for (const ref of result.refs) add(ref, file);
        external += result.external;
        scripts += result.scripts;
        modules += result.modules;
        dynamic += result.dynamic;
        limited ||= result.limited;
      } catch {
        // Never follow links, probe restricted names or expose OS diagnostics.
        limited = true;
      }
    }
    workspace.guard();
  } catch {
    limited = true;
  }
  if (!pages && !limited && !problems.size) return;
  const scope = [
    external && '外链 ' + external + ' 个未访问',
    modules && '模块脚本 ' + modules + ' 段未解析',
    dynamic && '动态引用 ' + dynamic + ' 个未核对',
    limited && '部分文件受限或超出检查范围',
    '仅静态检查，未验证画面与交互',
  ].filter(Boolean).join(' · ');
  const issues = [...problems];
  if (issues.length) {
    // Keep baseline comparison stable even with more issues than can be shown.
    const rest = issues.length <= 8 ? '' : ' · 共 ' + issues.length + ' 项 ' +
      createHash('sha256').update(JSON.stringify(issues)).digest('hex').slice(0, 16);
    return { name, state: 'failed', detail: issues.slice(0, 8).join('\n') + rest + '\n' + scope };
  }
  const reused = cache.hits - hits;
  const stats = '页面 ' + pages + ' 个 · 经典脚本语法 ' + scripts + ' 段' + (reused ? ' · 复用解析 ' + reused + ' 项' : '');
  return { name, state: limited ? 'skipped' : 'passed', detail: stats + ' · ' + scope };
}
