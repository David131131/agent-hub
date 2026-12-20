import { describe, expect, it } from 'vitest';
import { canExecute, engineAction, memberEngine, teamSignature, type EngineMap } from '../desktop/src/components/engines/model.js';
import { memberId, type AgentId, type TeamSettings } from '../desktop/src/shared/types.js';

function team(...enabledAgents: [AgentId, ...AgentId[]]): TeamSettings {
  return {
    enabledAgents, lead: enabledAgents[0], reviewer: enabledAgents[0], review: true, concurrency: 2,
    parallelWorkers: true, compactContext: false,
  };
}

describe('TeamPicker engine eligibility', () => {
  it.each(['claude', 'codex', 'gemini', 'dsh', 'kimi', 'qwen', 'minimax', 'glm', 'grok', 'doubao'] as const)(
    'keeps the execution role of %s even if the UI receives conflicting kinds', provider => {
      const native = ['claude', 'codex', 'gemini', 'dsh', 'kimi'].includes(provider);
      for (const id of [provider, memberId(provider, '开发')]) {
        for (const kind of ['candidate', 'hub'] as const) {
          const engines: EngineMap = { [id]: { kind } };
          expect(engineAction(id, team(id), engines)).toBeUndefined();
          expect(memberEngine(id, engines).kind).toBe(native ? 'native' : 'reserved');
          expect(canExecute(id, engines)).toBe(native && provider !== 'kimi');
        }
      }
    },
  );

  it.each(['ollama','lmstudio','compatible'] as const)('checks the saved member on %s, never its siblings', provider => {
    const local = memberId(provider, '写作');
    const other = memberId(provider, '审阅');
    const engines: EngineMap = {};
    engines[provider] = { kind: 'hub' };
    engines[local] = { kind: 'candidate' };
    const saved = team(provider, local, other);
    expect(canExecute(provider, engines)).toBe(true);
    expect(engineAction(provider, saved, engines)).toBe('revoke');
    expect(engineAction(local, saved, engines)).toBe('enable');
    expect(engineAction(local, team(provider), engines)).toBeUndefined();
    expect(canExecute(local, engines)).toBe(false);
    expect(canExecute(other, engines)).toBe(false);
    expect(engineAction(other, saved, engines)).toBeUndefined();
    expect(canExecute(provider)).toBe(false);
    engines[local] = { kind: 'hub' };
    expect(canExecute(local, engines)).toBe(true);
    expect(engineAction(local, team(provider), engines)).toBeUndefined();
    engines[local] = { kind: 'readonly' };
    expect(engineAction(local, saved, engines)).toBeUndefined();
    expect(canExecute(local, engines)).toBe(false);
  });

  it('detects unsaved settings and member removal without treating empty maps as changes', () => {
    const saved = team('claude', 'codex');
    expect(teamSignature({ ...saved, routing: {}, agents: {} })).toBe(teamSignature(saved));
    for (const delta of [
      { enabledAgents: ['codex', 'claude'] }, { lead: 'codex' }, { reviewer: 'codex' }, { review: false },
      { compactContext: true }, { parallelWorkers: false }, { concurrency: 5 }, { routing: { frontend: 'codex' } },
      { agents: { 'ollama@写作': {} } }, { agents: { claude: { model: 'changed' } } },
    ] satisfies Partial<TeamSettings>[]) {
      expect(teamSignature({ ...saved, ...delta })).not.toBe(teamSignature(saved));
    }
  });
});
