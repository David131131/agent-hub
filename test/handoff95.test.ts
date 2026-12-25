import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import type { WorkRound, WorkSession } from '../desktop/src/shared/workSessions.js';
import { availableMaterials, compactPatch, handoffText } from '../desktop/src/components/workSessions/handoff.js';
import { eligibleForReview, reviewIssue, reviewText, safeReviewFile } from '../desktop/src/components/workSessions/recovery.js';
import { handoff95 } from '../desktop/src/i18n/handoff95.js';
import { english } from '../desktop/src/i18n/strings.js';

const round: WorkRound = {
  id: '20261013-161501-1234', taskId: 'work', head: 'a'.repeat(40), started: 1, ended: 2, phase: 'pending',
  canReview: true, prompt: '筛选活跃项目。', answer: '增加了筛选开关。\n~~~ts\nconst internal = true\n~~~\n切换后保留排序。',
  activity: ['other work'], files: ['src/view.ts', 'unselected.txt'], message: 'local notice',
  checks: [{name:'npm test', state:'failed', detail:'local trace'}, {name:'deploy',state:'skipped'}],
  recheck: { head: 'a'.repeat(40), at: 3, checks: [{name:'build', state:'passed'},{name:'other',state:'existing'}] },
};
const session: WorkSession = {
  id:'session', title:'private title', member:{ id:'codex', engine:'native', label:'X', fingerprint:'abc', resume:'native' },
  draft:'next draft', updated:2, rounds:[round], candidateId:round.id,
};
const brief = (r: WorkRound) => availableMaterials(session,r);
const patch = (text: string, truncated = false) => compactPatch('src/view.ts', {text,truncated});

it('only includes explicitly selected sections, with edited text and no unselected diagnostics or activity', () => {
  const [request, reply, checks] = brief(round);
  const initial = handoffText(round, '注意范围', 'manual', []);
  for (const value of [round.prompt, '增加', '首次检查', '补充复验']) expect(initial).not.toContain(value);
  expect(initial).toContain('manual');
  expect(request.text).toBe(round.prompt);
  expect(reply.text).toBe('增加了筛选开关。\n切换后保留排序。');
  expect(reply.shortened).toBe(true);
  const material = handoffText(round, '注意范围', '', [{ ...reply,text:'只看排序' },checks]);
  for (const value of [round.head!, '只看排序','首次检查','失败 1','跳过 1','补充复验','通过 1','已有问题 1','不要使用工具'])
    expect(material).toContain(value);
  for (const value of [round.prompt, '增加', 'internal', 'next draft', 'local trace', 'npm test', 'other work',
    'src/view.ts', 'unselected.txt', 'local notice', 'private title', '所选差异']) expect(material).not.toContain(value);
});

it('requires the exact same authored version after local validation and ignores checks from another head', () => {
  const retried = {...round,id:'validation',prompt:'local label',revalidatedFrom:round.id,answer:undefined};
  expect(brief(retried)[0].text).toBe(round.prompt);
  expect(brief({...retried,head:'different'}).map(p=>p.id)).toEqual(['checks']);
  expect(brief({...retried,head:'different'})[0].text).not.toContain('补充复验');
  expect(brief({...retried,revalidatedFrom:'gone'}).map(p=>p.id)).toEqual(['checks']);
  for (const r of [{...round,head:'replacement'},{...round,recheck:{...round.recheck!,at:5}}])
    expect(eligibleForReview({...session,rounds:[r]},round)).toBeFalsy();
});

it('keeps only bounded changed lines, without hunk titles, metadata or incomplete final lines', () => {
  const diff = [
    'diff --git a/x b/x', '--- a/x', '+++ b/x', '@@ -1,3 +1,3 @@ private-hunk',
    ' private', '-old', '+new', '@@ -11 +11 @@', '+other', '+partial',
  ].join('\r\n');
  const part = patch(diff,true);
  expect(part.text).toBe('@@ -1,3 +1,3 @@\n-old\n+new\n@@ -11 +11 @@\n+other');
  expect(part.shortened).toBe(true);
  expect(patch('@@ -1 +1 @@\n--- prev\n+++ next').text).toContain('--- prev\n+++ next');
  expect(patch('Binary files differ').issue).toBeTruthy();
  expect(patch('+'+'a'.repeat(40000)).issue).toBeTruthy();
  const many = patch('+hello\n'.repeat(10000));
  expect(many.shortened).toBe(true);
  expect(many.text.length).toBeLessThanOrEqual(1200);
});

it('filters the full source before clipping, including removed lines, then checks user edits and manual excerpts', () => {
  const samples = [
    'x = "-----BEGIN RSA PRIVATE KEY-----\nencoded\n-----END RSA PRIVATE KEY-----"',
    'Authorization: Bearer fixture', '"password": "fake"', 'https://a:b@example.test',
    'https://example.test/link?auth=test', 'ops@example.test', 'C:\\Users\\Demo\\project', '+/Users/demo/stash',
    'ghp_abcdefghijklmnop', 'OPENAI_API_KEY=test', 'accessToken = "value"', 'cookie: example', '令牌：示例',
    'private\u202evalue', 'a\0b', 'eyJabc.abc.def', 'token =\n"secret"', 'https://example.test/x?callback=ok', 'ftp://account:word@localhost/file',
  ];
  for (const sample of samples) {
    const input = 'ok\n' + 'x'.repeat(1201) + '\n' + sample;
    expect(brief({...round,prompt:input})[0]).toMatchObject({text:'',issue:expect.any(String)});
    const excluded = patch('+safe\n-'+sample);
    expect(excluded.text).toBe('');
    expect(handoffText(round,'','',[excluded])).not.toContain(sample);
    expect(reviewIssue(handoffText(round,sample,'',[]))).toBeTruthy();
    expect(reviewIssue(handoffText(round,'',sample,[]))).toBeTruthy();
    expect(reviewIssue(handoffText(round,'','',[{...brief(round)[0],text:sample}]))).toBeTruthy();
  }
  for (const name of ['.env','file/.npmrc','db.sqlite3','.git/config','src/auth.js','id_ecdsa','file.key',
    'a/b/../file','/src/x','src\\x','account.pem','scratch.tfstate.backup','private\u2066.ts','dir//file'])
    expect(safeReviewFile(name)).toBe(false);
  for (const name of ['src/App.tsx','lib/Task-filteringState.test.ts','测试/路由.ts']) expect(safeReviewFile(name)).toBe(true);
});

it('marks truncated answers, counts all fixed text in the budget and preserves complete Unicode pairs', () => {
  const [request, answer] = brief({...round, prompt:'a'.repeat(798)+'💡extra',answer:'done',answerTruncated:true});
  expect(request.text).toBe('a'.repeat(798)+'…');
  expect(answer.shortened).toBe(true);
  const max = 8000 - handoffText(round,'','x',[request]).length + 1;
  expect(reviewIssue(handoffText(round,'','x'.repeat(max),[request]))).toBeUndefined();
  expect(reviewIssue(handoffText(round,'','x'.repeat(max+1),[request]))).toContain('8000');
});

it('keeps late caveats in long requests and replies while avoiding false positives in ordinary code', () => {
  const detail = '组件细节。'.repeat(210);
  const [request,answer] = brief({...round,prompt:detail+'不能修改配置。',answer:'已完成筛选。\n'+detail+'\n尚未验证离线场景。'});
  expect(request.text).toContain('不能修改配置。');
  expect(answer.text).toContain('尚未验证离线场景。');
  expect(answer.text).toContain('已完成筛选。');
  expect(answer.shortened).toBe(true);
  expect(reviewIssue('basic example where token === other')).toBeUndefined();
  expect(patch('+'+'a.'.repeat(119990)).text).toBe('');
});

it('compares the exact draft sizes for the same review inputs without tokenizer or provider claims', () => {
  const context = '   const visible = projects.filter(project => project.visible);';
  const raw = [
    'diff --git a/src/view.ts b/src/view.ts','index aaabbb..cccddd 100644','--- a/src/view.ts','+++ b/src/view.ts',
    '@@ -22,7 +22,7 @@ function display(projects, activeOnly) {',
    context, '   const sorted = orderByLastUpdate(visible);', '   const filtered = sorted.filter(matchesSearch);',
    '-  return filtered;', '+  return activeOnly ? filtered.filter(isActive) : filtered;',
    ' }', ' ', ' export function matchesSearch(project) {',
  ].join('\n');
  const focus = '请复核筛选顺序。';
  const previous = reviewText(round,focus,'src/view.ts\n'+raw);
  const selected = [patch(raw), brief(round).find(p=>p.id==='checks')!];
  const next = handoffText(round,focus,'',selected);
  for (const draft of [previous,next]) {
    expect(draft).toContain('filtered.filter(isActive)');
    expect(draft).toContain(round.head!);
    expect(draft).toContain(focus);
    expect(draft).toContain('补充复验');
    expect(reviewIssue(draft)).toBeUndefined();
  }
  expect(next).not.toContain(context);
  expect(next.length).toBeLessThan(previous.length);
  const minimal = '+  return activeOnly ? filtered.filter(isActive) : filtered;';
  console.log('Review draft characters', {
    previousFullPatch:previous.length, compactWithChecks:next.length,
    previousOneLine:reviewText(round,focus,'src/view.ts\n'+minimal).length,
    manualOneLine:handoffText(round,focus,'src/view.ts\n'+minimal,[]).length,
  });
});

it('has English text for every new message including interpolated labels', () => {
  for (const file of ['handoff.ts','ReviewMaterials.tsx','RepeatNotice.tsx','repeatWork.ts','CandidateReview.tsx','recovery.ts']) {
    const source = readFileSync('desktop/src/components/workSessions/'+file,'utf8');
    for (const [,literal] of source.matchAll(/\btr\(\s*("(?:[^"\\]|\\.)*")/g)) {
      const key = JSON.parse(literal);
      const value = handoff95[key] || english[key];
      expect(value,key).toBeTruthy();
      expect(value.match(/\{\d+\}/g)?.sort()).toEqual(key.match(/\{\d+\}/g)?.sort());
    }
  }
});
