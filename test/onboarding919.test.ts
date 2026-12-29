import { describe, expect, it } from 'vitest';
import { guideConfig, guideHint, guideStep, initialSelection } from '../desktop/src/components/onboarding/guide.js';
import { passed } from '../desktop/src/components/accountControls/model.js';
import { ConfigSchema } from '../src/core/config.js';
import type { AgentId, AgentSnapshot } from '../desktop/src/shared/types.js';

const row = (id: AgentId, status: Partial<AgentSnapshot> = {}): AgentSnapshot => ({
  id, name: id, auth: 'ok', installed: true, strengths: '', loginHint: '', loginCommandText: '', installCommand: '',
  ...status,
});

describe('First connection', () => {
  it('prefers a ready agent over a missing one and keeps the preferred one on ties', () => {
    const ids: AgentId[] = ['claude', 'codex', 'gemini'];
    expect(initialSelection(ids, [], 'codex')).toBe('codex');
    expect(initialSelection(ids, ids.map(id => row(id)), 'codex')).toBe('codex');
    expect(initialSelection(ids, [row('gemini'), row('codex', {auth:'missing'})], 'codex')).toBe('gemini');
    expect(initialSelection([], [], 'codex')).toBeUndefined();
  });
  it('avoids a paused provider and all its aliases even when snapshots disagree', () => {
    const statuses = [row('codex', {disabled:true}), row('codex@dev'), row('claude', {auth:'unknown'})];
    expect(initialSelection(['codex@dev', 'claude'], statuses, 'codex@dev')).toBe('claude');
    expect(guideStep('codex@dev', statuses, true)).toBe('account');
    expect(initialSelection(['codex'], statuses, 'claude')).toBe('codex');
  });
  it('never promotes an unknown sign-in or previously tested account without a fresh receipt', () => {
    expect(guideStep('kimi', [], false)).toBe('tool');
    expect(guideStep('kimi', [row('kimi', {installed:false})], true)).toBe('tool');
    expect(guideStep('kimi', [row('kimi', {auth:'missing'})], true)).toBe('account');
    expect(guideStep('kimi', [row('kimi', {auth:'unknown'})], false)).toBe('account');
    expect(guideStep('kimi', [row('kimi', {pingPassed:true, pingTarget:'kimi'})], false)).toBe('test');
    expect(guideStep('kimi', [row('kimi', {auth:'unknown'})], true)).toBe('ready');
  });
  it('keeps confirmation bound to one named member and its configured model', () => {
    const chosen = 'codex@dev', ids = ['codex', 'codex@qa', chosen, 'claude'];
    const original = ConfigSchema.parse({ enabledAgents: ids, agents: { codex: {model:'base'}, [chosen]: {model:'work'} } });
    const config = guideConfig(original, chosen);
    expect(config?.enabledAgents).toEqual([chosen, 'claude']);
    expect(original.enabledAgents).toEqual(['codex','codex@qa','codex@dev','claude']);
    const ok = row(chosen,{pingPassed:true, pingTarget:chosen,pingModel:'work'});
    expect(passed(ok, chosen, config)).toBe(true);
    expect(passed({...ok, pingTarget:'codex'}, chosen, config)).toBe(false);
    expect(passed({...ok, pingModel:'base'}, chosen, config)).toBe(false);
    expect(passed({...ok, disabled:true}, chosen, config)).toBe(false);
  });
  it('only surfaces curated guidance and distinct provider requirements', () => {
    const statuses = [row('gemini',{installed:false, detail:'PRIVATE', installCommand:'SECRET'}),
      row('dsh',{auth:'missing'}), row('kimi',{auth:'unknown'})];
    const first = guideHint('gemini',statuses,false);
    expect(first).toContain('Antigravity');
    expect(first).not.toMatch(/PRIVATE|SECRET/);
    expect(guideHint('dsh',statuses,false)).toContain('明文');
    expect(guideHint('kimi',statuses,false)).toContain('额度');
    expect(guideHint('gemini',statuses,true)).toContain('仅本地');
  });
});
