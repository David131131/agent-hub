import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import * as nativeFs from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { assertProject, projectKey } from '../../../src/core/projectIdentity.js';
import { invalidWindowsName } from '../../../src/core/windowsPaths.js';
import { electronProvider } from '../runtime/electron/index.js';

const fs: typeof nativeFs = process.versions.electron
  ? createRequire(import.meta.url)('original-fs').promises
  : nativeFs;
const unavailable = () => Error('无法核对原项目的标准本机 Electron 安装。请检查依赖和目录链接后重试。');
const stale = () => Error('复验项目、候选或 Electron 依赖已变化，请重新确认。');

async function manifest(root: string) {
  const file = join(root, 'package.json');
  if ((await fs.realpath(file)) !== file) throw unavailable();
  const info = await fs.lstat(file, { bigint: true });
  if (!info.isFile() || info.nlink !== 1n || info.size > 524288n) throw unavailable();
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
  try {
    const data = Buffer.alloc(Number(info.size));
    const { bytesRead } = await handle.read(data, 0, data.length, 0);
    const after = await handle.stat({ bigint: true });
    if (
      bytesRead !== data.length ||
      after.dev !== info.dev ||
      after.ino !== info.ino ||
      after.ctimeNs !== info.ctimeNs ||
      after.size !== info.size
    )
      throw stale();
    return JSON.parse(data.toString('utf8'));
  } finally {
    await handle.close();
  }
}

function declaration(pkg: Record<string, Record<string, unknown>>) {
  return pkg.dependencies?.electron ?? pkg.devDependencies?.electron ?? pkg.optionalDependencies?.electron;
}

// No npm scripts, package imports or user-supplied install paths. Require a
// standard distribution already verified by the same local Electron provider
// that will independently inspect the completed copy before launch.
export async function distribution(project: string, source: string) {
  if (project === source || (await fs.realpath(project)) !== project || (await fs.realpath(source)) !== source)
    throw stale();
  const originalKey = projectKey(project);
  const candidateKey = projectKey(source);
  const [installed] = await electronProvider.inspect(project);
  if (!installed || installed.unavailable) throw unavailable();
  const [candidate] = await electronProvider.inspect(source);
  if (!candidate || candidate.entry === 'package.json' || candidate.entry.startsWith('.vite/'))
    throw Error('候选版本缺少可直接启动的 Electron 入口。请先检查构建结果。');
  const original = await manifest(project);
  const next = await manifest(source);
  const meta = await manifest(join(project, 'node_modules/electron'));
  if (declaration(original) !== declaration(next))
    throw Error('候选的 Electron 依赖声明已变化，不能直接沿用原项目的安装。');
  if (Object.keys(next.dependencies ?? {}).some((name) => name !== 'electron'))
    throw Error('候选声明了其他运行依赖。复验只复制 Electron，不会安装或借用其他包，请检查构建结果或手动试运行。');
  return {
    project,
    source,
    entry: candidate.entry,
    version: meta.version as string,
    async validate() {
      assertProject(project, originalKey);
      assertProject(source, candidateKey);
      const [current] = await electronProvider.inspect(project);
      const [checked] = await electronProvider.inspect(source);
      if (
        !current ||
        current.unavailable ||
        current.fingerprint !== installed.fingerprint ||
        !checked ||
        checked.fingerprint !== candidate.fingerprint
      )
        throw stale();
    },
  };
}
export type Distribution = Awaited<ReturnType<typeof distribution>>;

// A clean Git checkout can still contain ignored scripts or private data.
// Limit the candidate side of a replay to paths in the verified commit.
export async function trackedPaths(root: string, head: string, signal: AbortSignal) {
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(head)) throw stale();
  const { stdout } = await promisify(execFile)('git', ['ls-tree', '-r', '-z', '--name-only', head], {
    cwd: root,
    signal,
    timeout: 15000,
    maxBuffer: 8 * 1024 * 1024,
    encoding: 'utf8',
    windowsHide: true,
  });
  const paths = new Set<string>();
  for (const name of stdout.split('\0')) {
    if (!name) continue;
    const parts = name.split('/');
    if (
      invalidWindowsName(name) ||
      parts.some((p) => !p || p === '..' || p === '.') ||
      parts.length > 40 ||
      parts.some((p) => p.toLowerCase() === 'node_modules')
    )
      throw Error('候选包含不支持的依赖目录或文件路径。');
    let prefix = '';
    for (const part of parts) {
      prefix = prefix ? prefix + '/' + part : part;
      paths.add(prefix);
    }
    if (paths.size > 60000) throw Error('候选文件过多，无法创建临时复验副本。');
  }
  return paths;
}

// Only runtime files from the npm electron package. In particular do not
// import package JS, other node_modules, app overrides or arbitrary resources.
export function distributionFile(path: string) {
  if (/^(?:package\.json|path\.txt|dist\/version)$/.test(path)) return true;
  if (process.platform === 'darwin') {
    const base = 'dist/Electron.app/Contents/';
    if (!path.startsWith(base)) return false;
    const file = path.slice(base.length);
    if (/^(?:Info\.plist|PkgInfo|MacOS\/Electron|Resources\/(?:default_app\.asar|electron\.icns))$/.test(file))
      return true;
    if (
      /^Frameworks\/Electron Helper(?: \((?:GPU|Renderer|Plugin)\))?\.app\/Contents\/(?:Info\.plist|PkgInfo|MacOS\/Electron Helper(?: \((?:GPU|Renderer|Plugin)\))?)$/.test(
        file,
      )
    )
      return true;
    const framework = file.match(
      /^Frameworks\/(Electron Framework|Squirrel|Mantle|ReactiveObjC)\.framework\/Versions\/A\/(.+)$/,
    );
    if (!framework) return false;
    const [, name, part] = framework;
    if (part === name || part === 'Resources/Info.plist') return true;
    if (name === 'Squirrel' && part === 'Resources/ShipIt') return true;
    return (
      name === 'Electron Framework' &&
      /^(?:Helpers\/chrome_crashpad_handler|Libraries\/(?:lib(?:EGL|GLESv2|ffmpeg|vk_swiftshader)\.dylib|vk_swiftshader_icd\.json)|Resources\/(?:[\w-]+\.lproj\/locale\.pak|chrome_\d+_percent\.pak|icudtl\.dat|MainMenu\.nib|resources\.pak|(?:snapshot_blob|v8_context_snapshot)(?:\.\w+)?\.bin))$/.test(
        part,
      )
    );
  }
  return /^dist\/(?:electron(?:\.exe)?|chrome-sandbox|chrome_crashpad_handler|chrome_\d+_percent\.pak|icudtl\.dat|resources\.pak|resources\/default_app\.asar|locales\/[\w-]+\.pak|(?:snapshot_blob|v8_context_snapshot)\.bin|(?:libEGL|libGLESv2|libffmpeg|libvk_swiftshader|libvulkan)\.so(?:\.1)?|(?:d3dcompiler_47|ffmpeg|libEGL|libGLESv2|vk_swiftshader|vulkan-1|dxcompiler|dxil)\.dll|vk_swiftshader_icd\.json)$/.test(
    path,
  );
}
