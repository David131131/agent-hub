import type { Plan, PlannedTask } from './types.js';

// Limit only a self-contained, single cosmetic request. Keep ambiguous follow-ups,
// multiple goals, explicit assignments and reviews in the normal planning flow.
export function singleEdit(message: string): boolean {
  const text = message.trim();
  if (text.length > 90 || /[\n，,；;。].+|并且|同时|分别|多个|全局|重构|功能|逻辑|权限|测试|审查|评审|开会|分工|协作|多人|再把|然后|以及|和|claude|codex|gemini|agent|\b(?:and|then|all|test|review|refactor|team)\b/i.test(text))
    return false;
  return /^(?:请|麻烦)?(?:帮我)?(?:把|将)?[^，。]{0,22}(?:按钮|标题|文本|文案|字色|字号|背景色|字体|提示语|占位符)(?:的(?:颜色|文字|文案|字号|背景色|字色))?(?:改为|改成|换成|调成|设为|设置为).{1,36}$/u.test(text) ||
    /^(?:please )?(?:set|change|rename) (?:the )?(?:[\w-]+ ){0,3}(?:button|font|title|label|placeholder)(?: (?:text|colou?r|size))? to .{1,36}$/i.test(text);
}

// Advisory only. Never turn model prose into filesystem access or a hard dependency.
// Read and write instructions can occur in the same sentence. Associate each
// path with the nearest action instead of exempting the whole sentence on a
// single "read" or treating a shared input as an output. Consume negated verbs
// as one action. An action must not match the "edit" in e.g. src/edit.ts.
const zhWrite = '修改|更改|改写|更新|调整|编辑|重构|修复|新增|添加|创建|新建|写入|删除|替换|完善|实现|改动|改为|改造|改(?=\\s|[a-z./])';
const enWrite = '(?:edit|create|write|update|modify|add|fix|change|refactor|delete|replace|append|implement|changing|modifying|editing)';
const zhRead = '(?:不要|不能|不可|不得|禁止|无需|避免|请勿|不应|不|别)\\s*(?:' + zhWrite + '|动|碰|写)|只读|参考|查阅|读取|查看|审阅|阅读|检查|参照|根据|依据|保留|以适配|以匹配|遵循|对照|不改|按(?=\\s|[a-z./])';
const enRead = "(?:(?:do not|don['’]t|never|without|avoid)\\s+" + enWrite + '|read|inspect|review|refer to|based on|according to|check|preserve|leave|follow|to match|conform to|aligned with)';
const action = new RegExp(
  '(?<read>实现(?=\\s*[“"\\x60]?(?:[\\w./-]+)\\.md[”"\\x60]?\\s*(?:中|内|里|的)[^，。；\\n]{0,20}(?:规则|要求|约定|需求))|'+zhRead+'|(?<![\\w./-])'+enRead+'(?![\\w./-]))|'+zhWrite+'|(?<![\\w./-])'+enWrite+'(?![\\w./-])', 'giu',
);
const file = /^(?:\.\/)?(?:[\p{L}\p{N}_.@-]+\/)*[\p{L}\p{N}_.@-]+\.[a-z][\w-]{0,12}$/iu;

export function writeTargets(task: PlannedTask): Set<string> {
  const paths = new Set<string>();
  function collect(chunk: string) {
    // Split adjacent paths, but keep conjunctions inside a Chinese filename.
    // A field on the right of a code assignment or in a conditional can
    // resemble a root file. Leave explicit paths and quoted names untouched.
    const targets = chunk
      .replace(/(?:^|\s)[a-z_$][\w$]{0,120}\s*=\s*[a-z_$][\w$]*\.[a-z_$][\w$]*(?=\s|$)/gi,' ')
      .replace(/(?:若|如果|仍|当)\s*[a-z_$][\w$]*\.[a-z_$][\w$]*(?=\s*(?:则|的|为|时|[!=<>]=))/gi,' ');
    const names = targets.replace(/(\.[a-z][\w-]{0,12})(?:和|与|及)(?=(?:\.\/)?[\p{L}\p{N}_.@/-]{1,500}\.[a-z])/giu,'$1 ');
    for (const part of names.replace(/在(?=[a-z.])/gi,' ').split(/[\s、：()（）“”‘’"'\x60\[\],]+/u)) {
      // Strip prose following the final extension ("rate.ts中的费率"),
      // not a CJK path component such as "src/中文.ts" or "a.ts中/b.ts".
      const path = part.replace(/[.!?]$/, '').replace(/^\.\//, '')
        .replace(/(\.[a-z][\w-]{0,12})(?:中|内|的|与|并|和|上|或|里|用于|文件)[^./]*$/i,'$1').normalize('NFC');
      if (path.length > 512 || path.includes('..') || /\.(com|org|net|cn|io)$/i.test(path) || !file.test(path)) continue;
      paths.add(path);
    }
  }
  for (const text of [task.title, task.instructions]) {
    for (const clause of text.replace(/\\/g,'/').split(/[\n。！？；;，]|(?<=\.)\s+(?=[A-Z])/u)) {
      let begin = 0;
      let write = false;
      // A quoted name or a path segment can itself contain an action verb.
      // Only mask it for verb detection, keeping offsets into the source.
      const scan = clause.replace(/[/“‘"'\x60][\p{L}\p{N}_@-]{1,256}(?=[./])/gu,
        segment=>segment.replace(/[\u3400-\u9fff]/g,'_'));
      for (const m of scan.matchAll(action)) {
        // Accommodate "在 src/App.tsx 中添加标题".
        if (write || (begin===0 && !m.groups?.read)) collect(clause.slice(begin,m.index));
        write = !m.groups?.read;
        begin = m.index! + m[0].length;
      }
      if (write) collect(clause.slice(begin));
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
