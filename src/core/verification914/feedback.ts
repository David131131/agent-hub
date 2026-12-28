import { safePart } from '../hubTools/safety.js';
import type { Check } from '../verification.js';
import { layoutHint, overflowEvidence } from './viewport.js';

const local = /^(?:文件完整性|静态入口与本地资源|任务产物)$/;
const standard = /^(?:(?:npm|pnpm|yarn|bun) run (?:test|typecheck|build|test:smoke)|python3 -m pytest -q|cargo (?:test|check)|swift (?:test|build)|功能验收|自动验收|原失败项复验|交付清单|页面验收 · (?:布局|控制台|播放|资源|频道|曲目|音量|静音|搜索|筛选|标签页|收藏|主题|键盘|遮挡))$/;
const reason = /JSON 格式无效|存在冲突标记|内容为空|缺少资源|JavaScript 语法错误|HTML 重复 ID|验收超时|已拒绝|已取消|已关闭|没有可运行的项目检查|部分文件受限|未检测到文件改动|横向溢出|图片加载失败|页面脚本错误/;
const location = (value: string) =>
  value.length <= 88 && /^[\p{L}\p{N}._/-]+$/u.test(value) && value.split('/').every(safePart) ? value : '';

// No free-form project output, URLs, command arguments, stack traces or
// success logs go into model feedback. The local report remains unchanged.
export function verificationFeedback(checks: readonly Check[], changedFiles: readonly string[] = []): string {
  if (!checks.length) return '未收到验收记录，需核对检查范围。';
  const totals = { passed: 0, failed: 0, skipped: 0, existing: 0 };
  const notes = new Set<string>();
  // A skipped probe must never crowd out a real failure. Within a category
  // keep deterministic report order. Only allow known changed source paths.
  const files = new Set(changedFiles.filter(f=>location(f) && /\.[cm]?[jt]sx?$/i.test(f)));
  const priority = (c: Check) => c.state==='failed'?0:1;
  for (const check of [...checks].sort((a,b)=>priority(a)-priority(b))) {
    totals[check.state]++;
    if ((check.state !== 'failed' && check.state !== 'skipped') || notes.size >= 8) continue;
    if (check.name === '新图原件' || check.name === '随附图片原件') {
      const failed = check.state === 'failed';
      const note = failed ? '未在候选文件中找到本次要求的原图' : '无法核对候选中的图片原件';
      notes.add((failed ? '失败 ' : '缺项 ') + check.name + (check.detail === note ? ' ' + note : ''));
      continue;
    }
    const name = local.test(check.name) || standard.test(check.name) ? check.name :
      check.name.startsWith('网页验收 · ') ? '网页验收' : /^HTTP 启动检查 /.test(check.name) ? 'HTTP 启动检查' : '项目检查';
    const label = (check.state === 'failed' ? '失败 ' : '缺项 ') + name;
    const detail = (check.detail ?? '').slice(0, 3200);
    const hint = check.state === 'skipped' && layoutHint(name, detail);
    if (hint) {
      const affected = hint.views.slice(0, 3);
      if (hint.views.length > 3) affected.push('另 ' + (hint.views.length - 3) + ' 组');
      notes.add([label, hint.reason, affected.join('、')].join(' '));
      continue;
    }
    const first = reason.exec(detail)?.[0];
    if (name === '页面验收 · 布局' && check.state === 'failed' && first === '横向溢出') {
      notes.add([label, first, overflowEvidence(detail)].filter(Boolean).join(' '));
      continue;
    }
    if (local.test(name) && first) {
      for (const line of detail.split('\n')) {
        const cause = reason.exec(line)?.[0];
        if (!cause || notes.size >= 8) continue;
        const [file, asset] = line.split(cause);
        const lines = cause === 'HTML 重复 ID' && /^ · [1-9]\d{0,6} \/ [1-9]\d{0,6}$/.test(asset) ? asset.slice(3) : '';
        notes.add([label, location(file.trim()), cause, lines || (cause === '缺少资源' && location(asset.trim()))]
          .filter(Boolean).join(' '));
      }
      continue;
    }
    if (files.size && check.state==='failed' && /^(?:npm|pnpm|yarn|bun) run (?:typecheck|build|test)$/.test(name)) {
      let linked = false;
      for (const line of detail.split(/\r?\n/)) {
        const item = /^([\p{L}\p{N}._/-]{1,88})\(([1-9]\d{0,6}),([1-9]\d{0,5})\): error (TS\d{4,5}):/u.exec(line);
        if (!item || !files.has(item[1]) || notes.size>=8) continue;
        notes.add(label+' '+item[4]+' '+item[1]+':'+item[2]+':'+item[3]);
        linked = true;
      }
      if (linked) continue;
    }
    const category = first || /\b(?:TS\d{4,5}|SyntaxError|AssertionError|TypeError|ReferenceError)\b/.exec(detail)?.[0];
    notes.add(category ? label + ' ' + category : label);
  }
  const { passed, failed, skipped, existing } = totals;
  const summary = '通过 ' + passed + ' · 失败 ' + failed + ' · 缺项 ' + skipped + ' · 既有问题 ' + existing;
  return [summary, ...notes].join('\n').slice(0, 500);
}
