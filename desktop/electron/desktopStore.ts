import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { languageOf, type Language } from '../src/i18n/index.js';
import { atomicJson as write } from '../../src/core/configFiles.js';
import type { DesktopIssue, Diagnostic, DiagnosticPhase } from '../src/shared/desktop.js';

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
  let fd: number | undefined;
  try {
    const original = lstatSync(file);
    if (!original.isFile() || original.nlink !== 1 || original.size > 32_768) return {};
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = fstatSync(fd);
    if (!info.isFile() || info.nlink !== 1 || info.ino !== original.ino ||
        info.dev !== original.dev || info.size !== original.size) return {};
    const bytes = Buffer.alloc(info.size);
    if (readSync(fd, bytes, 0, bytes.length, 0) !== bytes.length) return {};
    return JSON.parse(bytes.toString('utf8')) ?? {};
  } catch {
    return {};
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

const issues: DesktopIssue[] = ['unexpected', 'renderer', 'main', 'utility', 'memory'];
const phases: DiagnosticPhase[] = ['idle', 'thinking', 'meeting', 'running', 'reviewing', 'mixed'];
const activeCount = (n: number) => Number.isSafeInteger(n) && n >= 0 ? Math.min(999, n) : 0;
// Construct a new record from an allowlist even when reading an older or damaged file.
// No exception strings, command lines, paths, project names, IDs, or prompts.
function diagnostic(issue: DesktopIssue, active: number, context: Partial<Diagnostic>, code?: number, at = Date.now()): Diagnostic {
  const { phase, uptimeMinutes } = context;
  return {
    issue,
    at,
    active: activeCount(active),
    ...(phase && phases.includes(phase) ? { phase } : {}),
    ...(Number.isSafeInteger(uptimeMinutes) && uptimeMinutes! >= 0 ? { uptimeMinutes } : {}),
    ...(Number.isSafeInteger(code) && Math.abs(code!) < 2 ** 32 ? { code } : {}),
  };
}

export class DesktopStore {
  language: Language;
  placement?: WindowPlacement;
  problem?: Diagnostic;
  diagnostics: Diagnostic[] = [];
  claude = false;
  private active = -1;
  private phase?: DiagnosticPhase;
  private readonly started = Date.now();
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
    this.language = languageOf(data.language);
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
        if (row && issues.includes(row.issue) && Number.isSafeInteger(row.at) && row.at >= 0 && row.at <= 8.64e15)
          this.diagnostics.push(diagnostic(row.issue, row.active, row, row.code, row.at));
      }
    }
    if (previous.open === true) this.add(diagnostic('unexpected', previous.active, previous));
    this.running(0);
  }

  private savePreferences(language: Language, claudeQuotaConsent: boolean) {
    write(this.prefs, { ...this.placement, language, claudeQuotaConsent });
  }

  setLanguage(language: Language) {
    this.savePreferences(language, this.claude);
    this.language = language;
  }

  setConsent(enabled: boolean) {
    try {
      this.savePreferences(this.language, enabled);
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
      this.savePreferences(this.language, this.claude);
    } catch {
      /* do not interrupt the worker */
    }
  }

  private context() {
    return { phase: this.phase, uptimeMinutes: Math.max(0, Math.floor((Date.now() - this.started) / 60_000)) };
  }
  private flush(open = true) {
    try {
      write(this.journal, { open, active: activeCount(this.active), ...this.context(), events: this.diagnostics });
    } catch {
      /* best effort */
    }
  }
  running(count: number, phase?: DiagnosticPhase) {
    const active = activeCount(count);
    const next = active === 0 ? 'idle' : phase && phases.includes(phase) ? phase : undefined;
    if (active === this.active && next === this.phase) return;
    this.active = active;
    this.phase = next;
    this.flush();
  }
  private add(event: Diagnostic) {
    this.diagnostics = [...this.diagnostics.slice(-11), event];
    this.problem = event;
  }
  record(issue: DesktopIssue, active: number, code?: number) {
    if (!issues.includes(issue)) return;
    this.add(diagnostic(issue, active, this.context(), code));
    this.flush();
  }
  close() {
    this.flush(false);
  }
}
