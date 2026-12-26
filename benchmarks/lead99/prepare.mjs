// Recreate the synthetic stockroom baseline. Do not run any project code here.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { devNull } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const commit = '7fef91084a084e574b4330ee597a3d3720799ea2'
const files = ['README.md', 'cli.mjs', 'package.json', 'stock.mjs', 'test/legacy.test.mjs']
const checks = {
  'judge.mjs': 'db76be7d2226cffe92dd3332348b150acc4d6058afb5c97bcd1ab0f9dd0297fa',
  'extra.mjs': '4b51e906f58436cbfb5fc5511aa0001e5593e1cbbeb945ee6e25b1ba72194892',
}

function load(path) {
  const file = join(here, path)
  if (!lstatSync(file).isFile() || realpathSync(file) !== file) throw Error('文件路径异常 ' + path)
  return readFileSync(file)
}

function verifyChecks() {
  for (const [file, hash] of Object.entries(checks)) {
    if (createHash('sha256').update(load('checks/' + file)).digest('hex') !== hash) {
      throw Error('验收脚本已变动 ' + file)
    }
  }
}

// Ignore an enclosing Git worktree, global signing/settings, hooks and author identity.
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^git_/i.test(k)))
Object.assign(env, {
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: devNull,
  GIT_ATTR_NOSYSTEM: '1',
  GIT_AUTHOR_DATE: '1798259296 +0800',
  GIT_COMMITTER_DATE: '1798259296 +0800',
})

function createProject(dir, seed) {
  mkdirSync(dir)
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', env }).trim()
  git('init', '--quiet', '--initial-branch=main', '--template=', '--object-format=sha1')
  git('config', 'user.name', 'Agent Hub Fixture')
  git('config', 'user.email', 'fixture@example.invalid')
  git('config', 'core.autocrlf', 'false')
  mkdirSync(join(dir, 'test'))
  for (const [file, data] of seed) writeFileSync(join(dir, file), data, { flag: 'wx' })
  git('add', '--', ...files)
  git('commit', '--quiet', '-m', 'Baseline stock lookup and approved requirements for replay')
  if (git('rev-parse', 'HEAD') !== commit || git('status', '--porcelain') || git('remote')) {
    throw Error('基线不一致，请勿使用本批次。检查 seed 文件和 Git 版本。')
  }
}

function prepare([root, ...projects]) {
  if (!root || root.startsWith('-')) {
    throw Error('用法 node prepare.mjs <全新目录> [项目名 ...]')
  }
  if (!projects.length) projects.push('Stockroom-Direct', 'Stockroom-Flow')
  const reserved = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i
  if (projects.some(p => !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(p) || reserved.test(p))
    || new Set(projects.map(p => p.toLowerCase())).size !== projects.length) {
    throw Error('请使用不重复的项目名，仅限 1–64 位英文字母、数字、短横线、下划线，首位为字母或数字。')
  }
  const parent = realpathSync(dirname(resolve(root)))
  const diff = relative(here, parent)
  if (!isAbsolute(diff) && diff.split(sep)[0] !== '..') throw Error('请在基准资料目录之外准备项目。')

  verifyChecks()
  const seed = files.map(name => [name, load('seed/' + name)])
  const output = join(parent, basename(resolve(root)))
  // A fresh directory is mandatory. Never reset, reuse or remove an existing project.
  mkdirSync(output)
  for (const project of projects) createProject(join(output, project), seed)
  console.log(JSON.stringify({ projects, commit, checks }, null, 2))
}

try {
  prepare(process.argv.slice(2))
} catch (error) {
  console.error(error.code === 'EEXIST' ? '目录已存在，请另选一个全新目录。' : error.message)
  process.exitCode = 1
}
