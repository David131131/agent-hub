import { execFile } from 'node:child_process';
import { userInfo } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { parse, type Context } from './http.js';

const execute = promisify(execFile);

// A loopback HTTP server can route to another machine through LM Link.
// Use only the user's installed lms binary and fixed, read-only status commands.
// Never use the project directory, PATH lookup, model arguments, or caller tokens.
export async function localLmStudio({ service, signal }: Context): Promise<boolean> {
  try {
    if (service.host !== '127.0.0.1') return false;
    const home = userInfo().homedir;
    const win = process.platform === 'win32';
    const file = join(home, '.lmstudio', 'bin', win ? 'lms.exe' : 'lms');
    async function status(kind: 'server' | 'link') {
      signal.throwIfAborted();
      const { stdout } = await execute(file, [kind, 'status', '--json'], {
        cwd: home,
        signal,
        timeout: 3000,
        windowsHide: true,
        maxBuffer: 512 * 1024,
        env: win
          ? {
              USERPROFILE: home,
              SystemRoot: process.env.SystemRoot,
              LOCALAPPDATA: process.env.LOCALAPPDATA,
              APPDATA: process.env.APPDATA,
            }
          : { HOME: home, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' },
      });
      return parse(stdout);
    }
    const server = await status('server');
    if (server.running !== true || server.port !== service.port) return false;
    const link = await status('link');
    return (
      link.enabled !== true &&
      link.status !== 'online' &&
      Array.isArray(link.issues) &&
      link.issues.includes('deviceDisabled') &&
      Array.isArray(link.peers) &&
      link.peers.length === 0
    );
  } catch {
    signal.throwIfAborted();
    return false;
  }
}
