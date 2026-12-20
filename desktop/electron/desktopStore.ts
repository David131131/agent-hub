import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DesktopIssue, Diagnostic } from '../src/shared/desktop.js';

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface WindowPlacement {
  bounds: Rect;
  fullscreen: boolean;
  maximized: boolean;
}

function valid(b?: Rect): b is Rect {
  return (
    !!b &&
    [b.x, b.y, b.width, b.height].every((n) => Number.isSafeInteger(n) && Math.abs(n) < 1_000_000) &&
    b.width > 0 &&
    b.height > 0
  );
}

export function visibleBounds(saved: Rect | undefined, workAreas: Rect[], primary: Rect) {
  const b = valid(saved) ? saved : undefined;
  let best = 0;
  let area = primary;
  if (b)
    for (const a of workAreas) {
      const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
      const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
      if (width > 0 && height > 0 && width * height > best) {
        area = a;
        best = width * height;
      }
    }
  const width = Math.min(area.width, Math.max(980, b?.width ?? 1360));
  const height = Math.min(area.height, Math.max(640, b?.height ?? 860));
  const x =
    best && b
      ? Math.min(area.x + area.width - width, Math.max(area.x, b.x))
      : area.x + Math.floor((area.width - width) / 2);
  const y =
    best && b
      ? Math.min(area.y + area.height - height, Math.max(area.y, b.y))
      : area.y + Math.floor((area.height - height) / 2);
  return { x, y, width, height };
}

function read(file: string) {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) ?? {};
  } catch {
    return {};
  }
}
function write(file: string, value: unknown) {
  writeFileSync(file + '.tmp', JSON.stringify(value), { mode: 0o600 });
  renameSync(file + '.tmp', file);
}

const issues: DesktopIssue[] = ['unexpected', 'renderer', 'main', 'utility', 'memory'];
// Construct a new record from an allowlist even when reading an older or damaged file.
// No exception strings, command lines, paths, project names, IDs, or prompts.
function diagnostic(issue: DesktopIssue, active: number, code?: number, at = Date.now()): Diagnostic {
  return {
    issue,
    at,
    active: Number.isSafeInteger(active) && active >= 0 ? Math.min(999, active) : 0,
    ...(Number.isSafeInteger(code) && Math.abs(code!) < 2 ** 32 ? { code } : {}),
  };
}

export class DesktopStore {
  placement?: WindowPlacement;
  problem?: Diagnostic;
  diagnostics: Diagnostic[] = [];
  claude = false;
  private active = -1;
  private readonly prefs: string;
  private readonly journal: string;
  constructor(folder: string) {
    try {
      mkdirSync(folder, { recursive: true, mode: 0o700 });
    } catch {
      /* preferences may be read-only */
    }
    this.prefs = join(folder, 'desktop-settings.json');
    this.journal = join(folder, 'desktop-health.json');
    const data = read(this.prefs);
    this.claude = data.claudeQuotaConsent === true;
    if (valid(data.bounds)) {
      const { x, y, width, height } = data.bounds;
      this.placement = {
        bounds: { x, y, width, height },
        fullscreen: data.fullscreen === true,
        maximized: data.maximized === true,
      };
    }
    const previous = read(this.journal);
    if (Array.isArray(previous.events)) {
      for (const row of previous.events.slice(-12)) {
        if (row && issues.includes(row.issue) && Number.isSafeInteger(row.at))
          this.diagnostics.push(diagnostic(row.issue, row.active, row.code, row.at));
      }
    }
    if (previous.open === true) this.record('unexpected', previous.active);
    this.running(0);
  }

  setConsent(enabled: boolean) {
    try {
      write(this.prefs, { ...this.placement, claudeQuotaConsent: enabled });
      this.claude = enabled;
    } catch {
      // A previously granted preference must not silently be restored on next launch.
      if (!enabled) {
        this.claude = false;
        throw new Error('本次查询已停止，但未能保存。重启前请检查用户目录权限，否则重启后可能重新开启查询。');
      }
      throw new Error('无法保存额度设置，请检查用户目录权限后重试。');
    }
  }

  remember(value: WindowPlacement) {
    if (!valid(value.bounds)) return;
    this.placement = value;
    try {
      write(this.prefs, { ...value, claudeQuotaConsent: this.claude });
    } catch {
      /* do not interrupt the worker */
    }
  }

  private flush(open = true) {
    try {
      write(this.journal, { open, active: Math.max(0, this.active), events: this.diagnostics });
    } catch {
      /* best effort */
    }
  }
  running(count: number) {
    if (count === this.active) return;
    this.active = count;
    this.flush();
  }
  record(issue: DesktopIssue, active: number, code?: number) {
    const event = diagnostic(issue, active, code);
    this.diagnostics = [...this.diagnostics.slice(-11), event];
    this.problem = event;
    this.flush();
  }
  close() {
    this.flush(false);
  }
}
