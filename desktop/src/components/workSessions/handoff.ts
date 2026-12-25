import { caution, checkCounts, excerpt } from '../briefs/model.js';
import { tr } from '../../i18n/index.js';
import type { WorkRound, WorkSession } from '../../shared/workSessions.js';
import { reviewText, safeReviewFile, sensitiveReviewText } from './recovery.js';
import { patchQualifier, patchSelections, type PatchCoverage, type PatchMode } from './patchContext.js';
export type { PatchMode } from './patchContext.js';

export type Material = {
  coverage?: PatchCoverage;
  edited?: boolean;
  id: string;
  title: string;
  text: string;
  shortened?: boolean;
  issue?: string;
};

// Only the active version participates in handoffText. The other editable
// excerpt lives in the open form and is discarded on deselection.
export type SelectedMaterial = Material & {alternate?: Material};

const filtered = () => tr("可能含有凭证、私人信息或本机路径，已排除。请手动选取安全片段。");

function concise(id: string, title: string, raw: string, limit: number, truncated = false): Material {
  if (sensitiveReviewText(raw)) return { id, title, text: '', issue: filtered() };
  const lines: string[] = [];
  let fence = '';
  let shortened = truncated;
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    const token = trimmed.slice(0, 3);
    if (token === '~~~' || token === '```') {
      if (!fence || fence === token) fence = fence ? '' : token;
      shortened = true;
      continue;
    }
    if (fence) continue;
    if (trimmed && trimmed !== lines.at(-1)) lines.push(trimmed);
  }
  const value = lines.join('\n');
  const brief = id === 'summary' ? excerpt(value) ?? value : value;
  if (brief.length <= limit) return { id, title, text: brief, shortened: shortened || brief !== value };

  // Keep a late warning or requirement visible even if the opening is long.
  const tail = brief.split(/(?<=[。！？.!?])|\n/).at(-1)?.trim();
  const suffix = tail && tail.length <= limit / 2 && caution(tail) ? '\n' + tail : '';
  const start = brief.slice(0, limit - suffix.length - 1).replace(/[\ud800-\udbff]$/, '');
  return { id, title, text: start + '…' + suffix, shortened: true };
}

function counts(checks: WorkRound['checks']) {
  const { passed, failed, existing, skipped } = checkCounts(checks);
  return tr("通过 {0}，失败 {1}，已有问题 {2}，跳过 {3}", passed, failed, existing, skipped);
}

// Keep author text attached to the exact reviewed commit. A local revalidation
// round has only a button label in its prompt and no new worker response.
export function availableMaterials(session: WorkSession, round: WorkRound): Material[] {
  const authored = round.revalidatedFrom
    ? session.rounds.find(r => r.id === round.revalidatedFrom && r.head === round.head)
    : round;
  const parts: Material[] = [];
  if (authored?.prompt?.trim()) parts.push(concise('request', tr("本轮需求"), authored.prompt, 800));
  if (authored?.answer?.trim())
    parts.push(concise('summary', tr("成员回复摘要"), authored.answer, 600, authored.answerTruncated));
  const results: string[] = [];
  if (round.checks.length) results.push(tr("首次检查 ") + counts(round.checks));
  if (round.recheck?.head === round.head && round.recheck?.checks.length)
    results.push(tr("补充复验（仅供参考）{0}", counts(round.recheck.checks)));
  if (results.length) parts.push({ id: 'checks', title: tr("检查结果"), text: results.join('\n') });
  return parts.filter(p => p.text || p.issue);
}

export const fileLimit = 3;
export const fileId = (name: string) => 'file:' + name;

type Patch = { text: string; truncated: boolean };

export function patchMaterials(name: string, patch: Patch): Record<PatchMode, Material> {
  const base = { id:fileId(name), title:name, text:'' };
  function unavailable(issue: string) {
    const material = {...base,issue};
    return {changes:material,context:material};
  }
  // Screen the complete source once, including discarded lines, before either excerpt.
  if (!safeReviewFile(name) || sensitiveReviewText(patch.text)) return unavailable(filtered());
  const {changes, context}=patchSelections(patch.text,patch.truncated);
  if (!changes.text) return unavailable(tr("没有可精简的文本差异，请手动选段。"));
  return {changes:{...base,...changes},context:{...base,...context}};
}

export function compactPatch(name: string, patch: Patch, mode: PatchMode = 'context'): Material {
  return patchMaterials(name,patch)[mode];
}

export function handoffText(round: WorkRound, question: string, excerpt: string, parts: Material[]) {
  const selected = parts.filter(p => !p.issue && p.text.trim()).map(p =>
    p.title + (p.coverage ? patchQualifier(p.coverage) : p.shortened ? tr("（节选）") : '') + '\n' + p.text.trimEnd());
  return reviewText(round, question, excerpt, selected);
}
