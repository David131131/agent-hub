import { spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';

/**
 * macOS GUI apps launched from Finder/Dock do not inherit shell PATH entries such as
 * /opt/homebrew/bin or ~/.local/bin. Enrich process.env.PATH before detecting/spawning CLIs.
 */
export function enrichProcessPath(): string {
  const home = homedir();
  const extra = [
    join(home, '.local', 'bin'),
    '/opt/homebrew/bin',
    '/opt/homebrew/sbin',
    '/usr/local/bin',
    join(home, '.npm-global', 'bin'),
    join(home, '.volta', 'bin'),
    join(home, '.asdf', 'shims'),
  ];
  // Finder does not source nvm.sh. Include installed versions without executing shell profiles.
  const versions = join(home, '.nvm', 'versions', 'node');
  try {
    const installed = readdirSync(versions)
      .filter((v) => /^v\d+\.\d+\.\d+$/.test(v))
      .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
    extra.push(...installed.map((v) => join(versions, v, 'bin')));
  } catch {
    /* nvm is optional */
  }
  const current = (process.env.PATH ?? '').split(delimiter).filter(Boolean);
  const seen = new Set(current);
  for (const dir of extra) {
    // Keep install destinations discoverable even when the first CLI has yet to create them.
    if (!seen.has(dir)) {
      current.push(dir);
      seen.add(dir);
    }
  }
  const merged = current.join(delimiter);
  process.env.PATH = merged;
  return merged;
}

function escapeAppleScriptString(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

export function shellQuote(s: string): string {
  if (/^[a-zA-Z0-9_./:-]+$/.test(s)) return s;
  return `'${s.replace(/'/g, "'\\''")}'`;
}

export function loginCommandText(login: { cmd: string; args: string[] }) {
  const words = [login.cmd, ...login.args];
  if (!login.cmd || words.some((w) => /[\x00-\x1f\x7f]/.test(w))) throw new Error('登录命令包含无效字符。');
  return words.map(shellQuote).join(' ');
}

export function openInTerminal(command: string): Promise<{ ok: boolean; message: string }> {
  if (process.platform === 'darwin') {
    const wrapped = `export PATH=${shellQuote(process.env.PATH ?? '')}; ${command}`;
    const script = `tell application "Terminal"\n  activate\n  do script "${escapeAppleScriptString(wrapped)}"\nend tell`;
    return new Promise((resolve) => {
      const child = spawn('osascript', ['-e', script], { stdio: ['ignore', 'pipe', 'pipe'] });
      let stderr = '';
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (d: string) => (stderr += d));
      child.on('error', (err) => resolve({ ok: false, message: `无法打开 Terminal：${err.message}` }));
      child.on('close', (code) => {
        if (code === 0) resolve({ ok: true, message: '已在 Terminal 中打开，请按提示完成操作后回来刷新状态。' });
        else resolve({ ok: false, message: `打开 Terminal 失败：${stderr.trim() || `exit ${code}`}` });
      });
    });
  }
  return Promise.resolve({
    ok: false,
    message: `当前平台暂不支持一键唤起终端，请手动运行：${command}`,
  });
}
