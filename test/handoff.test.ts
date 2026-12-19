import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  ConfigSchema,
  CodexAdapter,
  Hub,
  executePlan,
  isQuotaOrRateLimitError,
  normalizePlan,
  type HubEvent,
} from '../src/core/index.js';
import { MockAdapter, fakeBin, makeRepo, tempDir } from './helpers.js';

beforeAll(() => {
  process.env.AGENT_HUB_HOME = tempDir('agent-hub-handoff-home-');
});

describe('isQuotaOrRateLimitError', () => {
  it('recognizes quota and rate limit errors across languages', () => {
    expect(isQuotaOrRateLimitError('Error: You have hit your usage limit (429)')).toBe(true);
    expect(isQuotaOrRateLimitError('RESOURCE_EXHAUSTED: insufficient_quota')).toBe(true);
    expect(isQuotaOrRateLimitError('额度已用完，请稍后再试')).toBe(true);
    expect(isQuotaOrRateLimitError('TypeError: cannot read properties of undefined')).toBe(false);
  });
});

describe('Automatic quota handoff', () => {
  it('hands off a worker mid-task in the same worktree so the next agent builds on partial files', async () => {
    const repo = makeRepo();
    const codex = new MockAdapter('codex', (_p, opts) => {
      writeFileSync(join(opts.cwd, 'partial.ts'), 'export const step1 = true;\n');
      return { ok: false, text: '已写出 step1', error: 'usage limit reached (429)' };
    });
    const claude = new MockAdapter('claude', (prompt, opts) => {
      expect(prompt).toContain('紧急任务交接（codex → 你）');
      expect(prompt).toContain('partial.ts');
      expect(prompt).toContain('已写出 step1');
      expect(existsSync(join(opts.cwd, 'partial.ts'))).toBe(true);
      writeFileSync(join(opts.cwd, 'rest.ts'), 'export const step2 = true;\n');
      return { ok: true, text: '已接力完成 step2' };
    });
    const gemini = new MockAdapter('gemini', () => ({ ok: true, text: 'unused' }));
    const plan = normalizePlan({
      goal: 'handoff demo',
      summary: 'handoff demo',
      tasks: [{ id: 'api', title: 'Build API', type: 'backend', instructions: 'create both files', dependsOn: [] }],
    }).plan!;

    const events: HubEvent[] = [];
    const run = await executePlan(plan, {
      cwd: repo,
      config: ConfigSchema.parse({ review: false, fallbackOrder: ['claude', 'codex', 'gemini'] }),
      adapters: { claude, codex, gemini },
      available: new Set(['claude', 'codex', 'gemini'] as const),
      onEvent: (e) => events.push(e),
    });

    expect(run.ok).toBe(true);
    expect(run.results[0]!.agent).toBe('claude');
    expect(run.results[0]!.handoffHistory).toHaveLength(1);
    expect(run.results[0]!.handoffHistory![0]).toMatchObject({
      fromAgent: 'codex',
      toAgent: 'claude',
      partialFiles: ['partial.ts'],
    });
    expect(events.some((e) => e.type === 'task-handoff')).toBe(true);
    expect(readFileSync(join(repo, 'partial.ts'), 'utf8')).toContain('step1');
    expect(readFileSync(join(repo, 'rest.ts'), 'utf8')).toContain('step2');
  });

  it('hands off Lead conversation and restores serialized memory cleanly', async () => {
    const repo = makeRepo();
    let claudeCalls = 0;
    const claude = new MockAdapter('claude', () => {
      claudeCalls++;
      if (claudeCalls === 1) {
        return { sessionId: 'S-ORIG', structured: { reply: '记住：用 TypeScript', plan: null } };
      }
      return { ok: false, error: 'rate limit exceeded (429)' };
    });
    const codex = new MockAdapter('codex', (prompt) => {
      expect(prompt).toContain('记住：用 TypeScript');
      return { structured: { reply: '我已接手，继续用 TypeScript 推进', plan: null } };
    });
    const gemini = new MockAdapter('gemini', () => ({ ok: true, text: 'unused' }));
    const config = ConfigSchema.parse({ fallbackOrder: ['claude', 'codex', 'gemini'] });

    const hub = await Hub.open(repo, { adapters: { claude, codex, gemini }, config });
    await hub.chat('项目用什么语言？');
    const saved = hub.serializeLead();
    expect(saved.sessionId).toBe('S-ORIG');
    expect(saved.history).toHaveLength(2);

    const hub2 = await Hub.open(repo, { adapters: { claude, codex, gemini }, config });
    hub2.restoreLead(saved);
    const turn2 = await hub2.chat('继续细化方案');
    expect(turn2.agent).toBe('codex');
    expect(turn2.handoff).toMatchObject({ fromAgent: 'claude', toAgent: 'codex' });
    expect(turn2.reply).toContain('已接手');
  });

  it('passes a strict schema to the Codex CLI on Lead handoff and accepts its plan', async () => {
    const repo = makeRepo();
    const bin = fakeBin(
      tempDir(),
      'codex',
      `
      const fs = require('node:fs');
      const args = process.argv.slice(2);
      if (args[0] === '--version') { console.log('codex 1'); process.exit(0); }
      if (args[0] === 'login') { console.log('Logged in'); process.exit(0); }
      function strict(schema) {
        if (schema.type === 'object') {
          if (schema.additionalProperties !== false) throw new Error('additional properties allowed');
          for (const [key, field] of Object.entries(schema.properties)) {
            if (!schema.required.includes(key)) throw new Error('invalid_json_schema: missing ' + key);
            strict(field);
          }
        }
        if (schema.items) strict(schema.items);
        if (schema.anyOf) schema.anyOf.forEach(strict);
      }
      strict(JSON.parse(fs.readFileSync(args[args.indexOf('--output-schema') + 1], 'utf8')));
      const task = {id:'task1',title:'test',type:'backend',agent:'codex',instructions:'run it',dependsOn:[],acceptance:'ok'};
      fs.writeFileSync(args[args.indexOf('-o') + 1], JSON.stringify({reply:'ready',plan:{goal:'demo',summary:'test',tasks:[task]}}));
    `,
    );
    const config = ConfigSchema.parse({ agents: { codex: { bin } } });
    const claude = new MockAdapter('claude', () => ({ ok: false, error: 'usage limit reached' }));
    const codex = new CodexAdapter(config.agents.codex);
    const gemini = new MockAdapter('gemini', () => ({}));
    const hub = await Hub.open(repo, { config, adapters: { claude, codex, gemini } });
    const turn = await hub.chat('make a plan');
    expect(turn.agent).toBe('codex');
    expect(turn.plan?.tasks[0]).toMatchObject({ agent: 'codex', acceptance: 'ok' });
    expect(turn.planErrors).toEqual([]);
  });

  it('hands off post-run summary when the preferred reviewer runs out of quota', async () => {
    const repo = makeRepo();
    const claude = new MockAdapter('claude', (prompt, opts) => {
      if (opts.mode === 'worker') {
        writeFileSync(join(opts.cwd, 'ui.txt'), 'ok\n');
        return { ok: true, text: 'done' };
      }
      expect(prompt).toContain('额度不足');
      return { structured: { reply: 'Claude 接手完成了总结', plan: null } };
    });
    const gemini = new MockAdapter('gemini', () => ({ ok: false, error: 'quota exceeded' }));
    const codex = new MockAdapter('codex', () => ({ ok: true, text: 'unused' }));
    const plan = normalizePlan({
      goal: 'ui',
      summary: 'ui',
      tasks: [{ id: 'ui', title: 'UI', type: 'frontend', instructions: 'x', dependsOn: [] }],
    }).plan!;

    const hub = await Hub.open(repo, {
      adapters: { claude, codex, gemini },
      config: ConfigSchema.parse({ reviewer: 'gemini', fallbackOrder: ['claude', 'codex', 'gemini'] }),
    });
    const { run, review, reviewer } = await hub.execute(plan);
    expect(run.ok).toBe(true);
    expect(reviewer).toBe('claude');
    expect(review).toContain('Claude 接手完成了总结');
  });
});
