import { expect, it } from 'vitest';
import { createMockClient } from '../desktop/src/services/mockClient.js';

it('keeps default models and routing when saving a demo project team for the first time', async () => {
  const client = createMockClient();
  const [{ path }, other] = await client.listProjects();
  const { effective, team } = await client.getConfig(path);
  const { enabledAgents, reviewer, review, concurrency, parallelWorkers, compactContext } = effective;

  // An untouched team picker sends explicit undefined values for absent overrides.
  const saved = await client.saveTeam(path, {
    lead: 'codex',
    enabledAgents,
    reviewer,
    review,
    concurrency,
    parallelWorkers,
    compactContext,
    agents: team?.agents,
    routing: team?.routing,
  });
  expect(saved.effective.agents).toEqual(effective.agents);
  expect(saved.effective.routing).toEqual(effective.routing);
  expect(saved.team).not.toHaveProperty('agents');
  expect(saved.team).not.toHaveProperty('routing');
  expect((await client.getConfig(path)).effective.lead).toBe('codex');
  expect((await client.getConfig(other.path)).team).toBeUndefined();
  expect((await client.saveTeam(path, null)).effective).toEqual(effective);
});
