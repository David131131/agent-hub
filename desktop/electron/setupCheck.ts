import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, realpath, stat } from 'node:fs/promises';
import { delimiter, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { promisify } from 'node:util';
import { isolatedGitEnv, system32, windows } from '../../src/core/commands.js';
import { setupTimeouts, type GitProbe, type SetupCheck } from '../src/shared/gettingStarted.js';

const exec = promisify(execFile);

// No shell, user commands or repository configuration. In particular, don't
// start the macOS Git stub before the developer tools have been installed.
function within(root:string, path:string) {
  const rel=relative(root,path);
  return rel!=='..' && !rel.startsWith('..'+sep) && !isAbsolute(rel);
}

export async function gitProgram(path: string, exclude?:string) {
  for (const raw of path.split(delimiter)) {
    const folder = windows ? raw.replace(/^"|"$/g,'') : raw;
    if (!isAbsolute(folder) || windows && !/^[a-z]:[\\/]/i.test(folder)) continue;
    const target = join(folder, windows ? 'git.exe' : 'git');
    try {
      const resolved = await realpath(target);
      if (exclude && (within(exclude,target) || within(exclude,resolved))) continue;
      if ([target,resolved].some(file => /[\\/]node_modules[\\/]\.bin[\\/]/i.test(file))) continue;
      if (!(await stat(resolved)).isFile()) continue;
      await access(resolved,constants.X_OK);
      return resolved;
    } catch { /* Try the next PATH entry. */ }
  }
}

export function gitVersion(stdout:string): GitProbe {
  const version = /^git version (\d{1,4}\.\d{1,4}(?:\.\d{1,4})?)(?:\.windows\.\d+| \(Apple Git-[\d.]+\))?$/.exec(stdout.trim());
  return version ? { state:'ready', version:version[1] } : { state:'failed' };
}

export async function checkGit(path = process.env.PATH ?? ''): Promise<GitProbe> {
  const git = await gitProgram(path);
  if (!git) return {state:'missing'};
  const { versionMs } = setupTimeouts(windows);
  const options = {
    cwd:windows ? system32 : '/',
    windowsHide:true, maxBuffer:4096, encoding:'utf8' as const,
    env:{
      ...(windows && {SystemRoot:process.env.SystemRoot}),
      PATH:dirname(git)+delimiter+(windows ? system32 : '/usr/bin:/bin'),
      LC_ALL:'C', ...isolatedGitEnv,
    },
  };
  if (process.platform === 'darwin' && git === '/usr/bin/git') {
    try {
      const result = await exec('/usr/bin/xcode-select',['--print-path'],{...options,timeout:versionMs});
      if (!isAbsolute(result.stdout.trim())) return {state:'tools'};
    } catch { return {state:'tools'}; }
  }
  const signal = AbortSignal.timeout(versionMs);
  try {
    return gitVersion((await exec(git,['--version'],{...options,signal})).stdout);
  } catch { return {state:signal.aborted ? 'timeout' : 'failed'}; }
}

// Finder launches on a fresh Mac may only have Apple's Git installer stub.
// Never invoke it for a passive project status check. Cache only success, for
// the effective PATH. A newly installed Git becomes usable on the next check.
export function passiveGit() {
  let available: string|undefined;
  return async () => {
    const path=process.env.PATH ?? '';
    if (available===path) return true;
    const exe=await gitProgram(path);
    if (!exe || (process.platform==='darwin' && exe==='/usr/bin/git' && (await checkGit(path)).state!=='ready')) return false;
    available=path;
    return true;
  };
}

export function gitHelpURL(platform:NodeJS.Platform) {
  return 'https://git-scm.com/install/' + (platform === 'win32' ? 'windows' : platform === 'darwin' ? 'mac' : 'linux');
}

export function fromDiskImage(platform:NodeJS.Platform, packaged:boolean, file:string) {
  return packaged && platform === 'darwin' && (file.startsWith('/Volumes/') || file.includes('/AppTranslocation/'));
}

async function storageAccess(dir:string):Promise<SetupCheck['storage']> {
  try {
    if (!(await stat(dir)).isDirectory()) return 'restricted';
    await access(dir,constants.R_OK | constants.W_OK);
    return 'ready';
  } catch (error) {
    const parent=dirname(dir);
    if ((error as NodeJS.ErrnoException).code==='ENOENT' && parent !== dir) return storageAccess(parent);
    return ['EACCES','EPERM','EROFS','ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')
      ? 'restricted' : 'unknown';
  }
}

export function setupInspector() {
  let pending:Promise<SetupCheck>|undefined;
  return (packaged:boolean, data:string) => {
    // A focus event and a user refresh can overlap. Never cache an old failure.
    pending ??= Promise.all([checkGit(),storageAccess(data)]).then(([git,storage])=>({
      git, storage, moveToApplications:fromDiskImage(process.platform,packaged,process.execPath),
    })).finally(()=>{pending=undefined;});
    return pending;
  };
}
