import { containsSecret } from '../../../../src/core/assistance.js';
import type { TaskGrant } from '../../../src/shared/coordination.js';
import type { WorkRound } from '../../../src/shared/workSessions.js';
import { redactText } from '../../runtime/process.js';
import { problem } from './failure.js';
import { verificationFeedback } from '../../../../src/core/verification.js';

export { assessRound } from './failure.js';
export type { AutonomyBinding } from './turn.js';

function clean(text: string) {
  const safe = redactText(text)
    .replace(/\b[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}\b|\bsession-[a-z0-9-]{6,}\b/gi, '[标识]')
    .replace(/(?:https?|file):\/\/\S+|(?:[a-z]:[\\/]|\/(?:Users|home|private|var|tmp)\/)\S+/gi, '[路径]')
    .replace(/(?:原生会话|会话标识|session[_ -]?id|thread[_ -]?id)\s*[:=：]\s*\S+/gi, '[标识]');
  return safe
    .split(/\r?\n/)
    .filter((line) => !containsSecret(line))
    .join('\n')
    .trim();
}

// Carry the approved assignment to a new recipient. A repair in the same
// native conversation needs only the acceptance criteria and failure scope.
export function nextPrompt(task: TaskGrant, round: WorkRound, kind: 'repair' | 'handoff'): string {
  const scope = clean(kind === 'handoff' ? task.prompt : task.title);
  const acceptance = clean(task.acceptance ?? '');
  if (!scope || (task.acceptance && !acceptance)) throw Error('无法安全整理任务，请核对分工与验收条件。');
  const files = [
    ...new Set(
      round.files.filter(
        (name) =>
          name.length <= 160 &&
          /^[\p{L}\p{N} ._@/-]+$/u.test(name) &&
          !name.startsWith('/') &&
          !/(?:^|\/)(?:\.|node_modules(?:\/|$)|credentials?|secrets?)|(?:\.pem|\.key|\.p12)$/i.test(name) &&
          clean(name) === name,
      ),
    ),
  ].slice(0, 8);
  const compact = verificationFeedback(round.checks,files);
  const errors = [
    ...new Set(
      round.checks
        .filter((c) => c.state === 'failed')
        .map((c) => {
          const name =
            /^(?:文件完整性|静态入口与本地资源|(?:npm|pnpm|yarn|bun) run (?:test|typecheck|build|test:smoke)|cargo (?:test|check)|swift (?:test|build)|python3 -m pytest -q)$/.test(
              c.name,
            )
              ? c.name
              : '项目检查';
          const reason=problem(c);
          // Keep additional classification only when the bounded feedback
          // did not already identify this failure.
          if (compact.includes('失败 '+name) && (!reason || compact.includes(reason))) return '';
          return name + ' · ' + (reason ?? '未通过');
        }).filter(Boolean),
    ),
  ].slice(0, 6);
  const text = [
    kind === 'repair' ? '继续原任务，只修复本次检查失败。' : '接手本项，保留当前工作目录中已有成果。',
    scope,
    acceptance && !scope.includes(acceptance) && '验收条件：' + acceptance,
    round.head && kind === 'repair' && '当前候选 ' + round.head.slice(0, 12),
    files.length && '文件线索（仅供定位）' + JSON.stringify(files),
    errors.length && '未通过的检查 ' + JSON.stringify(errors),
    round.checks.some(c=>c.state==='failed') && compact,
    '不要削弱检查或更改验收标准。仅改当前授权范围，说明修复及未验证项。',
  ]
    .filter(Boolean)
    .join('\n');
  if (text.length > 16000) throw Error('接手材料过长，请先精简原任务。');
  return text;
}
