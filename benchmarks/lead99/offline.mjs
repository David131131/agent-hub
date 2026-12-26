// Run explicitly with node --test. This does not start Agent Hub or any model.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const here = fileURLToPath(new URL('.', import.meta.url))
const setup = join(here, 'prepare.mjs')
const baseline = '7fef91084a084e574b4330ee597a3d3720799ea2'
const env = Object.fromEntries(Object.entries(process.env)
  .filter(([key]) => !/^(git_|node_test_context)/i.test(key)))

function temporary(t) {
  const dir = mkdtempSync(join(tmpdir(), 'lead99-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return join(dir, '第 1 批')
}

function run(...args) {
  return JSON.parse(execFileSync(process.execPath, args, { env, encoding: 'utf8' }))
}

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim()
}

test('same synthetic commit, independent Git directories and no private checks in projects', t => {
  const root = temporary(t)
  const { projects, commit } = run(setup, root)
  assert.equal(commit, baseline)
  assert.deepEqual(projects, ['Stockroom-Direct', 'Stockroom-Flow'])
  const [a, b] = projects.map(name => join(root, name))
  for (const dir of [a, b]) {
    assert.equal(git(dir, 'branch', '--show-current'), 'main')
    assert.equal(git(dir, 'rev-parse', 'HEAD'), baseline)
    assert.equal(git(dir, 'status', '--porcelain'), '')
    assert.equal(git(dir, 'remote'), '')
    assert.deepEqual(readdirSync(dir).sort(), ['.git', 'README.md', 'cli.mjs', 'package.json', 'stock.mjs', 'test'])
    assert.deepEqual(readdirSync(join(dir, 'test')), ['legacy.test.mjs'])
  }
  appendFileSync(join(a, 'stock.mjs'), '\n')
  git(a, 'add', 'stock.mjs')
  assert.match(git(a, 'status', '--porcelain'), /stock\.mjs/)
  assert.equal(git(b, 'status', '--porcelain'), '')
  assert.equal(spawnSync(process.execPath, [setup, root], { env }).status, 1)
  assert.match(git(a, 'status', '--porcelain'), /stock\.mjs/)
})

test('custom groups do not inherit external Git paths, templates or author settings', t => {
  const root = temporary(t)
  const injected = join(root, '..', 'injected')
  const result = spawnSync(process.execPath, [setup, root, 'Group-1', 'Group-2', 'Group-3'], {
    env: { ...env, GIT_DIR: injected, GIT_INDEX_FILE: injected, GIT_TEMPLATE_DIR: here,
      GIT_AUTHOR_NAME: 'Other', GIT_COMMITTER_NAME: 'Other', GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'commit.gpgSign', GIT_CONFIG_VALUE_0: 'true' },
    encoding: 'utf8',
  })
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(readdirSync(root).sort(), ['Group-1', 'Group-2', 'Group-3'])
  assert.equal(git(join(root, 'Group-3'), 'rev-parse', 'HEAD'), baseline)
  assert.equal(existsSync(injected), false)
  assert.equal(existsSync(join(root, 'Group-1', '.git', 'checks')), false)
})

test('invalid or colliding group names never create a project', t => {
  const root = temporary(t)
  for (const names of [['..'], ['../escape'], ['a/b'], ['CON'], ['X', 'x'], ['']]) {
    assert.equal(spawnSync(process.execPath, [setup, root, ...names], { env }).status, 1)
    assert.equal(existsSync(root), false)
  }
  assert.equal(existsSync(join(root, '..', 'escape')), false)
})

test('judge and random probe are unchanged, with the original 3/30 and 0/500 baseline', t => {
  const root = temporary(t)
  const { checks } = run(setup, root, 'Base')
  const candidate = join(root, 'Base')
  for (const [name, digest] of Object.entries(checks)) {
    assert.equal(createHash('sha256').update(readFileSync(join(here, 'checks', name))).digest('hex'), digest)
  }
  const fixed = run(join(here, 'checks/judge.mjs'), candidate)
  assert.deepEqual([fixed.publicPassed, fixed.passed, fixed.tests.length], [3, 3, 30])
  const extra = run(join(here, 'checks/extra.mjs'), candidate)
  assert.deepEqual([extra.seed, extra.passed, extra.count], [20261226, 0, 500])
  assert.equal(git(candidate, 'status', '--porcelain'), '')
})

test('tampered check stops preparation before the first project is created', t => {
  const root = temporary(t)
  const copy = resolve(root, '..', 'fixture')
  cpSync(join(here, 'checks'), join(copy, 'checks'), { recursive: true })
  cpSync(setup, join(copy, 'prepare.mjs'))
  appendFileSync(join(copy, 'checks/judge.mjs'), '\n')
  const result = spawnSync(process.execPath, [join(copy, 'prepare.mjs'), root], { env, encoding: 'utf8' })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /judge\.mjs/)
  assert.equal(existsSync(root), false)
})

test('strategy fixtures use unique names, ordered dependencies, no assigned members and five outcome labels', () => {
  const cases = JSON.parse(readFileSync(join(here, 'cases.json'), 'utf8'))
  assert.equal(cases.length, 12)
  assert.equal(new Set(cases.map(c => c.name)).size, cases.length)
  assert.deepEqual([...new Set(cases.map(c => c.expected))].sort(), ['continue', 'manual', 'parallel', 'review', 'solo'])
  for (const { name, goal, tasks } of cases) {
    assert.ok(name && goal && tasks.length)
    const ids = new Set()
    for (const t of tasks) {
      assert.ok(t.id && t.title && t.instructions && !ids.has(t.id), name)
      assert.ok(t.dependsOn.every(id => ids.has(id)), name)
      assert.ok(Object.keys(t).every(k => ['id', 'title', 'instructions', 'dependsOn', 'acceptance'].includes(k)), name)
      ids.add(t.id)
    }
  }
})
