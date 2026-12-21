import { writeBridge } from '../../windowProbe/child.js';
import { createHash, type Hash } from 'node:crypto';
import { constants } from 'node:fs';
import * as nativeFs from 'node:fs/promises';
import { createRequire } from 'node:module';
import { isAbsolute, join } from 'node:path';
import { invalidWindowsName } from '../../../../src/core/windowsPaths.js';
import type { RuntimeDetection } from '../../../src/shared/runtime.js';
import type { RuntimeProvider } from '../contract.js';

// Electron's virtual filesystem treats .asar archives as directories. Inspect
// the physical files, including the default app which bootstraps the project.
const fs: typeof nativeFs = process.versions.electron
  ? createRequire(import.meta.url)('original-fs').promises
  : nativeFs;
const mac = process.platform === 'darwin';
const windows = process.platform === 'win32';
const exe = mac ? 'Electron.app/Contents/MacOS/Electron' : windows ? 'electron.exe' : 'electron';
const resources = mac ? 'Electron.app/Contents/Resources' : 'resources';
const pkg = 'node_modules/electron/';
const dist = pkg + 'dist/';
const missing = '请检查项目内的 Electron 依赖和本机平台版本。仅支持已安装的标准发行目录，不自动安装依赖。';
const unavailableEntry = '请在 package.json 的 main 指定项目内已构建的 .js、.cjs 或 .mjs 普通文件（最多 16 MB）。';
const MB = 1024 * 1024;

// Read bounded files without evaluating project code, requiring its npm
// package, following links, or consulting PATH or ELECTRON_OVERRIDE_DIST_PATH.
// For very large native images record the file identity and header, not a copy.
async function inspectFile(root: string, name: string, hash: Hash, limit: number, native = false) {
  const path = join(root, name);
  if ((await fs.realpath(path)) !== path) throw Error();
  const st = await fs.lstat(path, { bigint: true });
  if (!st.isFile() || st.nlink !== 1n || st.size === 0n || (!native && st.size > BigInt(limit))) throw Error();
  const file = await fs.open(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
  try {
    const buf = Buffer.alloc(Math.min(limit, Number(st.size)));
    const { bytesRead } = await file.read(buf, 0, buf.length, 0);
    const check = await file.stat({ bigint: true });
    if (bytesRead !== buf.length || check.dev !== st.dev || check.ino !== st.ino ||
        check.size !== st.size || check.ctimeNs !== st.ctimeNs || check.nlink !== 1n) throw Error();
    hash.update(JSON.stringify([name, String(st.dev), String(st.ino), String(st.ctimeNs), String(st.size)])).update(buf);
    if (native) {
      const header = buf.toString('hex', 0, 4);
      // Reject a shell wrapper or an image for another OS. This is not a
      // signature check. The user must trust the project and dependencies.
      if (!(mac ? ['cffaedfe', 'cafebabe', 'cafebabf'].includes(header)
        : windows ? header.startsWith('4d5a') : header === '7f454c46')) throw Error();
      await fs.access(path, constants.X_OK);
    }
    return buf.toString('utf8');
  } finally {
    await file.close();
  }
}

function mainFile(value: unknown) {
  if (value === undefined) return 'index.js';
  if (typeof value !== 'string') return;
  const name = value.replace(/^\.\//, '');
  if (name.length > 512 || invalidWindowsName(name) || !/\.(?:[cm]?js)$/i.test(name) ||
      name.split('/').some(part => !part || part === '.' || part === '..' || /^node_modules$/i.test(part))) return;
  return name;
}

function safeName(value: unknown, scoped = false) {
  if (value === undefined) return true;
  if (typeof value !== 'string' || !value || value.length > 220 || invalidWindowsName(value)) return false;
  return !value.includes('/') || (scoped && /^@[\w.-]+\/[\w.-]+$/.test(value));
}

async function installedVersion(root: string, hash: Hash): Promise<string> {
  const read = (name: string, limit: number) => inspectFile(root, pkg + name, hash, limit);
  const meta = JSON.parse(await read('package.json', 512 * 1024));
  if (meta.name !== 'electron' || typeof meta.version !== 'string' ||
      !/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(meta.version)) throw Error();
  if ((await read('path.txt', 256)).trim().replaceAll('\\', '/') !== exe ||
      (await read('dist/version', 128)).trim() !== meta.version) throw Error();

  // A packaged app in resources takes precedence over the requested project.
  for (const override of ['app.asar', 'app']) {
    try {
      await fs.lstat(join(root, dist, resources, override));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw error;
    }
    throw Error();
  }
  await inspectFile(root, dist + resources + '/default_app.asar', hash, 8 * MB);
  await inspectFile(root, dist + exe, hash, 4096, true);
  if (mac) {
    const framework = 'Electron.app/Contents/Frameworks/Electron Framework.framework/';
    const image = join(root, dist, framework, 'Versions/A/Electron Framework');
    // Standard .framework bundles use a symlink to their active version.
    if (await fs.realpath(join(root, dist, framework, 'Electron Framework')) !== image) throw Error();
    await inspectFile(root, dist + framework + 'Versions/A/Electron Framework', hash, 4096, true);
  }
  return meta.version;
}

async function detect(root: string): Promise<RuntimeDetection | undefined> {
  if (!isAbsolute(root)) return;
  root = await fs.realpath(root);
  const hash = createHash('sha256').update(JSON.stringify([process.platform, root]));
  let project;
  try {
    project = JSON.parse(await inspectFile(root, 'package.json', hash, 512 * 1024));
  } catch {
    return;
  }
  const declared = [project?.dependencies, project?.devDependencies, project?.optionalDependencies]
    .some(deps => typeof deps?.electron === 'string');
  const standardStart = [project?.scripts?.start, project?.scripts?.dev]
    .some(script => typeof script === 'string' && /^electron\s+\.$/.test(script.trim()));
  if (!declared && !standardStart) return;
  const entry = mainFile(project.main);
  const result = (unavailable?: string, version?: string): RuntimeDetection => ({
    kind: 'electron', title: 'Electron 桌面应用', entry: entry ?? 'package.json',
    web: false, fingerprint: hash.digest('hex'), unavailable,
    details: version ? [
      '使用项目本地 Electron ' + version + ' 启动独立进程，不执行 npm 脚本。',
      '使用临时用户数据目录。项目代码仍可访问本机文件与网络，请仅运行可信项目。',
      '运行中只表示进程存活。勾选桌面验收后另行核对窗口和功能。',
    ] : undefined,
  });
  if (!entry) return result(unavailableEntry);
  if (!safeName(project.name, true) || !safeName(project.productName))
    return result('请检查 package.json 的 name 与 productName，应用名称不能指向其他目录。');
  try {
    await inspectFile(root, entry, hash, 16 * MB);
  } catch {
    return result(unavailableEntry);
  }
  try {
    return result(undefined, await installedVersion(root, hash));
  } catch {
    return result(missing);
  }
}

export const electronProvider: RuntimeProvider = {
  async inspect(root) {
    const detection = await detect(root).catch(() => undefined);
    return detection ? [detection] : [];
  },
  async prepare(ctx, selected) {
    ctx.signal.throwIfAborted();
    const current = await detect(ctx.root);
    if (selected.kind !== 'electron' || selected.web || selected.unavailable || !current || current.unavailable ||
        selected.entry !== current.entry || current.fingerprint !== selected.fingerprint)
      throw Error(current?.unavailable ?? 'Electron 项目或依赖已变化，请刷新后重新确认。');
    if (!isAbsolute(ctx.home) || !(await fs.lstat(ctx.home)).isDirectory())
      throw Error('无法创建独立的临时用户数据目录。');
    ctx.signal.throwIfAborted();
    const profile = await fs.mkdtemp(join(ctx.home, 'electron-profile-'));
    ctx.signal.throwIfAborted();
    // RuntimeManager supplies an isolated HOME, CFFIXED_USER_HOME, AppData
    // and XDG paths. Do not pass an inherited environment or request IPC.
    const bridge = ctx.desktop ? await writeBridge(ctx.home) : undefined;
    return {
      ...(bridge ? { windowBridge: true } : {}),
      executable: join(ctx.root, dist, exe),
      args: ['--user-data-dir=' + profile, '--disable-background-networking', ...(bridge ? ['--require', bridge] : []), '.'],
      cwd: ctx.root, ready: 'process', fingerprint: current.fingerprint,
    };
  },
};
