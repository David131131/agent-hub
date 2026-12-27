import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tempDir } from './helpers.js';
import { saveSkills } from '../src/core/leadSkills/index.js';
import { reviewAdvice, validationAdvice } from '../src/core/validationAdvice.js';
import { codexEvents } from '../src/core/adapters/usage.js';
import type { NativeCheckEvent } from '../src/core/validationPolicy.js';

let home: string;
beforeEach(() => {
  home = tempDir('native-validation-');
  vi.stubEnv('AGENT_HUB_HOME', home);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

const coverage = '由 Hub 校验静态引用。请自测登录失败分支。';
const work = { checks: true, page: true, coverage, mode: 'smart' } as const;
it.each([
  ['codex@dev', '失败行'],
  ['claude', '子任务'],
  ['gemini', '异常'],
  ['dsh', '列目录'],
  ['ollama', '已授权'],
  ['compatible@dev', '已授权'],
  ['lmstudio', '已授权'],
] as const)('gives %s a short worker hint and only the supplied coverage', (member, hint) => {
  const text = validationAdvice(member, '开发页面', work);
  expect(text).toContain(hint);
  expect(text.split(coverage)).toHaveLength(2);
  expect(text).not.toMatch(/7 种尺寸|Hub 将按项目设置|无须重复/);
  expect(text).toContain('用户指定的测试');
  expect(text).toContain('项目必测项');
  expect(text).toContain('故障复现');
  expect(text).toContain('未验');
  expect(text.length).toBeLessThan(190);
  const review = reviewAdvice(member, 'smart');
  if (hint === '已授权') {
    expect(text).not.toContain('原生工具');
    expect(review).toContain('只依据');
  } else expect(review).toContain('只读核对');
});

it('distinguishes depth, keeps repairs and never assumes user-requested checks were performed', () => {
  const get = (mode: 'smart' | 'economy' | 'deep') =>
    validationAdvice('codex', '修复', { ...work, mode, repair: true });
  expect(get('economy')).toContain('直接影响');
  expect(get('deep')).toContain('边界');
  expect(get('smart')).toContain('同版同环境');
  for (const mode of ['smart', 'deep', 'economy'] as const) {
    expect(get(mode)).toContain('原条件复现');
    expect(get(mode)).toContain('项目必测项');
    expect(validationAdvice('kimi', 'review website', { ...work, mode })).toBe('');
    expect(reviewAdvice('kimi', mode)).toContain('只依据所给材料');
    expect(reviewAdvice('kimi', mode)).not.toMatch(/工具|只读核对/);
  }
});

it('keeps only necessary image instructions with native preference or disabled suggestions', () => {
  const image = { ...work, repair: true, image: true };
  expect(validationAdvice('codex', 'web', { ...work, mode: 'native' })).toBe('');
  expect(reviewAdvice('kimi', 'native')).toBe('');
  expect(validationAdvice('claude', 'web', { ...work, checks: false })).toBe('');
  expect(validationAdvice('codex', 'web', { ...image, mode: 'native' })).toMatch(/^图片 1 .*勿再次生图/);
  const dsh = validationAdvice('dsh', 'web', { ...image, mode: 'native' });
  expect(dsh).toContain('仅供复制');
  expect(dsh).not.toContain(coverage);
  saveSkills({ disabled: ['efficient-validation', 'targeted-repair'], preference: '' });
  expect(validationAdvice('dsh', 'web', image)).toBe(dsh);
  expect(validationAdvice('gemini', 'web', work)).toBe('');
  expect(reviewAdvice('claude', 'deep')).toBe('');
});

const thread = randomUUID();
const start = [{ type: 'thread.started', thread_id: thread }, { type: 'turn.started' }];
const end = { type: 'turn.completed', usage: { input_tokens: 42, output_tokens: 3 } };
function pair(id: string, command: string, exit = 0) {
  const common = { type: 'command_execution', command, id };
  return [
    { type: 'item.started', item: { ...common, status: 'in_progress', exit_code: null } },
    {
      type: 'item.completed',
      item: { ...common, aggregated_output: 'private output', status: exit ? 'failed' : 'completed', exit_code: exit },
    },
  ];
}

function collect(frames: unknown[], resumeId?: string) {
  const checks: NativeCheckEvent[] = [];
  const progress: string[] = [];
  const stream = codexEvents((chunk) => progress.push(chunk), undefined, {
    mode: 'worker',
    resumeId,
    onNativeCheck: (e) => checks.push(e),
  });
  const json = frames.map((value) => JSON.stringify(value)).join('\n');
  for (let i = 0; i < json.length; i += 29) stream.push(json.slice(i, i + 29), 'stdout');
  const result = stream.finish();
  return { checks, progress, result };
}

it('pairs item IDs, ignores duplicate receipts and compares exact commands only within one process', () => {
  const command = "/bin/zsh -lc 'npm test -- test/private-file.test.ts'";
  const [a, b] = pair('item_0', command);
  const frames = [
    ...start,
    a,
    b,
    b,
    ...pair('item_0', command),
    ...pair('item_1', command),
    ...pair('item_2', 'npm test -- test/other.test.ts'),
    end,
  ];
  const { checks, progress, result } = collect(frames, thread);
  expect(checks).toHaveLength(3);
  const key = checks[0].key;
  expect(key).toMatch(/^[0-9a-f]{64}$/);
  expect(checks[0]).toEqual({ kind: 'test', key, result: 'passed' });
  expect(checks[1]).toEqual({ kind: 'test', key, result: 'passed' });
  expect(checks[2].key).not.toBe(key);
  expect(collect(frames).checks[0].key).not.toBe(key);
  expect(result.tokens).toBe(45);
  expect(JSON.stringify({ checks, progress, result })).not.toMatch(/private|npm|item_0|thread_id/);
});

it('accepts explicit supported invocations and ignores text, shell combinations and indeterminate results', () => {
  const frames = [
    ...start,
    ...pair('t', 'npm --prefix desktop run typecheck'),
    ...pair('l', 'pnpm lint', 1),
    ...pair('b', 'yarn build'),
    ...pair('v', 'npx vitest run test/example.ts'),
    ...[
      'echo npm test',
      'npm test && echo OK',
      'npm test | tail',
      'npm test --help',
      'echo "OK"',
      'git diff',
      'npm run test --if-present',
      'npm test; exit 0',
      'npm test > /dev/null',
      'npm test $(echo x)',
      'npm run test\ntrue',
      'npm test --dry-run',
      'npm test ' + 'a'.repeat(4100),
    ].flatMap((cmd, i) => pair('s' + i, cmd)),
    { type: 'item.completed', item: { type: 'agent_message', text: 'npm test passed' } },
    end,
  ];
  expect(collect(frames).checks.map((e) => e.kind)).toEqual(['typecheck', 'lint', 'build', 'test']);
});

it('ignores mismatches, reversal, invalid sessions, stderr, aborted runs and post-turn arrivals', () => {
  const [a, b] = pair('item_1', 'npm test');
  const bad = (props: object) => ({ ...b, item: { ...b.item, ...props } });
  for (const frame of [
    bad({ status: 'failed' }),
    bad({ exit_code: '0' }),
    bad({ exit_code: null }),
    bad({ id: 'other' }),
    bad({ type: 'mcp_tool_call' }),
    bad({ thread_id: randomUUID() }),
    bad({ command: 'npm run lint' }),
  ]) {
    expect(collect([...start, a, frame, end]).checks).toEqual([]);
  }
  for (const frames of [
    [a, b],
    [...start, a, a, b],
    [...start, b, a, b],
    [...start, a, end, b],
    [...start, ...start, a, b],
    [...start, a, { type: 'turn.failed' }, b],
  ])
    expect(collect(frames).checks).toEqual([]);
  expect(collect([...start, a, b, end], randomUUID()).checks).toEqual([]);
  const onNativeCheck = vi.fn();
  const frame = JSON.stringify(b) + '\n';
  const controller = new AbortController();
  const stream = codexEvents(undefined, undefined, { mode: 'worker', onNativeCheck, signal: controller.signal });
  stream.push([...start, a].map((e) => JSON.stringify(e) + '\n').join(''), 'stdout');
  stream.push(frame, 'stderr');
  controller.abort();
  stream.push(frame, 'stdout');
  stream.finish();
  expect(onNativeCheck).not.toHaveBeenCalled();
});

it('discards overlapping checks and resumes observation only after both have ended', () => {
  const [a, b] = pair('a', 'npm test');
  const [c, d] = pair('b', 'npm run typecheck');
  const { checks } = collect([...start, a, c, b, d, ...pair('c', 'npm run build'), end]);
  expect(checks.map((e) => e.kind)).toEqual(['build']);
});

it('counts failures without assuming identical errors or consulting private output', () => {
  const command = 'npm test';
  const { checks } = collect([
    ...start,
    ...pair('x', command, 1),
    ...pair('y', command, 1),
    ...pair('z', command, 2),
    ...pair('done', command),
    end,
  ]);
  expect(checks.map((e) => e.result)).toEqual(['failed', 'failed', 'failed', 'passed']);
  expect(new Set(checks.map((e) => e.key)).size).toBe(4);
  for (const check of checks) expect(check.key).toMatch(/^[a-f0-9]{64}$/);
});

it('keeps usage but abandons check pairing if stdout drops a frame', () => {
  const [a, b] = pair('a', 'npm test');
  for (const gap of ['{', 'null', 'x'.repeat(2000001)]) {
    const onNativeCheck = vi.fn();
    const stream = codexEvents(undefined, undefined, { mode: 'worker', onNativeCheck });
    for (const frame of [...start, a]) stream.push(JSON.stringify(frame) + '\n', 'stdout');
    stream.push(gap + '\n', 'stdout');
    for (const frame of [b, end]) stream.push(JSON.stringify(frame) + '\n', 'stdout');
    expect(stream.finish().tokens).toBe(45);
    expect(onNativeCheck).not.toHaveBeenCalled();
  }
});
it('does not claim successful work for crossed turn IDs or a completion interleaved without a start', () => {
  const [a, b] = pair('x', 'npm test');
  const other = pair('foreign', 'npm test')[1];
  const crossed = [
    start[0],
    { ...start[1], turn_id: 'first' },
    { ...a, turn_id: 'first' },
    { ...b, turn_id: 'second' },
    end,
  ];
  expect(collect(crossed).checks).toEqual([]);
  expect(collect([...start, a, other, b, end]).checks).toEqual([]);
});

it('stops observation at the item cap and for independent image generation', () => {
  const frames = Array.from({ length: 512 }, (_, i) => ({
    type: 'item.completed',
    item: { id: 'id' + i, type: 'reasoning' },
  }));
  expect(collect([...start, ...frames, ...pair('a', 'npm test'), end]).checks).toEqual([]);
  const onNativeCheck = vi.fn();
  const stream = codexEvents(undefined, undefined, { mode: 'worker', isolatedMedia: true, onNativeCheck });
  for (const frame of [...start, ...pair('a', 'npm test'), end]) stream.push(JSON.stringify(frame) + '\n', 'stdout');
  expect(stream.finish().tokens).toBe(45);
  expect(onNativeCheck).not.toHaveBeenCalled();
});
