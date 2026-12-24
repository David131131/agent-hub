import { createHash } from 'node:crypto';
import { isUtf8 } from 'node:buffer';
import { dirname, join } from 'node:path';
// @ts-expect-error semver 6 in the desktop lockfile has no bundled types.
import semver from 'semver';
import { invalidWindowsName } from '../../../src/core/windowsPaths.js';
import { fs, physical, object, parseManifest, unsupported, stale, type Manifest } from './replayFiles.js';

const MiB = 1024 * 1024;
const fileLimit = 8 * MiB;
const packageName = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const nativeFile =
  /^(?:binding\.gyp|prebuilds?|node-gyp)$|\.(?:node|gypi?|exe|dll|dylib|so(?:\.\d+)*|a|lib|o|obj|wasm|asar|sh|bat|ps1|cmd|com)$/i;
const privateFile =
  /^(?:\.|id_(?:rsa|dsa|ed25519|ecdsa))|(?:^|[._-])(?:env|credentials?|passwords?|passwd|tokens?|secrets?|private[-_]?key|api[-_]?keys?|service[-_]?account|cookies?|kubeconfig|dotenv|auth)(?:[._-]|$)|\.(?:log|pfx|key|pem|p12|kdbx|keystore|p8|der|crt|ovpn|mobileprovision|(?:sqlite3?|db)(?:-(?:wal|shm|journal))?)$/i;

function fields(pkg: Manifest, key: string) {
  return pkg[key] === undefined ? {} : object(pkg[key]);
}
function declarations(pkg: Manifest) {
  for (const key of ['optionalDependencies', 'peerDependencies', 'peerDependenciesMeta']) {
    if (Object.keys(fields(pkg, key)).length) unsupported('存在可选或同伴依赖，无法确定完整安装位置。请手动试运行。');
  }
  if (pkg.workspaces || pkg.link || pkg.inBundle || pkg.bundledDependencies || pkg.bundleDependencies)
    unsupported('暂不支持工作区、链接或内嵌依赖，请使用独立 npm 项目。');
  if (
    pkg.gypfile ||
    pkg.hasInstallScript ||
    ['preinstall', 'install', 'postinstall', 'prepare'].some((key) => Object.hasOwn(fields(pkg, 'scripts'), key))
  )
    unsupported('项目或依赖含安装脚本或原生编译步骤，复验不会执行这些脚本。请手动试运行。');
  const deps = fields(pkg, 'dependencies');
  for (const [name, range] of Object.entries(deps)) {
    if (
      name.length > 214 ||
      invalidWindowsName(name) ||
      !packageName.test(name) ||
      name === 'node_modules' ||
      typeof range !== 'string'
    )
      unsupported('依赖名称或版本声明不符合普通 npm 项目格式。');
  }
  return deps;
}
function compareDeclarations(pkg: Manifest, locked: Manifest) {
  const a = declarations(pkg),
    b = declarations(locked);
  if (Object.keys(a).length !== Object.keys(b).length || Object.entries(a).some(([name, range]) => b[name] !== range))
    unsupported('生产依赖声明与锁文件不一致，请核对 package.json 和 package-lock.json。');
  return a;
}
export function checkVersion(version: unknown, range: unknown, name: string) {
  if (
    typeof version !== 'string' ||
    version.length > 128 ||
    !semver.valid(version) ||
    typeof range !== 'string' ||
    range.length > 128 ||
    !range.trim() ||
    !/^[\da-zA-Z*+<>=~^.| \-]+$/.test(range) ||
    !semver.satisfies(version, range)
  )
    unsupported('依赖 ' + name + ' 版本不匹配或不是受支持的 npm 版本范围，请核对本机安装与锁文件。');
}
function checkResolution(row: Manifest, name: string) {
  if (
    (row.name !== undefined && row.name !== name) ||
    row.dev ||
    row.optional ||
    row.devOptional ||
    row.peer ||
    row.link ||
    row.inBundle
  )
    unsupported('锁文件中的 ' + name + ' 不是可核验的普通生产依赖，请检查包名、链接和安装方式。');
  if (
    row.resolved !== undefined &&
    (typeof row.resolved !== 'string' ||
      row.resolved.length > 2048 ||
      !/^https:\/\/[^/@\s]+\/[^?#\s]+\.tgz$/.test(row.resolved))
  )
    unsupported('仅支持普通 npm 注册表依赖，不支持本地链接、仓库或自定义安装来源。');
}

const hash = (data: Buffer) => createHash('sha256').update(data).digest('hex');
type ApprovedFile = { digest: string; stamp: string };
function verifyFile(approved: ApprovedFile, actual: Awaited<ReturnType<typeof physical>>, original: boolean) {
  if ((original && actual.stamp !== approved.stamp) || hash(actual.data) !== approved.digest) throw stale();
}

async function existing(path: string) {
  try {
    return await fs.lstat(path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
}

// Check every candidate, including missing nearer paths. A local unlisted
// nested dependency must not shadow the hoisted version selected by npm.
async function locate(project: string, parents: string[], name: string, packages: Manifest) {
  for (let index = parents.length; index >= 0; index--) {
    const base = index ? parents[index - 1] + '/' : '';
    const path = base + 'node_modules/' + name;
    for (const piece of [
      base + 'node_modules',
      ...(name.includes('/') ? [path.split('/').slice(0, -1).join('/')] : []),
      path,
    ]) {
      const location = join(project, piece);
      const info = await existing(location);
      if (info && (!info.isDirectory() || (await fs.realpath(location)) !== location))
        unsupported('依赖 ' + name + ' 的安装目录含链接或非标准路径，请改为手动试运行。');
    }
    for (const ext of ['.js', '.json', '.node'])
      if (await existing(join(project, path + ext))) unsupported('依赖 ' + name + ' 存在同名文件，无法确定加载位置。');
    const exists = await existing(join(project, path));
    if (Object.hasOwn(packages, path)) {
      if (!exists) unsupported('本机缺少依赖 ' + name + '，请检查已安装版本和目录。复验不会自动安装。');
      return { path, parents: [...parents.slice(0, index), path], row: object(packages[path]) };
    }
    if (exists) unsupported('依赖 ' + name + ' 的实际安装位置与锁文件不一致。');
  }
  unsupported('锁文件缺少 ' + name + ' 的安装记录，请核对生产依赖。');
}

function safeEntry(entry: unknown) {
  if (
    typeof entry !== 'string' ||
    entry.length > 512 ||
    invalidWindowsName(entry.replace(/^\.\//, '')) ||
    entry
      .replace(/^\.\//, '')
      .split('/')
      .some((p) => !p || p === '.' || p === '..' || p.toLowerCase() === 'node_modules')
  )
    unsupported('依赖入口指向包外或包含不支持的路径，请手动试运行。');
  return entry.replace(/^\.\//, '');
}

// Validate local package export targets without loading the package or
// evaluating conditional exports. Ignore type-only conditions for existence.
function checkExports(value: unknown, path: string, files: Map<string, ApprovedFile>, depth = 0, active = true) {
  if (depth > 16) unsupported('依赖导出条件嵌套太深，请手动试运行。');
  if (value === null) return;
  if (typeof value === 'string') {
    if (value.length > 512 || !value.startsWith('./') || value.includes('%')) unsupported('依赖导出路径必须位于包内。');
    safeEntry(value.replaceAll('*', 'x'));
    if (active && !value.includes('*') && !files.has(path + '/' + value.slice(2)))
      unsupported('依赖导出文件缺失或未构建，请检查本机安装。');
    return;
  }
  if (Array.isArray(value)) {
    for (const target of value) checkExports(target, path, files, depth + 1, active);
    return;
  }
  for (const [condition, target] of Object.entries(object(value))) {
    const runtime =
      condition.startsWith('.') ||
      ['node', 'node-addons', 'module-sync', 'require', 'import', 'default'].includes(condition);
    checkExports(target, path, files, depth + 1, active && runtime);
  }
}

export function needsLock(pkg: Manifest) {
  return Object.keys(declarations(pkg)).some((name) => name !== 'electron');
}

export async function inspectDependencies(
  project: string,
  pkg: Manifest,
  lock: Buffer,
  electronVersion: string,
  signal: AbortSignal,
) {
  const deadline = performance.now() + 15000;
  let entries = 0,
    bytes = 0,
    edges = 0;
  const check = () => {
    signal.throwIfAborted();
    if (performance.now() > deadline) unsupported('核对本机依赖超过 15 秒，请精简依赖或手动试运行。');
  };
  check();
  const tree = parseManifest(lock);
  if (tree.lockfileVersion !== 3 || !tree.packages)
    unsupported('自动复验需要普通 npm 的 package-lock.json v3，请手动试运行。');
  const packages = object(tree.packages);
  const root = object(packages['']);
  const deps = compareDeclarations(pkg, root);
  const lockedElectron = fields(root, 'devDependencies').electron;
  if (lockedElectron !== undefined && lockedElectron !== fields(pkg, 'devDependencies').electron)
    unsupported('Electron 声明与锁文件不一致，请核对开发依赖。');
  const electron = packages['node_modules/electron'];
  if (electron !== undefined) {
    const row = object(electron);
    if (row.version !== electronVersion || row.link || (row.name !== undefined && row.name !== 'electron'))
      unsupported('本机 Electron 版本与锁文件不一致，请核对原项目安装。');
  }
  const files = new Map<string, ApprovedFile>(),
    seen = new Set<string>();
  // Only approved runtime text is copied. Never walk a nested node_modules
  // here: it needs a separate reachable edge and an exact lockfile location.
  async function walk(path: string, depth: number, owner: string) {
    check();
    const dir = join(project, path);
    if (depth > 32 || (await fs.realpath(dir)) !== dir) unsupported('依赖目录含链接或超过 32 层，请精简依赖。');
    for await (const item of await fs.opendir(dir)) {
      check();
      if (++entries > 12000) unsupported('依赖目录超过 12000 项，请精简依赖。');
      const name = item.name,
        relative = path + '/' + name;
      if (invalidWindowsName(name) || name.includes('/') || item.isSymbolicLink() || relative.length > 1024)
        unsupported('依赖 ' + owner + ' 含链接或不支持的文件路径。');
      if (name === 'node_modules' && item.isDirectory()) continue;
      if (nativeFile.test(name)) unsupported('依赖 ' + owner + ' 含原生扩展、二进制文件或系统脚本，请手动试运行。');
      if (item.isFile() && !name.startsWith('.') && /\.[cm]?tsx?$/i.test(name)) continue;
      if (privateFile.test(name)) unsupported('依赖 ' + owner + ' 含隐藏文件、凭据、数据库或日志，已停止复制。');
      if (item.isDirectory()) {
        await walk(relative, depth + 1, owner);
        continue;
      }
      if (!item.isFile()) unsupported('依赖 ' + owner + ' 包含特殊文件，无法安全复制。');
      if (/\.(?:md|map)$|^(?:licen[cs]e|readme|changelog|notice|authors|history|copying)(?:\..*)?$/i.test(name))
        continue;
      if (!/\.(?:[cm]?js|json|css|html?|txt)$/i.test(name))
        unsupported('依赖 ' + owner + ' 含不支持的文件类型，仅支持纯 JavaScript 运行依赖。');
      const { data, stamp } = await physical(join(project, relative), name === 'package.json' ? 512 * 1024 : fileLimit);
      bytes += data.length;
      if (bytes > 64 * MiB) unsupported('运行依赖超过 64 MiB，请精简依赖。');
      if (
        !isUtf8(data) ||
        data.includes(0) ||
        /-----BEGIN [\w ]{0,48}PRIVATE KEY-----|:_authToken\s*=/i.test(data.toString('utf8'))
      )
        unsupported('依赖 ' + owner + ' 含二进制或敏感内容，无法自动复验。');
      files.set(relative, { digest: hash(data), stamp });
    }
  }
  async function visit(deps: Manifest, parents: string[]) {
    for (const [name, range] of Object.entries(deps)) {
      check();
      if (name === 'electron') {
        if (parents.length) unsupported('生产依赖再次引用 Electron，无法确定运行版本。');
        continue;
      }
      if (++edges > 1500 || parents.length > 12) unsupported('依赖关系超过 1500 条或 12 层嵌套，请精简依赖。');
      const { path, parents: next, row } = await locate(project, parents, name, packages);
      checkResolution(row, name);
      checkVersion(row.version, range, name);
      if (seen.has(path)) continue;
      if (seen.size >= 256) unsupported('运行依赖超过 256 个安装位置，请精简依赖。');
      seen.add(path);
      const file = path + '/package.json';
      if (!(await existing(join(project, file))))
        unsupported('本机依赖 ' + name + ' 的 package.json 缺失，请检查原项目安装。');
      const meta = await physical(join(project, file));
      const actual = parseManifest(meta.data);
      if (actual.name !== name || actual.version !== row.version)
        unsupported('本机依赖 ' + name + ' 的包名或版本与锁文件不一致。');
      const children = compareDeclarations(actual, row);
      await walk(path, path.split('/').length, name);
      const recorded = files.get(file);
      if (!recorded) throw stale();
      verifyFile(recorded, meta, true);
      if (actual.exports !== undefined) checkExports(actual.exports, path, files);
      if (actual.main !== undefined || !actual.exports) {
        const main = path + '/' + safeEntry(actual.main ?? 'index.js');
        if (!['', '.js', '.json', '/index.js', '/index.json'].some((ext) => files.has(main + ext)))
          unsupported('依赖 ' + name + ' 的入口缺失或尚未构建，请检查本机安装。');
      }
      await visit(children, next);
    }
  }
  await visit(deps, []);
  check();
  const fingerprint = hash(Buffer.from(JSON.stringify([...files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))));
  return {
    count: seen.size,
    bytes,
    entries: files.size,
    fingerprint,
    async copy(target: string) {
      for (const [path, file] of files) {
        signal.throwIfAborted();
        const source = await physical(join(project, path), fileLimit);
        verifyFile(file, source, true);
        const to = join(target, path);
        await fs.mkdir(dirname(to), { recursive: true, mode: 0o700 });
        if ((await fs.realpath(dirname(to))) !== dirname(to)) throw stale();
        await fs.writeFile(to, source.data, { mode: 0o600, flag: 'wx', signal });
      }
    },
    async verifyCopy(target: string) {
      for (const [path, file] of files) {
        signal.throwIfAborted();
        verifyFile(file, await physical(join(target, path), fileLimit), false);
      }
    },
  };
}
