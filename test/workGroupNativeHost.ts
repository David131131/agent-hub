// Spawned only by workGroupNativeLoopback.test.ts with a temporary profile.
import { CodexAdapter } from '../src/core/adapters/codex.js';
import { ConfigSchema } from '../src/core/config.js';
import { runWorker } from '../src/core/permissions.js';
import { meteredAdapters, usageReport } from '../src/core/usageStore.js';
import { runNativeTurn, withNativeSlot } from '../src/core/workSessions/native/index.js';
import type { AgentAdapter } from '../src/core/adapters/base.js';

if (
  !process.env.OPENAI_BASE_URL?.startsWith('http://127.0.0.1:') ||
  process.env.HOME !== process.cwd() ||
  process.env.CODEX_HOME !== process.cwd() + '/codex-home'
)
  throw Error('Isolated loopback fixture required');
const [project, round, a, b, ...ids] = process.argv.slice(2);
const cli = new CodexAdapter({
  ...ConfigSchema.parse({}).agents.codex,
  workerSandbox: 'workspace-write',
  model: 'gpt-5',
  effort: 'medium',
});
const adapter = meteredAdapters(project, { codex: cli }).codex!;
const stops = [new AbortController(), new AbortController()];
async function work(cwd: string, i: number) {
  const requestId = 'PAIR_' + i + '_ROUND_' + round;
  const signal = stops[i].signal;
  const bound: AgentAdapter = {
    ...adapter,
    run: (prompt, options) =>
      withNativeSlot(
        {
          projectKey: project,
          sessionId: String(i),
          member: adapter.id,
          requestId,
          cwd,
          signal,
          resumeId: options.resumeId,
          concurrency: 2,
          parallelWorkers: true,
        },
        () => runNativeTurn({ member: adapter.id, adapter, requestId, prompt, options }),
      ),
  };
  try {
    return await runWorker(
      { mode: 'auto' },
      bound,
      { title: 'trial', detail: 'trial', boundSession: 'native' },
      requestId,
      {
        cwd,
        signal,
        resumeId: ids[i],
        usageTag: { kind: 'task', taskId: requestId },
        timeoutMs: 20000,
        onOutput: (_, __, tool) => {
          if (i === 1 && round === '2' && tool === 'command') stops[0].abort();
        },
      },
    );
  } catch (err) {
    if (signal.aborted && signal.reason === err) return { aborted: true };
    throw err;
  }
}
const turns = await Promise.all([work(a, 0), work(b, 1)]);
const { today, records } = await usageReport(project);
console.log(
  JSON.stringify({
    turns,
    calls: today,
    cancelled: records.filter((r) => r.result === 'cancelled').map((r) => r.taskId),
  }),
);
