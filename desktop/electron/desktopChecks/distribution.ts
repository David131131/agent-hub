import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { assertProject, projectKey } from '../../../src/core/projectIdentity.js';
import { invalidWindowsName } from '../../../src/core/windowsPaths.js';
import type { RepairPreflight } from '../../src/shared/repairs.js';
import { electronProvider } from '../runtime/electron/index.js';
import { redact } from '../runtime/process.js';
import { checkVersion, inspectDependencies, needsLock } from './replayDependencies.js';
import {
  fs,
  physical,
  object,
  parseManifest,
  ReplayFailure,
  stale,
  unsupported,
  type Manifest,
} from './replayFiles.js';

function declaration(pkg: Manifest) {
  return (
    object(pkg.dependencies ?? {}).electron ??
    object(pkg.devDependencies ?? {}).electron ??
    object(pkg.optionalDependencies ?? {}).electron
  );
}

async function git(root: string, args: string[], signal: AbortSignal) {
  try {
    const { stdout } = await promisify(execFile)('git', ['--no-replace-objects', ...args], {
      cwd: root,
      signal,
      timeout: 15000,
      maxBuffer: 8 * 1024 * 1024,
      encoding: 'utf8',
      windowsHide: true,
    });
    return stdout;
  } catch {
    signal.throwIfAborted();
    unsupported('无法只读核对 Git 提交，请检查本机仓库与候选记录。');
  }
}

// Check the raw Git blob rather than invoking project-defined clean filters.
async function committed(root: string, blobs: Map<string, string>, file: string, limit: number) {
  const id = blobs.get(file);
  if (!id)
    unsupported(
      '请将 ' +
        (file === 'package-lock.json'
          ? 'package-lock.json v3'
          : file === 'package.json'
            ? file
            : '已构建的 Electron 入口') +
        ' 纳入同一 Git 提交后再复验。',
    );
  const { data } = await physical(join(root, file), limit);
  const matches = (bytes: Buffer) =>
    createHash(id.length === 40 ? 'sha1' : 'sha256')
      .update('blob ' + bytes.length + '\0')
      .update(bytes)
      .digest('hex') === id;
  if (!matches(data) && !(process.platform === 'win32' && matches(Buffer.from(data.toString().replace(/\r\n/g, '\n')))))
    throw stale();
  return data;
}

async function inspect(project: string, source: string, head: string, signal: AbortSignal) {
  signal.throwIfAborted();
  if (
    !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(head) ||
    (await fs.realpath(project)) !== project ||
    (await fs.realpath(source)) !== source
  )
    throw stale();
  const originalKey = projectKey(project),
    candidateKey = projectKey(source);
  if ((await git(source, ['rev-parse', '--verify', 'HEAD'], signal)).trim() !== head) throw stale();
  const { blobs } = await trackedTree(source, head, signal);
  const next = parseManifest(await committed(source, blobs, 'package.json', 524288));
  const [candidate] = await electronProvider.inspect(source);
  if (!candidate || candidate.entry === 'package.json' || candidate.entry.startsWith('.vite/'))
    unsupported('候选版本缺少可直接启动的 Electron 入口。请检查 package.json 的 main 与构建结果。');
  const entry = candidate.entry;
  if (!(await committed(source, blobs, entry, 16 * 1024 * 1024)).length)
    unsupported('Electron 入口为空，请先检查构建结果。');
  const [installed] = source === project ? [candidate] : await electronProvider.inspect(project);
  if (!installed || installed.unavailable)
    unsupported('无法核对原项目的标准本机 Electron 安装与入口。请检查依赖、平台和目录链接后重试。');
  const original = source === project ? next : parseManifest((await physical(join(project, 'package.json'))).data);
  const meta = parseManifest((await physical(join(project, 'node_modules/electron/package.json'))).data);
  if (declaration(original) !== declaration(next))
    unsupported('候选的 Electron 依赖声明已变化，不能直接沿用原项目的安装。');
  const version = meta.version;
  if (typeof version !== 'string' || version.length > 128) unsupported('本机 Electron 版本无效，请检查安装。');
  let dependencies: Awaited<ReturnType<typeof inspectDependencies>> | undefined;
  if (needsLock(next)) {
    if (declaration(next) !== undefined) checkVersion(version, declaration(next), 'electron');
    const lock = await committed(source, blobs, 'package-lock.json', 8 * 1024 * 1024);
    dependencies = await inspectDependencies(project, next, lock, version, signal);
  }
  signal.throwIfAborted();
  assertProject(project, originalKey);
  assertProject(source, candidateKey);
  const fingerprint = createHash('sha256')
    .update(
      JSON.stringify([
        head,
        originalKey,
        candidateKey,
        installed.fingerprint,
        candidate.fingerprint,
        dependencies?.fingerprint,
      ]),
    )
    .digest('hex');
  return { project, source, entry, version, dependencies, fingerprint };
}

async function checked(project: string, source: string, head: string, signal: AbortSignal) {
  try {
    return await inspect(project, source, head, signal);
  } catch (e) {
    signal.throwIfAborted();
    if (e instanceof ReplayFailure) throw e;
    unsupported('无法读取项目入口、依赖或锁文件，请检查本机安装、文件权限和链接。');
  }
}

export async function inspectReplayEnvironment(
  project: string,
  source: string,
  head: string,
  signal: AbortSignal = new AbortController().signal,
): Promise<{ preflight: RepairPreflight; fingerprint: string }> {
  try {
    const { entry, version, dependencies, fingerprint } = await checked(project, source, head, signal);
    const count = dependencies?.count ?? 0;
    return {
      fingerprint,
      preflight: {
        mode: 'automatic',
        entry: redact(entry),
        electronVersion: version,
        dependencyCount: count,
        message:
          '已核对本机 Electron ' +
          version +
          ' 和 ' +
          count +
          ' 个运行依赖。复验前会单独确认，程序仍可访问本机文件和网络。',
      },
    };
  } catch (e) {
    signal.throwIfAborted();
    if (!(e instanceof ReplayFailure)) throw e;
    const message = redact(e.message);
    return {
      fingerprint: createHash('sha256')
        .update(JSON.stringify([head, e.code, message]))
        .digest('hex'),
      preflight: { mode: e.code === 'stale' ? 'stale' : 'manual', message, issues: [message.slice(0, 240)] },
    };
  }
}

export interface Distribution {
  project: string;
  source: string;
  entry: string;
  version: string;
  dependencies?: Awaited<ReturnType<typeof inspectDependencies>>;
  validate(): Promise<void>;
}

export async function distribution(
  project: string,
  source: string,
  head: string,
  signal: AbortSignal,
): Promise<Distribution> {
  if (project === source) throw stale();
  const first = await checked(project, source, head, signal);
  return {
    ...first,
    async validate() {
      try {
        const now = await checked(project, source, head, signal);
        if (now.fingerprint !== first.fingerprint) throw stale();
      } catch {
        signal.throwIfAborted();
        throw stale();
      }
    },
  };
}

export async function trackedPaths(root: string, head: string, signal: AbortSignal) {
  return (await trackedTree(root, head, signal)).paths;
}
async function trackedTree(root: string, head: string, signal: AbortSignal) {
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(head)) throw stale();
  const stdout = await git(root, ['ls-tree', '-r', '-z', head], signal);
  const paths = new Set<string>(),
    blobs = new Map<string, string>();
  for (const row of stdout.split('\0')) {
    if (!row) continue;
    const [meta, name] = row.split('\t');
    if (!name || row.indexOf('\t') !== row.lastIndexOf('\t')) unsupported('候选包含不支持的文件名。');
    if (/^100(?:644|755) blob /.test(meta)) blobs.set(name, meta.split(' ')[2]);
    const parts = name.split('/');
    if (
      invalidWindowsName(name) ||
      parts.some((p) => !p || p === '..' || p === '.') ||
      parts.length > 40 ||
      parts.some((p) => p.toLowerCase() === 'node_modules')
    )
      unsupported('候选包含不支持的依赖目录或文件路径。');
    let prefix = '';
    for (const part of parts) {
      prefix = prefix ? prefix + '/' + part : part;
      paths.add(prefix);
    }
    if (paths.size > 60000) unsupported('候选文件过多，无法创建临时复验副本。');
  }
  return { paths, blobs };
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
