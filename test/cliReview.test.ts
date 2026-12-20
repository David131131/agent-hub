import { spawnSync } from 'node:child_process';
import { readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { saveTeam, userConfigPath } from '../src/core/config.js';
import { usageReport } from '../src/core/usageStore.js';
import { fakeBin, makeRepo, tempDir } from './helpers.js';

let home: string;
beforeEach(() => {
  home = tempDir();
  vi.stubEnv('AGENT_HUB_HOME', home);
});
afterEach(() => vi.unstubAllEnvs());

function project(review: boolean, login = true) {
  const cwd = makeRepo();
  const bin = fakeBin(home, 'claude', `
    const args = process.argv.slice(2);
    const plan = {goal:'g', summary:'s', tasks:[{id:'t',title:'edit',instructions:'edit',type:'general',dependsOn:[]}]};
    const result = (data) => console.log(JSON.stringify(data));
    if (args.includes('--version')) console.log('fixture 1');
    else if (args[0] === 'auth') result({loggedIn:${login}});
    else if (args.includes('--json-schema')) result({structured_output:{reply:'planned',plan}});
    else if (args.includes('dontAsk')) result({result:'review'});
    else if (process.env.AGENT_HUB_TEST_FAIL) result({type:'result', result:'failed', is_error:true});
    else {
      require('node:fs').writeFileSync('changed.txt', 'hello');
      result({type:'result', result:'done'});
    }
  `);
  const disabled = { bin: join(home, 'missing') };
  writeFileSync(userConfigPath(), JSON.stringify({
    agents: { claude: { bin }, codex: disabled, gemini: disabled, dsh: disabled, kimi: disabled },
    verification: { enabled: false }, review: !review, maxTaskRetries: 0,
  }));
  saveTeam(cwd, { enabledAgents: ['claude'], lead: 'claude', reviewer: 'claude', review });
  return cwd;
}

function cli(cwd: string, args: string[], fail = false) {
  const env = { ...process.env, HOME: home, DSH_HOME: home, AGENT_HUB_TEST_FAIL: fail ? '1' : '' };
  const result = spawnSync(process.execPath, ['--import', 'tsx', 'src/cli/index.ts', ...args, '--dir', cwd], {
    input: '', encoding: 'utf8', env, timeout: 45000,
  });
  return { code: result.status, output: result.stdout + result.stderr + (result.error?.message ?? '') };
}

it.each([
  ['run', false, '', false],
  ['chat', false, '', false],
  ['run', true, '', true],
  ['chat', true, '--no-review', false],
  ['run', false, '--review', true],
] as const)('honors team review and explicit CLI overrides for %s %s %s', async (cmd, team, flag, review) => {
  const cwd = project(team);
  const r = cli(cwd, [cmd, 'edit', '--yes', ...(flag ? [flag] : [])]);
  expect(r.code, r.output).toBe(0);
  const kinds = (await usageReport(cwd, 'today')).records.map(r => r.kind).sort();
  expect(kinds).toEqual(review ? ['lead', 'review', 'task'] : ['lead', 'task']);
}, 60000);

it.each([
  [false, '', 0],
  [false, '--review', 1],
  [true, '--no-review', 0],
] as const)('applies the same review precedence on retry %s %s', async (team, flag, expected) => {
  const cwd = project(team);
  const first = cli(cwd, ['run', 'edit', '--yes', '--no-review'], true);
  expect(first.code, first.output).toBe(1);
  const [id] = readdirSync(join(home, 'runs'));
  const retry = cli(cwd, ['retry', id, '--yes', ...(flag ? [flag] : [])]);
  expect(retry.code, retry.output).toBe(0);
  expect((await usageReport(cwd, 'today')).records.filter(r => r.kind === 'review')).toHaveLength(expected);
}, 60000);

it('directs a terminal user to doctor and the relevant login or install command', () => {
  const cwd = project(false, false);
  const failed = cli(cwd, ['plan', 'test']);
  expect(failed.code).toBe(1);
  expect(failed.output).toContain('agent-hub doctor');
  expect(failed.output).toContain('agent-hub login claude');
  saveTeam(cwd, { enabledAgents: ['codex'], lead: 'codex', reviewer: 'codex', review: false });
  expect(cli(cwd, ['plan', 'test']).output).toContain('agent-hub install codex');
}, 60000);
