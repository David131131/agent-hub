import type { NativeCheckEvent } from '../validationPolicy.js';

type Kind = NativeCheckEvent['kind'];

// Recognize simple invocations only. Never evaluate a shell expression, inspect
// scripts or run --help. A successful exit describes the command, not coverage.
export function checkKind(raw: string): Kind | undefined {
  if (!raw || raw.length > 4096) return;
  const wrapper = /^(?:\/(?:usr\/)?bin\/)?(?:bash|zsh|sh) -(?:lc|c) (['"])([^'"]+)\1$/.exec(raw);
  const command = wrapper?.[2] ?? raw;
  if (/[^A-Za-z0-9_./:@=+ -]/.test(command)) return;
  const words = command.trim().split(/ +/);
  if (words.length > 80) return;
  let i = 0;
  const runner = words[i++];
  let kind: Kind | undefined;

  if (['npm', 'pnpm', 'yarn', 'bun'].includes(runner)) {
    if (runner === 'npm' && words[i] === '--prefix') {
      i++;
      if (!words[i] || words[i].startsWith('-')) return;
      i++;
    }
    const run = words[i] === 'run';
    if (run) i++;
    const script = words[i++];
    if (script === 'test') kind = 'test';
    else if ((run || runner !== 'npm') && (script === 'typecheck' || script === 'lint' || script === 'build'))
      kind = script;
    if (!kind) return;
  } else {
    if (runner === 'npx' && words[i] === '--no-install') i++;
    const tool = runner === 'npx' ? words[i++] : runner;
    if (runner === 'npx' && !['vitest', 'jest', 'tsc', 'eslint'].includes(tool)) return;
    if (tool === 'vitest' && words[i] === 'run') {
      kind = 'test';
      i++;
    } else if (tool === 'jest' || tool === 'pytest') kind = 'test';
    else if (tool === 'tsc' && words[i] === '--noEmit') {
      kind = 'typecheck';
      i++;
    } else if (tool === 'eslint') kind = 'lint';
    else if (tool === 'node' && words[i] === '--test') {
      kind = 'test';
      i++;
    } else if (
      (tool === 'python' || tool === 'python3') &&
      words[i] === '-m' &&
      ['pytest', 'unittest'].includes(words[i + 1])
    ) {
      kind = 'test';
      i += 2;
    } else if ((tool === 'cargo' || tool === 'go') && (words[i] === 'test' || words[i] === 'build')) {
      kind = words[i++] as Kind;
    }
  }
  // Unknown options can change the operation (dry-run, list, watch, help...).
  if (
    !kind ||
    words
      .slice(i)
      .some(
        (word) =>
          word.startsWith('-') &&
          !/^(?:--|--run|--runInBand|--no-cache|--silent|--quiet|--noEmit|-q|-v{2,3})$/.test(word),
      )
  )
    return;
  return kind;
}
