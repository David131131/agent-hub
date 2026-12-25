// Work exclusively from the selected file's unified diff. Never request more context.
export type PatchMode = 'context' | 'changes';
export type PatchCoverage = {
  mode: PatchMode;
  changed: number;
  included: number;
  context: number;
  truncated: boolean;
  uncertain: boolean;
};

type Hunk = { header: string; lines: string[]; changes: number[] };
const limit = 1200;
const contextLimit = 360;

function hunks(text: string, truncated: boolean) {
  const lines = text.split(/\r?\n/);
  if (truncated) lines.pop(); // A partial last line may be misleading.
  const blocks: Hunk[] = [];
  let block: Hunk = {header:'', lines:[], changes:[]};
  for (const line of lines) {
    if (line.startsWith('@@ ')) {
      const header = /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/.exec(line)?.[0] ?? '';
      block = {header, lines:[], changes:[]};
      continue;
    }
    if (/^[+-]/.test(line)) {
      if (!block.header && /^(?:---|\+\+\+) /.test(line)) continue;
      if (!block.changes.length) blocks.push(block);
      block.changes.push(block.lines.length);
      block.lines.push(line);
    } else if (block.header && line.startsWith(' ')) block.lines.push(line);
  }
  return blocks;
}

const declaration = /^(?:(?:export|const|let|var|final|val|auto)\s+)*([\p{ID_Start}_$][\p{ID_Continue}$]*)\s*(?::[^=]+)?=(?!=|>)/u;
const guard = /^(?:}\s*)?(?:if|else|elif|for|while|switch|case|unless|catch)\b/;
function names(code: string) {
  return code.replace(/"[^"\n]*"|'[^'\n]*'|\/\/.*|#.*|\/\*.*$/g,' ')
    .match(/(?<![.\p{ID_Continue}$])[\p{ID_Start}_$][\p{ID_Continue}$]*/gu) ?? [];
}

// A conservative, local heuristic, not a parser. Look back only through the
// supplied context. Prefer a referenced assignment, one upstream definition,
// an adjacent guard, and a line that consumes the changed value.
function candidates({header, lines, changes}: Hunk) {
  if (!header) return [];
  const picks = new Set<number>();
  const usable = (i: number) => {
    const line = lines[i];
    if (!line?.startsWith(' ') || line.length > 220) return '';
    const code = line.trim();
    return /\/\/|\/\*|\*\/|^#/.test(code) ? '' : code;
  };
  for (let start=0; start<changes.length && picks.size<4; ) {
    const first=changes[start];
    const used=new Set<string>(), declared=new Set<string>();
    let condition=false, last=first;
    do {
      last=changes[start++];
      const code=lines[last].slice(1).trim();
      for (const name of names(code)) used.add(name);
      const binding=declaration.exec(code)?.[1];
      if (binding) declared.add(binding);
      condition ||= guard.test(code);
    } while (changes[start]===last+1);

    let definitions=0, guarded=false;
    for (let i=first-1; i>=first-3 && lines[i]?.startsWith(' '); i--) {
      const code=usable(i);
      const binding=declaration.exec(code)?.[1];
      if (binding && used.has(binding) && definitions<2) {
        picks.add(i);
        definitions++;
        for (const name of names(code.slice(code.indexOf('=')+1))) used.add(name);
      } else if (!guarded && guard.test(code)) {
        picks.add(i);
        guarded=true;
      }
    }
    const after=usable(last+1);
    if (after && (names(after).some(name=>declared.has(name)) ||
        (condition && /^(?:return|throw|continue|break|yield)\b/.test(after)) ||
        (/^(?:\??\.|&&|\|\|)/.test(after) && !/[;{}]$/.test(lines[last].trim())))) {
      picks.add(last+1);
    }
  }
  return Array.from(picks).slice(0,4);
}

export function patchSelections(text: string, truncated: boolean) {
  const blocks=hunks(text,truncated);
  let remaining=limit+1; // Charge one separator per line, except the first.
  let changed=0, included=0, context=0;
  const selected=blocks.map(block=>{
    const keep=new Set<number>();
    for (const index of block.changes) {
      changed++;
      const cost=block.lines[index].length+1;
      if (cost>remaining) continue;
      remaining-=cost;
      keep.add(index);
      included++;
    }
    return {block, keep, header:'', nearby:[] as number[]};
  });
  // Reserve changes across ALL hunks before any headings or unchanged lines.
  for (const row of selected) {
    const {header}=row.block;
    if (!row.keep.size || !header || header.length+1>remaining) continue;
    remaining-=header.length+1;
    row.header=header;
  }
  function render(mode: PatchMode) {
    const result: string[]=[];
    for (const {block,keep,header} of selected) {
      if (header) result.push(header);
      for (const index of [...keep].sort((a,b)=>a-b)) result.push(block.lines[index]);
    }
    const uncertain=truncated || included<changed || selected.some(row=>
      !row.header || row.keep.size===row.block.changes.length ||
      row.nearby.some(index=>!row.keep.has(index)));
    const coverage: PatchCoverage={mode,changed,included,context,truncated,uncertain};
    return {text:result.join('\n'), coverage, shortened:true};
  }
  const changes=render('changes');
  if (included===changed && remaining>0) {
    remaining=Math.min(remaining,contextLimit);
    for (const row of selected) if (row.header) row.nearby=candidates(row.block);
    // Give each hunk a turn before a second line goes to the first one.
    for (let rank=0;rank<4;rank++) for (const {block,keep,nearby} of selected) {
      const index=nearby[rank];
      if (index===undefined) continue;
      const cost=block.lines[index].length+1;
      if (cost>remaining) continue;
      remaining-=cost;
      keep.add(index);
      context++;
    }
  }
  return {changes, context:render('context')};
}
