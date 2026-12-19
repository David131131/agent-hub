import { describe, expect, it } from 'vitest';
import { ConfigSchema, assignAgent, normalizePlan, planWaves } from '../src/core/index.js';
import { extractJson } from '../src/core/json.js';

const task = (id: string, type: string, dependsOn: string[] = []) => ({
  id,
  title: `task ${id}`,
  type,
  instructions: 'do it',
  dependsOn,
});

describe('normalizePlan', () => {
  it('accepts a valid plan and maps unknown types to general', () => {
    const { plan, errors } = normalizePlan({ goal: 'g', summary: 's', tasks: [task('t1', 'backend'), task('t2', 'poetry')] });
    expect(errors).toEqual([]);
    expect(plan!.tasks.map((t) => t.type)).toEqual(['backend', 'general']);
  });

  it('rejects unknown dependencies, duplicates and cycles', () => {
    expect(normalizePlan({ tasks: [task('t1', 'backend', ['nope'])] }).errors[0]).toMatch(/不存在/);
    expect(normalizePlan({ tasks: [task('t1', 'backend'), task('t1', 'frontend')] }).errors[0]).toMatch(/重复/);
    expect(normalizePlan({ tasks: [task('a', 'backend', ['b']), task('b', 'backend', ['a'])] }).errors[0]).toMatch(/循环/);
  });

  it('rejects empty plans', () => {
    expect(normalizePlan({ tasks: [] }).plan).toBeNull();
  });
});

describe('planWaves', () => {
  it('groups independent tasks and orders dependent ones', () => {
    const { plan } = normalizePlan({
      tasks: [task('api', 'backend'), task('copy', 'writing'), task('ui', 'frontend', ['api']), task('docs', 'writing', ['ui', 'copy'])],
    });
    expect(planWaves(plan!).map((w) => w.map((t) => t.id))).toEqual([['api', 'copy'], ['ui'], ['docs']]);
  });
});

describe('assignAgent', () => {
  const config = ConfigSchema.parse({});
  const all = new Set(['claude', 'codex', 'gemini'] as const);

  it('routes by task type', () => {
    expect(assignAgent({ ...task('a', 'backend'), type: 'backend' }, config, all).agent).toBe('codex');
    expect(assignAgent({ ...task('a', 'frontend'), type: 'frontend' }, config, all).agent).toBe('claude');
    expect(assignAgent({ ...task('a', 'writing'), type: 'writing' }, config, all).agent).toBe('gemini');
  });

  it('ignores the lead pick unless trusted', () => {
    const t = { ...task('a', 'backend'), type: 'backend' as const, agent: 'gemini' as const };
    expect(assignAgent(t, config, all).agent).toBe('codex');
    expect(assignAgent(t, { ...config, trustLeadAgentChoice: true }, all).agent).toBe('gemini');
  });

  it('falls back when the routed agent is unavailable', () => {
    const a = assignAgent({ ...task('a', 'backend'), type: 'backend' }, config, new Set(['gemini'] as const));
    expect(a.agent).toBe('gemini');
    expect(a.reason).toMatch(/不可用/);
  });

  it('throws when nothing is available', () => {
    expect(() => assignAgent({ ...task('a', 'backend'), type: 'backend' }, config, new Set())).toThrow();
  });
});

describe('extractJson', () => {
  it('finds JSON in fences and in prose', () => {
    expect(extractJson('{"a":1}')).toEqual({ a: 1 });
    expect(extractJson('here:\n```json\n{"a":2}\n```\nbye')).toEqual({ a: 2 });
    expect(extractJson('text {"a":"}{"} more')).toEqual({ a: '}{' });
    expect(extractJson('no json')).toBeUndefined();
  });
});
