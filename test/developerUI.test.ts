import { describe, it, expect } from 'vitest';
import {
  fileSymbols,
  isDefinition,
  diagnosticLocation,
  runtimeDiagnostics,
  safeDiagnostic,
} from '../desktop/src/components/development/navigation.js';

describe('project code navigation', () => {
  const root = '/Users/demo/Orbit example';
  it('finds symbols, not control branches, and selects the name if a keyword starts the same way', () => {
    const code =
      'export function f(a: number) {\n  if (a) {\n    return a\n  }\n}\nconst co = 1\nexport interface Event {}\nclass 名称 {\n  get 余额() {\n  }\n}';
    const found = fileSymbols('a.ts', code, '');
    expect(found.map((m) => [m.excerpt.slice(m.offset, m.offset + m.length), m.line, m.column])).toEqual([
      ['f', 1, 17],
      ['co', 6, 7],
      ['Event', 7, 18],
      ['名称', 8, 7],
      ['余额', 9, 7],
    ]);
    expect(found.every(isDefinition)).toBe(true);
    expect(fileSymbols('notes.md', '## Some entry\n### More notes', 'entry')[0].line).toBe(1);
    expect(fileSymbols('main.py', 'async def run(x):\n    pass', 'RUN')[0].column).toBe(11);
  });
  it('bounds work for outsized files', () => {
    expect(fileSymbols('file.ts', 'const x = 2;\n'.repeat(80000), '').length).toBe(300);
    expect(fileSymbols('file.ts', '\n'.repeat(51000) + 'const end = 1', '')).toEqual([]);
  });
  it.each([
    ['at total (/Users/demo/Orbit example/web/calc.js:12:9)', 'web/calc.js', 12, 9],
    ['at async file:///Users/demo/Orbit%20example/web/bill%20total.js:12:8', 'web/bill total.js', 12, 8],
    ['src/widget.tsx(20,7): error TS2322', 'src/widget.tsx', 20, 7],
    ['  File "/Users/demo/Orbit example/src/calc.py", line 19, in compute', 'src/calc.py', 19, 1],
    ['./src/账单.js:88', 'src/账单.js', 88, 1],
  ] as const)('recognizes %s', (line, path, n, column) => {
    expect(diagnosticLocation(line, root)).toEqual({ path, line: n, column });
  });
  it('supports local Windows paths only inside this project', () => {
    const base = String.raw`D:\Orbit`;
    expect(diagnosticLocation(String.raw`at print (D:\Orbit\src\run.js:2:5)`, base)).toEqual({
      path: 'src/run.js',
      line: 2,
      column: 5,
    });
    expect(diagnosticLocation('at file:///D:/Orbit/app.ts:3:10', base)).toEqual({
      path: 'app.ts',
      line: 3,
      column: 10,
    });
    expect(diagnosticLocation('at file:///D:/Orbit-old/app.ts:3:10', base)).toBeUndefined();
  });
  it('rejects outside and sensitive locations and never opens a URL', () => {
    for (const line of [
      'file:///Users/demo/Orbit%20example/%2e%2e/no.ts:12:2',
      '../../bad.js:1:2',
      'at file://example.com/test.ts:1',
      'file:///Users/demo/Orbit%20example/.env.test:2:2',
      'a.ts:0',
      'node_modules/a.js:3:3',
      'at http://example.com/a.js:9:2',
      'File "/Users/a/example/app.py", line 32',
      'a.js:1:0',
      'credentials.txt:1',
      '~/other.js:5',
    ])
      expect(diagnosticLocation(line, root), line).toBeUndefined();
  });
  it('pairs one Node.js diagnostic with the project frame without attaching other output', () => {
    const logs = [
      'TypeError: Invalid amount',
      '    at node:internal/process:22:1',
      '    at total (/Users/demo/Orbit example/web/calc.js:2:5)',
      'Error: no frame',
    ];
    const rows = runtimeDiagnostics(logs, root);
    expect(rows[0]).toEqual({
      text: logs[0],
      count: 1,
      at: { path: 'web/calc.js', line: 2, column: 5 },
      level: 'error',
    });
    expect(rows[3].at).toBeUndefined();
  });
  it('pairs a Python error with its nearest frame only', () => {
    const rows = runtimeDiagnostics(
      [
        'Traceback (most recent call last):',
        '  File "app.py", line 1',
        '  File "lib/calcs.py", line 8',
        '    raise ZeroDivisionError()',
        '        ~~^~~',
        'ZeroDivisionError: division by zero',
      ],
      root,
    );
    expect(rows.at(-1)?.at).toEqual({ path: 'lib/calcs.py', line: 8, column: 1 });
    expect(
      runtimeDiagnostics(['  File "app.py", line 1', 'message', 'Error: not related'], root).at(-1)?.at,
    ).toBeUndefined();
  });
  it('omits common credentials, external local paths and previously redacted material', () => {
    expect(safeDiagnostic('at total (/Users/demo/Orbit example/web/calc.js:2:5)', root)).toBe(
      'at total (web/calc.js:2:5)',
    );
    for (const s of [
      '[已隐藏]',
      '[已隐藏敏感内容]',
      'Error: token = ready',
      'See /Users/another/work',
      'a'.repeat(700) + ' authorization: example',
    ])
      expect(safeDiagnostic(s, root)).toBeUndefined();
    expect(safeDiagnostic('z'.repeat(641), root)).toBe('z'.repeat(639) + '…');
  });
});
