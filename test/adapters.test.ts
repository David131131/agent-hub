import { describe, expect, it } from 'vitest';
import { ClaudeAdapter, CodexAdapter, ConfigSchema, GeminiAdapter } from '../src/core/index.js';
import { fakeBin, tempDir } from './helpers.js';

const bins = tempDir('agent-hub-bins-');
const config = ConfigSchema.parse({});

const claudeBin = fakeBin(
  bins,
  'claude',
  `
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('9.9.9 (Claude Code)'); process.exit(0); }
if (args[0] === 'auth' && args[1] === 'status') {
  console.log(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'pro' }));
  process.exit(0);
}
const get = (f) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : undefined; };
const prompt = get('-p') === '--output-format' ? require('node:fs').readFileSync(0, 'utf8') : get('-p');
if (prompt === 'FAIL') { console.log(JSON.stringify({ type: 'result', is_error: true, result: 'Not logged in' })); process.exit(1); }
const out = { type: 'result', subtype: 'success', is_error: false, result: 'echo:' + prompt,
  session_id: get('--resume') || 'sess-1', total_cost_usd: 0.01, args };
if (get('--json-schema')) out.structured_output = { reply: 'hi', plan: null };
console.log(JSON.stringify(out));
`,
);

const codexBin = fakeBin(
  bins,
  'codex',
  `
const fs = require('fs');
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('codex-cli 1.0.0'); process.exit(0); }
if (args[0] === 'login' && args[1] === 'status') { console.log('Logged in using ChatGPT'); process.exit(0); }
const o = args[args.indexOf('-o') + 1];
const prompt = args.at(-1) === '-' ? fs.readFileSync(0, 'utf8') : args.at(-1);
process.stderr.write('thinking...\\n');
fs.writeFileSync(o, 'codex-done:' + prompt + '|sandbox=' + args[args.indexOf('--sandbox') + 1]);
console.log('codex-done');
`,
);

const agyBin = fakeBin(
  bins,
  'agy',
  `
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('agy 1.1.9'); process.exit(0); }
if (args[0] === 'usage') {
  console.log(JSON.stringify({ status: 'SUCCESS', command: { name: 'usage', data: { groups: [] } } }));
  process.exit(0);
}
const prompt = args[args.indexOf('-p') + 1];
const ok = prompt !== 'FAIL';
console.log(JSON.stringify({ response: ok ? 'agy:' + prompt : '', conversation_id: 'conv-1',
  status: ok ? 'SUCCESS' : 'ERROR', error: ok ? undefined : 'quota', skip: args.includes('--dangerously-skip-permissions') }));
`,
);

describe('ClaudeAdapter', () => {
  const claude = new ClaudeAdapter({ ...config.agents.claude, bin: claudeBin });

  it('builds worker and readonly args', () => {
    expect(claude.buildArgs('x', { cwd: '.', mode: 'worker' })).toEqual(
      expect.arrayContaining(['-p', 'x', '--output-format', 'json', '--permission-mode', 'acceptEdits']),
    );
    const ro = claude.buildArgs('x', { cwd: '.', mode: 'readonly', resumeId: 's9', schema: { type: 'object' } });
    expect(ro).toEqual(expect.arrayContaining(['--permission-mode', 'dontAsk', '--resume', 's9', '--json-schema']));
    const tuned = new ClaudeAdapter({ ...config.agents.claude, bin: claudeBin, model: 'opus', effort: 'high' });
    expect(tuned.buildArgs('x', { cwd: '.', mode: 'readonly' })).toEqual(
      expect.arrayContaining(['--model', 'opus', '--effort', 'high']),
    );
  });

  it('parses results, sessions and structured output', async () => {
    const r = await claude.run('hello', { cwd: bins, mode: 'readonly', schema: { type: 'object' } });
    expect(r.ok).toBe(true);
    expect(r.text).toBe('echo:hello');
    expect(r.sessionId).toBe('sess-1');
    expect(r.structured).toEqual({ reply: 'hi', plan: null });
  });

  it('reports failures', async () => {
    const r = await claude.run('FAIL', { cwd: bins, mode: 'worker' });
    expect(r.ok).toBe(false);
    expect(r.error).toBe('Not logged in');
  });

  it('detects installation and login status', async () => {
    const s = await claude.detect();
    expect(s).toMatchObject({
      installed: true,
      version: '9.9.9 (Claude Code)',
      auth: 'ok',
      detail: '已登录（claude.ai · pro）',
    });
    expect((await claude.detect({ ping: true })).auth).toBe('ok');
  });

  it('reports logged out status and falls back to unknown on older CLIs', async () => {
    const loggedOutBin = fakeBin(
      bins,
      'claude-logged-out',
      `
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('9.9.9'); process.exit(0); }
if (args[0] === 'auth' && args[1] === 'status') { console.log(JSON.stringify({ loggedIn: false })); process.exit(1); }
`,
    );
    const oldBin = fakeBin(
      bins,
      'claude-old',
      `
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('1.0.0'); process.exit(0); }
process.exit(1);
`,
    );
    expect(await new ClaudeAdapter({ ...config.agents.claude, bin: loggedOutBin }).detect()).toMatchObject({
      installed: true,
      auth: 'missing',
    });
    expect(await new ClaudeAdapter({ ...config.agents.claude, bin: oldBin }).detect()).toMatchObject({
      installed: true,
      auth: 'unknown',
    });
    expect(claude.loginCommand().args).toEqual(['auth', 'login']);
  });
});

describe('CodexAdapter', () => {
  const codex = new CodexAdapter({ ...config.agents.codex, bin: codexBin });

  it('reads the final message file and uses the right sandbox', async () => {
    const w = await codex.run('build api', { cwd: bins, mode: 'worker' });
    expect(w).toMatchObject({ ok: true, text: 'codex-done:build api|sandbox=workspace-write' });
    const ro = codex.buildArgs('look', { cwd: bins, mode: 'readonly' }, { lastMessage: '/tmp/o' });
    expect(ro).toEqual(expect.arrayContaining(['--sandbox', 'read-only']));
    expect(codex.buildArgs('--help', { cwd: bins, mode: 'readonly' }, { lastMessage: '/tmp/o' }).slice(-2)).toEqual([
      '--',
      '--help',
    ]);
    const tuned = new CodexAdapter({ ...config.agents.codex, bin: codexBin, model: 'gpt-6.3-astra', effort: 'xhigh' });
    expect(tuned.buildArgs('look', { cwd: bins, mode: 'readonly' }, { lastMessage: '/tmp/o' })).toEqual(
      expect.arrayContaining(['--model', 'gpt-6.3-astra', '-c', 'model_reasoning_effort="xhigh"']),
    );
  });

  it('checks login status', async () => {
    expect((await codex.detect()).auth).toBe('ok');
  });
});

describe('GeminiAdapter', () => {
  const gemini = new GeminiAdapter({ ...config.agents.gemini, bin: agyBin });

  it('enforces sandboxed planning in every readonly Gemini call without worker overrides', () => {
    const adapter = new GeminiAdapter({
      ...config.agents.gemini,
      workerArgs: ['--mode', 'auto'],
      extraArgs: ['--dangerously-skip-permissions'],
      model: 'gemini-helium-medium',
      effort: 'max',
    });
    for (const isolatedMedia of [true, false]) {
      const args = adapter.buildArgs('review', { cwd: bins, mode: 'readonly', isolatedMedia });
      expect(args).toEqual(
        expect.arrayContaining(['--sandbox', '--disable-slash-commands', '--mode', 'plan', 'gemini-helium-max']),
      );
      expect(args).not.toContain('--dangerously-skip-permissions');
      expect(args).not.toContain('auto');
    }
  });
  it('parses agy json output', async () => {
    const r = await gemini.run('write', { cwd: bins, mode: 'worker' });
    expect(r).toMatchObject({ ok: true, text: 'agy:write', sessionId: 'conv-1' });
    expect(JSON.parse(r.stdout).skip).toBe(true);
  });

  it('reports agy errors', async () => {
    const r = await gemini.run('FAIL', { cwd: bins, mode: 'worker' });
    expect(r).toMatchObject({ ok: false, error: 'quota' });
  });

  it('checks login status via agy usage --json and handles model effort', async () => {
    expect(await gemini.detect()).toMatchObject({ installed: true, auth: 'ok' });
    const tuned = new GeminiAdapter({
      ...config.agents.gemini,
      bin: agyBin,
      model: 'gemini-helium-medium',
      effort: 'xhigh',
    });
    expect(tuned.buildArgs('hi', { cwd: bins, mode: 'readonly' })).toEqual(
      expect.arrayContaining(['--model', 'gemini-helium-xhigh']),
    );
    const base = new GeminiAdapter({ ...config.agents.gemini, bin: agyBin, effort: 'high' });
    expect(base.buildArgs('hi', { cwd: bins, mode: 'readonly' })).toEqual(expect.arrayContaining(['--effort', 'high']));
  });
});

describe('missing binaries', () => {
  it('shows not installed', async () => {
    const s = await new ClaudeAdapter({ ...config.agents.claude, bin: '/nonexistent/claude' }).detect();
    expect(s.installed).toBe(false);
  });
});
