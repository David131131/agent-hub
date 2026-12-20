import { expect, it } from 'vitest';
import { ConfigSchema } from '../src/core/config.js';
import type { AgentId, AgentSnapshot } from '../desktop/src/shared/types.js';
import { teamHealth } from '../desktop/src/components/teamHealth.js';

const status = (id: AgentId, values: Partial<AgentSnapshot> = {}): AgentSnapshot => ({
  strengths: '', loginCommandText: 'private command', installCommand: '', loginHint: '',
  id, name: 'private account', installed: true, auth: 'ok', detail: 'private diagnostics', ...values,
});
const ping = (id: AgentId) => status(id, { pingTarget: id, pingPassed: true });
const config = ConfigSchema.parse({
  enabledAgents: ['claude', 'codex', 'qwen', 'ollama', 'codex@editor'],
  agents: { qwen: { model: 'team-model' } },
});

it('counts only explicitly tested team members while keeping login, configuration and local readiness distinct', () => {
  const result = teamHealth(config, [
    status('claude'), ping('codex'), status('qwen', { auth: 'unknown' }), status('ollama'),
    status('codex@editor', { pingTarget: 'codex', pingPassed: true }), ping('gemini'),
  ]);
  expect(result).toMatchObject({ passed: 1, issues: 0, paused: 0 });
  expect(result.members.map((member) => member.label)).toEqual([
    '已登录', '测试通过', '已配置', '本地就绪', '成员待测',
  ]);
  expect(JSON.stringify(result)).not.toMatch(/private|team-model|gemini/);
});

it('rejects stale model evidence, missing auth and failed tests even when a target id exists', () => {
  const wrong = status('qwen', { pingPassed: true, pingTarget: 'qwen', pingModel: 'old-model' });
  const result = teamHealth(config, [
    status('claude', { ...ping('claude'), auth: 'missing' }),
    status('codex', { pingTarget: 'codex', pingPassed: false }), wrong,
    status('ollama', { installed: false }), status('codex@editor', { installed: false }),
  ]);
  expect(result).toMatchObject({ passed: 0, issues: 4 });
  expect(result.members[1].label).toBe('测试失败');
  expect(result.members[2]).toMatchObject({ label: '模型待测', tab: 'cloud' });
  expect(teamHealth(config, [{ ...wrong, pingModel: 'team-model' }]).passed).toBe(1);
});

it('does not credit an account test to a named member or a project model override', () => {
  const cfg = ConfigSchema.parse({
    enabledAgents: ['compatible', 'qwen', 'qwen@editor', 'ollama'],
    agents: { qwen: { model: 'override' } },
  });
  const statuses = cfg.enabledAgents.map((id) => status(id, { auth: 'unknown' }));
  const result = teamHealth(cfg, statuses, false, { compatible: 'passed', qwen: 'passed', ollama: 'passed' });
  expect(result.passed).toBe(2);
  expect(result.members.map((member) => member.label)).toEqual([
    '测试通过', '模型待测', '成员待测', '测试通过',
  ]);
  expect(result.members.map((member) => member.tab)).toEqual(['api', 'cloud', 'cloud', 'local']);
  expect(teamHealth(cfg, [ping('compatible')], false, { compatible: 'changed' }).passed).toBe(0);
});

it('respects local-only mode and never infers a member model from another local model', () => {
  const cfg = ConfigSchema.parse({ enabledAgents: ['claude', 'ollama@writer', 'lmstudio'] });
  const result = teamHealth(cfg, [ping('claude'), ping('ollama'), ping('lmstudio')], true);
  expect(result).toMatchObject({ passed: 1, paused: 1, issues: 0 });
  expect(result.members[0].label).toBe('仅本地模式暂停');
  expect(result.members[1].label).toBe('待检测');
});

it('keeps individual local model failures visible after a successful service default test', () => {
  const cfg = ConfigSchema.parse({ enabledAgents: ['ollama', 'ollama@writer', 'kimi', 'dsh'] });
  const result = teamHealth(cfg, [
    status('ollama@writer', { auth: 'missing' }),
    status('kimi', { auth: 'unknown' }),
    status('dsh', { auth: 'unknown' }),
  ], false, { ollama: 'passed' });
  expect(result).toMatchObject({ passed: 1, issues: 1 });
  expect(result.members.map((m) => m.label)).toEqual(['测试通过', '检查本地服务', '已配置', '已配置']);
});

it('ignores a successful-looking detail or an unpaired ping flag', () => {
  const cfg = ConfigSchema.parse({ enabledAgents: ['codex', 'gemini', 'claude'] });
  const result = teamHealth(cfg, [
    status('codex', { pingPassed: true }),
    status('gemini', { pingTarget: 'gemini' }),
    status('claude', { detail: '测试调用成功' }),
  ]);
  expect(result.members.every((m) => m.label === '已登录')).toBe(true);
  expect(result.passed).toBe(0);
});
