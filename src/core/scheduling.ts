import type { Plan, PlannedTask } from './types.js';

// Advisory only. Never turn model prose into filesystem access or a hard dependency.
const writeVerb = /修改|改写|更新|调整|编辑|重构|修复|新增|添加|创建|写入|删除|替换|完善|实现|改动|改为|\b(?:edit|create|write|update|modify|add|fix|change|refactor|delete|replace|append|implement)\b/i;
const reference = /只读|不要|不改|禁止|无需|参考|查阅|读取|查看|审阅|阅读|检查|参照|\b(?:read|inspect|review|refer to|based on|do not|don't|without|check)\b/i;
const file = /^(?:\.\/)?(?:[\p{L}\p{N}_.@-]+\/)*[\p{L}\p{N}_.@-]+\.[a-z][\w-]{0,12}$/iu;

export function writeTargets(task: PlannedTask): Set<string> {
  const paths = new Set<string>();
  for (const text of [task.title, task.instructions]) {
    for (const clause of text.split(/[\n。！？；;，]/)) {
      if (!writeVerb.test(clause) || reference.test(clause)) continue;
      const normalized = clause.replace(/\\/g, '/').replace(/(?:修改|更新|编辑|创建|写入|调整|修复|新增|添加|改写|删除|替换|重构|实现|在)(?=[a-zA-Z.])/g, ' ');
      for (const part of normalized.split(/[\s、：()（）“”‘’"'\x60\[\],]+/u)) {
        const path = part.replace(/[.!?]$/, '').replace(/^\.\//, '').normalize('NFC');
        if (path.length > 512 || path.includes('..') || /\.(com|org|net|cn|io)$/i.test(path) || !file.test(path)) continue;
        paths.add(path);
      }
    }
  }
  return paths;
}

/** Keep actual dependencies intact. A delayed writer can still run if the previous writer failed. */
export function schedule(plan: Plan, tolerateInvalid = false) {
  const remaining = new Map(plan.tasks.map((t) => [t.id, t]));
  const targets = new Map(plan.tasks.map((t) => [t.id, writeTargets(t)]));
  const done = new Set<string>();
  const waves: PlannedTask[][] = [];
  const collisions = new Set<string>();
  const priorWriters = new Map<string, Set<string>>();
  const lastWriter = new Map<string, string>();
  while (remaining.size) {
    const wave: PlannedTask[] = [];
    const reserved = new Set<string>();
    for (const task of remaining.values()) {
      if (!task.dependsOn.every((id) => done.has(id))) continue;
      const files = targets.get(task.id)!;
      const overlap = [...files].filter((path) => reserved.has(path.toLowerCase()));
      if (overlap.length) {
        for (const path of overlap) collisions.add(path);
        continue;
      }
      wave.push(task);
      const prior = new Set<string>();
      for (const path of files) {
        const key = path.toLowerCase();
        reserved.add(key);
        const id = lastWriter.get(key);
        if (id) prior.add(id);
        lastWriter.set(key, task.id);
      }
      if (prior.size) priorWriters.set(task.id, prior);
    }
    if (!wave.length) {
      if (!tolerateInvalid) throw new Error('任务之间有循环依赖：' + [...remaining.keys()].join(', '));
      waves.push([...remaining.values()]);
      break;
    }
    for (const task of wave) {
      remaining.delete(task.id);
      done.add(task.id);
    }
    waves.push(wave);
  }
  return { waves, collisions: [...collisions], priorWriters };
}
