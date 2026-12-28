import { createHash } from 'node:crypto';

// Only an application's redundant hints may be elided. Never elide user
// instructions, references, project restrictions or a verification result.
// Cleared across restart and checkout replacement, even at the same path.
const previous = new WeakMap<object, { identity: string; digest: string }>();
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function continuationAdvice(
  checkout: object,
  memberKey: string,
  text: string,
  eligible: boolean,
  resumeId?: string,
) {
  const saved = previous.get(checkout);
  const key = digest([memberKey, text]);
  const abbreviated = !!(
    eligible &&
    text &&
    resumeId &&
    saved &&
    saved.identity === digest([memberKey, resumeId]) &&
    saved.digest === key
  );
  return {
    text: abbreviated ? '沿用验收分工。保留用户指定的测试、项目必测项与故障复现，改后验受影响项，未验标明。' : text,
    abbreviated,
    // Called only after the host accepted the new candidate and native receipt.
    commit(id?: string) {
      if (!id || !eligible || !text || (resumeId && resumeId !== id)) previous.delete(checkout);
      else previous.set(checkout, { identity: digest([memberKey, id]), digest: key });
    },
  };
}
