import { tr } from '../../i18n/index.js';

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

export function patchQualifier(coverage: PatchCoverage) {
  if (coverage.truncated || coverage.included<coverage.changed) return tr("（节选，变动不完整）");
  if (coverage.uncertain) return tr("（节选，可能缺少上下文）");
  return tr("（节选）");
}

type Hunk = { header: string; lines: string[]; changes: number[] };
const limit = 1200;
const contextLimit = 360;
const scopeLimit = 540;

function hunks(text: string, truncated: boolean) {
  const lines = text.split(/\r?\n/);
  if (truncated) lines.pop(); // A partial last line may be misleading.
  const blocks: Hunk[] = [];
  let fileSeen=false;
  let block: Hunk = {header:'', lines:[], changes:[]};
  for (const line of lines) {
    // The host promises exactly one file. Reject mixed or combined patches.
    if (line.startsWith('diff --git ')) {
      if (fileSeen || blocks.length) return [];
      fileSeen=true;
    }
    if (/^(?:diff --(?:cc|combined) |@@@|GIT binary patch)/.test(line)) return [];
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
const scopeLines=12;
const maxNearby=6;

function stripLiterals(code: string) {
  return code.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\x60(?:\\.|[^\x60\\])*\x60|\/\/.*|#.*$/g,' ');
}
function names(code: string) {
  return stripLiterals(code).match(/(?<![.\p{ID_Continue}$])[\p{ID_Start}_$][\p{ID_Continue}$]*/gu) ?? [];
}

// Require a visible boundary in BOTH versions. Never infer a function from a
// hunk title or pull in an adjacent declaration after the matching brace.
function smallScope({lines,changes}: Hunk) {
  const first=changes[0], last=changes.at(-1)!;
  for (let start=Math.max(0,last-2*scopeLines);start<first;start++) {
    if (!lines[start].startsWith(' ') || lines[start].length>220) continue;
    const opening=stripLiterals(lines[start]).trim();
    if (!opening.endsWith('{') || !/[\w)$=>]|\p{ID_Start}/u.test(opening)) continue;
    const functionLike=!guard.test(opening) && /(?:\bfunction\b|=>|\))/.test(opening);
    let before=0, after=0, oldLength=0, newLength=0, size=0, definitions=0;
    const context: number[]=[];
    for (let i=start;i<lines.length;i++) {
      const line=lines[i];
      size+=line.length+1;
      if (size>680 || line.length>220 || /\/\*|\*\//.test(line)) break;
      const code=stripLiterals(line.slice(1)).trim();
      if (/["'\x60]/.test(code)) break; // ambiguous or multiline literal
      const old=line[0]!=='+', current=line[0]!=='-';
      if ((old && ++oldLength>scopeLines) || (current && ++newLength>scopeLines)) break;
      if (old && current) {
        context.push(i);
        if (declaration.test(code)) definitions++;
      }
      for (const ch of code) {
        const delta=ch==='{' ? 1 : ch==='}' ? -1 : 0;
        if (old) before+=delta;
        if (current) after+=delta;
      }
      if (before<=0 || after<=0) {
        if (before===0 && after===0 && i>last && /^}[;,]?$/.test(code) &&
            (functionLike || definitions>=2)) return context;
        break;
      }
    }
  }
  return [];
}

// For fragments keep direct bindings and one upstream layer. Context outside
// this hunk is never available, even when another hunk uses the same names.
function candidates({lines, changes}: Hunk) {
  const picks = new Set<number>();
  const usable = (i: number) => {
    const line = lines[i];
    if (!line?.startsWith(' ') || line.length > 220) return '';
    const code = line.trim();
    return /\/\/|\/\*|\*\/|^#/.test(code) ? '' : code;
  };
  for (let start=0; start<changes.length && picks.size<maxNearby; ) {
    const first=changes[start];
    const direct=new Set<string>(), upstream=new Set<string>(), declared=new Set<string>();
    let condition=false, last=first;
    do {
      last=changes[start++];
      const code=lines[last].slice(1).trim();
      for (const name of names(code)) direct.add(name);
      const binding=declaration.exec(code)?.[1];
      if (binding) declared.add(binding);
      condition ||= guard.test(code);
    } while (changes[start]===last+1);

    let guarded=false;
    for (let i=first-1;i>=first-scopeLines && lines[i]?.startsWith(' ');i--) {
      const code=usable(i);
      if (/^}\s*[;,]?$/.test(code)) break;
      const binding=declaration.exec(code)?.[1];
      if (binding && (direct.has(binding) || upstream.has(binding))) {
        picks.add(i);
        if (direct.delete(binding)) {
          for (const name of names(code.slice(code.indexOf('=')+1))) upstream.add(name);
        }
        upstream.delete(binding);
      } else if (!guarded && guard.test(code) && first-i<=3) {
        picks.add(i);
        guarded=true;
        for (const name of names(code)) upstream.add(name);
      }
    }
    const after=usable(last+1);
    if (after && (names(after).some(name=>declared.has(name)) ||
        (condition && /^(?:return|throw|continue|break|yield)\b/.test(after)) ||
        (/^(?:\??\.|&&|\|\|)/.test(after) && !/[;{}]$/.test(lines[last].trim())))) {
      picks.add(last+1);
    }
  }
  return Array.from(picks).slice(0,maxNearby);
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
    return {block, keep, header:'', nearby:[] as number[], complete:false};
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
    const uncertain=truncated || included<changed || selected.some(row=>!row.complete);
    const coverage: PatchCoverage={mode,changed,included,context,truncated,uncertain};
    return {text:result.join('\n'), coverage, shortened:true};
  }
  const changes=render('changes');
  if (included===changed && remaining>0) {
    remaining=Math.min(remaining,scopeLimit);
    const initial=remaining;
    for (const row of selected) {
      if (!row.header) continue;
      const scope=smallScope(row.block);
      const cost=scope.reduce((n,i)=>n+row.block.lines[i].length+1,0);
      if (scope.length && cost<=remaining) {
        for (const index of scope) row.keep.add(index);
        row.complete=true;
        context+=scope.length;
        remaining-=cost;
      } else row.nearby=candidates(row.block);
    }
    remaining=Math.max(0,Math.min(remaining,contextLimit-(initial-remaining)));
    // Give each hunk a turn before a second line goes to the first one.
    for (let rank=0;rank<maxNearby;rank++) for (const {block,keep,nearby} of selected) {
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
