import { statSync } from 'node:fs';
import { devNull } from 'node:os';
import { join, win32 } from 'node:path';

export const windows = process.platform === 'win32';
export const system32 = join(process.env.SystemRoot || 'C:\\Windows', 'System32');

// Git for Windows can reject Node's \\.\nul as a config file even for
// --version. Use the DOS device name and keep user/system config disabled.
export const isolatedGitEnv = {
  GIT_CONFIG_GLOBAL: windows ? 'NUL' : devNull,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_TERMINAL_PROMPT: '0',
} as const;

type Command = { cmd: string; args: string[] };

const entrypoints: Record<string, string> = {
  npm: 'npm/bin/npm-cli.js',
  npx: 'npm/bin/npx-cli.js',
  kimi: '@moonshot-ai/kimi-code/dist/main.mjs',
  dsh: '@deepseek-ai/dsh/lib/bin.js',
  codex: '@openai/codex/bin/codex.js',
  claude: '@anthropic-ai/claude-code/cli.js',
  yarn: 'yarn/bin/yarn.js',
  pnpm: 'pnpm/bin/pnpm.cjs',
};

// Don't let CreateProcess search the active (potentially untrusted) project for an executable.
// Run npm shims through Node, keeping prompts and filenames out of cmd.exe.
export function windowsCommand(
  file: string,
  args: string[],
  path: string,
  exists: (p: string) => boolean = (p) => {
    try {
      return !!statSync(p, { throwIfNoEntry: false })?.isFile();
    } catch {
      return false;
    }
  },
): Command {
  const dirs = path
    .split(';')
    .map((p) => p.replace(/^"|"$/g, ''))
    .filter((p) => win32.isAbsolute(p));
  const explicit = win32.isAbsolute(file);
  const locations = explicit ? [win32.dirname(file)] : dirs;
  const name = win32.basename(file);
  const base = name.replace(/\.(cmd|exe)$/i, '').toLowerCase();
  if (!explicit && name !== file) throw new Error('Windows 自定义程序请使用绝对路径。');
  for (const dir of locations) {
    const target = win32.join(dir, name);
    if (!/\.(cmd|bat|ps1)$/i.test(name)) {
      const exe = /\.exe$/i.test(name) ? target : target + '.exe';
      if (exists(exe)) return { cmd: exe, args };
    }
    const script = /\.(cjs|mjs|js)$/i.test(name) && explicit ? target : undefined;
    const shim = /\.cmd$/i.test(name) ? target : target + '.cmd';
    if (!script && !exists(shim)) continue;
    const entries = script
      ? [script]
      : [
          ...(Object.hasOwn(entrypoints, base) ? [win32.join(dir, 'node_modules', entrypoints[base])] : []),
          ...(['pnpm', 'yarn', 'npm', 'npx'].includes(base)
            ? [win32.join(dir, 'node_modules/corepack/dist', base + '.js')]
            : []),
        ];
    const entry = entries.find(exists);
    if (!entry) continue;
    const node = [dir, ...dirs].map((d) => win32.join(d, 'node.exe')).find(exists);
    if (node) return { cmd: node, args: [entry, ...args] };
  }
  throw new Error(file + ': command not found (请检查 PATH，或指定 .exe 或 Node.js 入口文件)');
}

export function resolveCommand(cmd: string, args: string[], env = process.env): Command {
  if (!windows) return { cmd, args };
  return windowsCommand(cmd, args, env.PATH ?? env.Path ?? '');
}

export function powerShellQuote(value: string) {
  if (/[\x00-\x1f\x7f]/.test(value)) throw new Error('命令包含无效字符。');
  return "'" + value.replace(/['\u2018\u2019\u201a\u201b]/g, '$&$&') + "'";
}
