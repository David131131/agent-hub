import { constants } from 'node:fs';
import { access, realpath } from 'node:fs/promises';
import { delimiter, dirname, isAbsolute, join, relative, sep } from 'node:path';

const windows = process.platform === 'win32';

export async function nodeExecutable(root: string) {
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (!isAbsolute(dir)) continue;
    try {
      const file = await realpath(join(dir, windows ? 'node.exe' : 'node'));
      const rel = relative(root, file);
      if (!rel.startsWith('..' + sep) && !isAbsolute(rel)) continue;
      await access(file, constants.X_OK);
      return file;
    } catch {
      /* try the next absolute PATH entry */
    }
  }
  throw new Error('找不到可用的 Node.js，请先检查运行环境。');
}

export function previewEnvironment(node: string, home: string): NodeJS.ProcessEnv {
  const system = windows ? join(process.env.SystemRoot || 'C:\\Windows', 'System32') : '/usr/bin:/bin';
  return {
    PATH: dirname(node) + delimiter + system,
    HOME: home,
    TEMP: home,
    TMP: home,
    TMPDIR: home,
    NODE_ENV: 'development',
    NO_COLOR: '1',
    ...(windows ? { SystemRoot: dirname(system), USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home } : {}),
  };
}
