import { expect, it } from 'vitest';
import { ConfigSchema } from '../src/core/config.js';
import type { AgentId, AgentSnapshot } from '../desktop/src/shared/types.js';
import { teamHealth } from '../desktop/src/components/teamHealth.js';
import {
  activation, connectionState, nativeIds, passed, roles, safeMessage,
} from '../desktop/src/components/accountControls/model.js';

const config = ConfigSchema.parse({
  enabledAgents: ['claude', 'codex', 'codex@editor', 'ollama'],
  lead: 'codex', reviewer: 'claude', agents: { codex: { model: 'expected' } },
});
const snapshot = (id: AgentId, fields: Partial<AgentSnapshot> = {}): AgentSnapshot => ({
  id, installed: true, auth: 'ok', name: '', strengths: '', installCommand: '', loginHint: '', loginCommandText: '', ...fields,
});

it('keeps all five official integrations and existing logins without implicitly testing', () => {
  expect([...nativeIds].sort()).toEqual(['claude', 'codex', 'dsh', 'gemini', 'kimi']);
  for (const id of nativeIds) {
    expect(connectionState(id, [snapshot(id)])).toMatchObject({ active: true, label: '已连接' });
    expect(connectionState(id, [snapshot(id, { installed: false })]).label).toBe('未安装');
    expect(connectionState(id, [snapshot(id, { auth: 'missing' })]).active).toBe(false);
    const pending = snapshot(id, { auth: 'unknown' });
    expect(connectionState(id, [pending])).toMatchObject({
      active: true, label: id === 'dsh' || id === 'kimi' ? '待测试' : '待确认',
    });
    expect(activation(id, pending)).toBe('enable');
    expect(passed(pending, id)).toBe(false);
  }
  expect(connectionState('gemini', []).label).toBe('待检测');
  expect(connectionState('dsh', [snapshot('dsh', { version: '0.1', installed: false })]).label).toBe('需升级');
});

it('checks installation and authorization separately from a global pause', () => {
  expect(activation('codex', snapshot('codex', { installed: false, disabled: true }))).toBe('install');
  expect(activation('kimi', snapshot('kimi', { auth: 'missing' }))).toBe('login');
  expect(activation('dsh', snapshot('dsh', { auth: 'missing' }))).toBe('dshKey');
  expect(activation('claude', snapshot('claude', { disabled: true }))).toBe('enable');
  for (const id of ['ollama', 'lmstudio', 'qwen', 'compatible'] as const) {
    const status = snapshot(id, { disabled: true, installed: false, auth: 'missing' });
    expect(activation(id, status)).toBe('enable');
    expect(connectionState(id, [status], false)).toMatchObject({ active: false, label: '已关闭' });
    expect(connectionState(id, [], false)).toMatchObject({ active: true, label: '待配置' });
  }
});

it('pauses every named member, even with passing cached probes', () => {
  const statuses = [
    snapshot('codex', { disabled: true, pingPassed: true, pingTarget: 'codex' }),
    snapshot('codex@editor', { pingPassed: true, pingTarget: 'codex@editor' }),
  ];
  expect(connectionState('codex@editor', statuses)).toMatchObject({ active: false, label: '已关闭' });
  expect(teamHealth(config, statuses, false, { codex: 'passed' })).toMatchObject({ passed: 0, paused: 2 });
  expect(roles('codex', config)).toMatch(/负责人.*editor/);
  expect(roles('claude', config)).toContain('总结人');
});

it('requires matching member and model evidence and ignores a disabled result', () => {
  const probe = snapshot('codex@editor', { pingPassed: true, pingTarget: 'codex@editor', pingModel: 'expected' });
  expect(passed(probe, 'codex@editor', config)).toBe(true);
  expect(passed(probe, 'codex', config)).toBe(false);
  for (const invalid of [{ disabled: true }, { pingModel: 'other' }, { pingPassed: false }]) {
    expect(passed({ ...probe, ...invalid }, 'codex@editor', config)).toBe(false);
  }
});

it('keeps command output and filesystem paths out of progress and notices', () => {
  for (const raw of ['请执行 npm install -g', '出错 /Users/demo', '请登录 https://example.com', '输入 sk-example', '请在终端完成']) {
    expect(safeMessage(raw, '重试')).toBe('重试');
  }
  expect(safeMessage('等待授权超时。', '重试')).toBe('等待授权超时。');
});
