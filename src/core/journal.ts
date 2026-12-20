import { mkdirSync, appendFileSync, renameSync, writeFileSync, watch } from 'node:fs';
import { join } from 'node:path';
import { truncate } from './json.js';
import { activityLabel, type ToolAction } from './toolProgress.js';
import type { AgentId } from './types.js';
import type { TaskResult } from './executor.js';
import { skippedDirs } from './verification.js';

export interface WorkStep {
  time: number;
  agent: AgentId;
  label: string;
  files?: string[];
}

// One bounded, portable handoff, separated from CLI traces and private tool arguments.
export function handoff(result: TaskResult, limit = 900) {
  const files = truncate(result.filesChanged.slice(0, 12).join(', '), Math.floor(limit * 0.28));
  const text = [
    ...new Set(
      (result.error || result.text)
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ].filter((s) => !/^(?:改动的文件|修改文件)[：:]/.test(s));
  const important = text.filter((s) => /^(?:交接约定|需要注意|未验证|接口|入口|风险|注意)[：:]/.test(s));
  const body = [...important, ...text.filter((s) => !important.includes(s))].join('\n');
  const meta = [files && '文件 ' + files, result.check?.state, result.electronIssue && 'Electron 界面未验证']
    .filter(Boolean)
    .join(' · ');
  return [meta, truncate(body, Math.max(100, limit - meta.length - 2))].filter(Boolean).join('\n');
}

export function runJournal(root: string, warn: (s: string) => void) {
  const dir = join(root, 'steps');
  let warned = false;
  function safe(write: () => void) {
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      write();
    } catch (err) {
      if (!warned) warn('交接记录写入失败，任务继续执行。' + (err as Error).message);
      warned = true;
    }
  }
  return {
    step(id: string, step: WorkStep) {
      safe(() => appendFileSync(join(dir, id + '.jsonl'), JSON.stringify(step) + '\n', { mode: 0o600 }));
    },
    save(r: TaskResult) {
      safe(() => {
        const path = join(dir, r.task.id + '.md');
        const doc = [
          '# ' + r.task.id + ' · ' + r.task.title,
          r.agent + ' · ' + r.status,
          '依赖 ' + (r.task.dependsOn.join(', ') || '无'),
          '## 交接',
          handoff(r, 1600),
          '## 文件',
          ...r.filesChanged.map((f) => '- ' + f),
        ].join('\n\n');
        writeFileSync(path + '.tmp', doc + '\n', { mode: 0o600 });
        renameSync(path + '.tmp', path);
      });
    },
  };
}

// Do not copy raw model output, user code, or tool arguments to the activity UI.
export function toolActivity(chunk: string, tool?: ToolAction) {
  if (tool) return activityLabel(tool);
  // Older text-only workers can still emit these fixed progress markers.
  if (/^exec\r?$/m.test(chunk)) return '执行命令';
  if (/^file update\r?$/m.test(chunk)) return '更新文件';
  if (/^(?:apply_patch|patch applied)/im.test(chunk)) return '应用改动';
  return undefined;
}

// Native recursive events on macOS and Windows avoid scanning every worktree on the UI thread.
// Events are hints only. The final diff records authoritative changes even if watching fails.
export function trackEdits(cwd: string, report: (files: string[]) => void) {
  const pending = new Set<string>();
  let timer: NodeJS.Timeout | undefined;
  const flush = () => {
    clearTimeout(timer);
    timer = undefined;
    if (!pending.size) return;
    const paths = [...pending];
    pending.clear();
    report(paths);
  };
  try {
    const watcher = watch(
      cwd,
      {
        recursive: process.platform === 'darwin' || process.platform === 'win32',
        persistent: false,
      },
      (_, name) => {
        if (!name || pending.size >= 20) return;
        const file = name.replaceAll('\\', '/');
        if (
          file
            .split('/')
            .some(
              (part) =>
                skippedDirs.has(part) ||
                !part ||
                part === '..' ||
                /^(?:\.env(?:\..*)?|\.npmrc|\.DS_Store|.*\.(?:key|pem|p12))$/i.test(part),
            )
        )
          return;
        pending.add(file);
        timer ??= setTimeout(flush, 600);
      },
    );
    watcher.on('error', () => watcher.close());
    return () => {
      watcher.close();
      flush();
    };
  } catch {
    return () => {};
  }
}
