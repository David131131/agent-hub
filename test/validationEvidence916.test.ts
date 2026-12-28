import { existsSync, readFileSync } from 'node:fs';
import { it, expect } from 'vitest';
import { withReferences } from '../src/core/references/index.js';
import { compactRanges, passingOutput } from '../src/core/validation916/evidence.js';
import type { ToolMessage } from '../src/core/engine/protocol.js';
import { verificationFeedback } from '../src/core/verification914/feedback.js';
import { nextPrompt } from '../desktop/electron/workSessions/autonomy/index.js';
import type { WorkRound } from '../desktop/src/shared/workSessions.js';
import type { TaskGrant } from '../desktop/src/shared/coordination.js';
import { validationPlan } from '../src/core/validation915/plan.js';
import { validationAdvice } from '../src/core/validationAdvice.js';
import { runHubLoop } from '../src/core/engine/loop.js';
import { reviewPrompt } from '../src/core/prompts.js';

const source = (i: number) => i + ' | const val' + i + ' = "unchanged item ' + i + '";\n';
function read(id: string, from: number, to: number, file = 'src/file.ts'): ToolMessage[] {
  const name = 'read_file';
  return [
    { role: 'assistant', content: '', calls: [{ name, id, arguments: { path: file, startLine: from, endLine: to } }] },
    {
      role: 'tool',
      id,
      name,
      content:
        '第 ' +
        from +
        '–' +
        to +
        ' 行 / 共 100 行\n' +
        Array.from({ length: to - from + 1 }, (_, i) => source(from + i)).join(''),
    },
  ];
}
const tap =
  'node --test · 退出码 0\nTAP version 13\n' +
  Array.from(
    { length: 25 },
    (_, i) =>
      '# Subtest: check ' + i + '\nok ' + (i + 1) + ' - check ' + i + '\n  ---\n  duration_ms: 123.456\n  ...\n',
  ).join('') +
  'important project log\n1..25\n# tests 25\n# pass 25\n# fail 0\n# skipped 0\n# todo 0';
it('limits only known exit-0 success formatting, keeping ordinary lines and the exact test summary', () => {
  const compact = passingOutput(tap);
  expect(compact).toContain('125 行');
  expect(compact).toContain('important project log\n1..25\n# tests 25\n# pass 25');
  expect(compact.length).toBeLessThan(tap.length / 5);
  for (const text of [
    tap.replace('退出码 0', '退出码 1'),
    tap.replace('fail 0', 'fail 1'),
    tap.replace('todo 0', 'todo 1'),
    tap.replace('skipped 0', 'skipped 2'),
    tap + '\nWARNING: evidence',
    tap + '\n…',
    tap + '\nTypeError',
    tap.replace('node --test', 'custom run'),
  ])
    expect(passingOutput(text)).toBe(text);
});
it('compresses Vitest passes with a summary while preserving custom lines', () => {
  const raw =
    'node node_modules/vitest/vitest.mjs run · 退出码 0\n' +
    ' ✓ test/fixture.test.ts (3 tests) 111ms\n'.repeat(22) +
    'custom\n Tests  66 passed (66)';
  const content = passingOutput(raw);
  expect(content).toContain('22 行');
  expect(content).toContain('custom');
  expect(content).toContain('66 passed');
  expect(passingOutput(raw.replace('66 passed', '65 passed, 1 skipped'))).toBe(
    raw.replace('66 passed', '65 passed, 1 skipped'),
  );
});
it('compares exact numbered lines and rebuilds references after trim', () => {
  const first = read('one', 1, 35),
    middle = read('two', 20, 55),
    last = read('three', 40, 75);
  const raw = first.concat(middle, last);
  const wire = compactRanges(raw);
  expect(wire.slice(0, 2)).toEqual(first);
  expect(wire[3].content).toContain('20–35 行与前文');
  expect(wire[3].content).toContain(source(36));
  expect(wire[5]).toEqual(last[1]); // a shortened page is not an anchor
  expect(compactRanges(raw.slice(2))[1]).toEqual(middle[1]);
  expect(compactRanges(raw.slice(2))[3].content).toContain('40–55 行与前文');
  for (const page of [
    read('one', 1, 35, 'other.ts'),
    first.map((m) => ({ ...m, content: m.content.replace('val31', 'valXXX') })),
    first.map((m) => ({ ...m, content: m.content.replace('共 100', '共 102') })),
  ]) {
    expect(compactRanges([...page, ...middle]).at(-1)).toEqual(middle[1]);
  }
  for (const name of ['run_check', 'edit_file', 'create_file', 'other']) {
    const boundary: ToolMessage = { role: 'tool', id: 'barrier', name, content: 'ok' };
    expect(compactRanges([...first, boundary, ...middle]).at(-1)).toEqual(middle[1]);
  }
});
it('keeps the restored text when a newer read conflicts with an earlier range', () => {
  const initial = read('a', 1, 42);
  const middle = read('b', 16, 50);
  const restored = read('c', 17, 49);
  const changed = (fragment: string, replacement: string) =>
    middle.map((m) => ({ ...m, content: m.content.replace(fragment, replacement) }));
  for (const rows of [changed('val26', 'amendedVal26'), changed('共 100', '共 102')]) {
    const wire = compactRanges([...initial, ...rows, ...restored]);
    expect(wire[3]).toEqual(rows[1]);
    // No nearest-preceding match exists after a file has changed back.
    expect(wire[5]).toEqual(restored[1]);
    expect(compactRanges([...rows, ...restored])).toEqual([...rows, ...restored]);
  }
});
it('does not skip an actual Hub command, and respects requests for logs', async () => {
  for (const full of [true, false]) {
    let count = 0,
      round = 0,
      output = '';
    const result = await runHubLoop(
      full ? '检查并返回日志' : '检查',
      { cwd: process.cwd(), mode: 'worker' },
      {
        tools: [{ name: 'run_check', description: 'test', parameters: { type: 'object' } }],
        compact: true,
        turn: async (req) => {
          const ok = { ok: true, exitCode: 0, stdout: '', stderr: '', durationMs: 2 };
          if (!round++)
            return { ...ok, text: '', calls: [{ id: '1', name: 'run_check', arguments: { task: 'test' } }] };
          output = req.messages.at(-1)!.content;
          return { ...ok, text: 'done' };
        },
        execute: async () => {
          count++;
          return { ok: true, output: tap };
        },
      },
    );
    expect(count).toBe(1);
    expect(result.ok).toBe(true);
    expect(output).toBe(full ? tap : passingOutput(tap));
  }
});
it('prioritizes verified diagnostics after numerous gaps and refuses foreign or secret locations', () => {
  const checks: WorkRound['checks'] = Array.from({ length: 10 }, (_, i) => ({ name: 'gap ' + i, state: 'skipped' }));
  const message =
    'src/a.ts(12,3): error TS2322: SECRET = do not send\n../hidden.ts(99,1): error TS2345: private\n' +
    'src/no.ts(10,2): error TS1234: not changed\nsrc/token.ts(7,2): error TS1234: secret';
  checks.push({ name: 'npm run typecheck', state: 'failed', detail: message });
  const note = verificationFeedback(checks, ['src/a.ts', '../hidden.ts', 'src/token.ts']);
  expect(note.split('\n')[1]).toBe('失败 npm run typecheck TS2322 src/a.ts:12:3');
  expect(note).not.toMatch(/hidden|no\.ts|token|SECRET|private/i);
  expect(verificationFeedback(checks)).not.toContain('src/a.ts');
});
it('sends a single scoped error and all approved handoff constraints', () => {
  const prompt = nextPrompt(
    { title: 'fix', prompt: 'goal', acceptance: 'Must keep all tests' } as TaskGrant,
    {
      files: ['src/a.ts'],
      head: 'f'.repeat(40),
      checks: [{ state: 'failed', name: 'npm run typecheck', detail: 'src/a.ts(12,3): error TS2322: irrelevant' }],
    } as WorkRound,
    'handoff',
  );
  expect(prompt.match(/TS2322/g)).toHaveLength(1);
  expect(prompt).toContain('src/a.ts:12:3');
  expect(prompt).toContain('Must keep all tests');
  expect(prompt).not.toContain('irrelevant');
});
it.each(['gemini', 'claude'] as const)(
  'shares identical picture bytes only in the same approved selection for %s',
  async (member) => {
    const image = { name: 'same.png', bytes: Buffer.from('89504e470d0a1a0a0000000d', 'hex') };
    const files = [
      image,
      { ...image, bytes: Buffer.from(image.bytes) },
      { ...image, name: 'different.png' },
      { ...image, bytes: Buffer.concat([image.bytes, Buffer.from([1])]) },
    ];
    for (const share of [true, false]) {
      const paths = await withReferences(
        member,
        files,
        undefined,
        async (body, images) => {
          const rows = JSON.parse(body.split('\n').at(-1)!);
          expect(rows).toHaveLength(files.length);
          expect(rows[0].temporaryPath === rows[1].temporaryPath).toBe(share);
          expect(images).toHaveLength(share ? 3 : 4);
          for (const [i, row] of rows.entries()) {
            expect(row.name).toBe(files[i].name);
            expect(readFileSync(row.temporaryPath)).toEqual(files[i].bytes);
          }
          return images!;
        },
        false,
        share,
      );
      expect(paths.some((p) => existsSync(p))).toBe(false);
    }
  },
);
it('does not promise browser coverage solely because a generic worker has a hook', () => {
  for (const task of ['修复 Electron 窗口布局和跨项目 IPC', 'fix SQL access']) {
    const plan = validationPlan(task, { enabled: true }, { page: true, extended: true }, []);
    expect(plan.advice.coverage).not.toContain('index.html');
  }
  const text = '开发网页播放器，可搜索和切换标签页，要求静音、收藏和主题切换';
  const plan = validationPlan(text, { enabled: true }, { page: true, extended: true }, []);
  for (const term of ['音量', '搜索', '收藏', '主题', '标签页']) expect(plan.advice.coverage).toContain(term);
  expect(validationAdvice('codex', text, { ...plan.advice, mode: 'native' })).toBe('');
  expect(validationPlan('复现竞态并检查 10 次', { enabled: true }, {}, []).observe).toBe(false);
});
it('keeps text-only review scope, material warnings and no fabricated tool instruction', () => {
  const prompt = reviewPrompt(
    { goal: 'Review', summary: 'test', tasks: [] },
    [
      {
        ok: true,
        agent: 'codex',
        task: { title: 'one', instructions: 'test', type: 'general', id: '1', dependsOn: [] },
        status: 'done',
        filesChanged: ['src/a.ts'],
        text: 'first\n' + 'part\n'.repeat(350) + '风险：尚未验证竞态\n' + 'part\n'.repeat(350) + 'last',
      },
    ],
    false,
    false,
    'kimi',
    'smart',
  );
  expect(prompt).toContain('尚未验证竞态');
  expect(prompt).toContain('文字复核');
  expect(prompt.length).toBeLessThan(1400);
});
