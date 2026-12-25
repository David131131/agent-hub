// Executed in a disposable HOME by nativeSteerLoopback.test.ts.
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { CodexAdapter } from '../src/core/adapters/codex.js';
import { ConfigSchema } from '../src/core/config.js';
import { runWorker } from '../src/core/permissions.js';
import { meteredAdapters, meterTurn, usageReport } from '../src/core/usageStore.js';
import { runNativeTurn, withNativeSlot, type NativeSteer } from '../src/core/workSessions/native/index.js';
import type { AgentAdapter } from '../src/core/adapters/base.js';
if (
  !process.env.OPENAI_BASE_URL?.startsWith('http://127.0.0.1:') ||
  process.env.CODEX_HOME !== join(process.env.HOME!, 'codex-home')
)
  throw Error('Isolated CLI profile required');
const [project, prompt, resume] = process.argv.slice(2);
const cwd = process.cwd(),
  member = 'codex',
  stop = new AbortController(),
  signal = stop.signal;
const adapter = meteredAdapters(project, {
  codex: new CodexAdapter({
    ...ConfigSchema.parse({}).agents.codex,
    model: 'gpt-5',
    effort: 'medium',
    workerSandbox: prompt === 'READ_ONLY_PROBE' ? 'read-only' : 'workspace-write',
  }),
}).codex!;
const tools: string[] = [],
  states: boolean[] = [];
let last: NativeSteer | undefined,
  receipt: Awaited<ReturnType<NativeSteer>> | undefined,
  revision: Promise<void> | undefined;
async function steer(send: NativeSteer) {
  const root = process.env.HOME!;
  for (let i = 0; i < 400 && !existsSync(join(root, 'request-started')); i++) await delay(20);
  await meterTurn(project, member, { kind: 'task', taskId: 'steer' }, signal, async () => {
    receipt = await send('ADDED_PROBE');
    writeFileSync(join(root, 'respond'), 'ok');
    return {
      ok: receipt.ok,
      dispatched: receipt.dispatched,
      exitCode: null,
      stdout: '',
      stderr: '',
      text: '',
      durationMs: 0,
    };
  });
}
const bound: AgentAdapter = {
  ...adapter,
  run: (text, options) =>
    withNativeSlot(
      {
        projectKey: project,
        cwd,
        signal,
        sessionId: 'session',
        member,
        requestId: prompt,
        concurrency: 2,
        parallelWorkers: true,
        resumeId: options.resumeId,
      },
      () =>
        runNativeTurn({
          member,
          adapter,
          prompt: text,
          requestId: prompt,
          options,
          cliVersion: 'codex-cli 0.179.0',
          onSteer: prompt.startsWith('EXEC_')
            ? undefined
            : (handle) => {
                states.push(!!handle);
                if (!handle) return;
                last = handle;
                if (prompt === 'LIVE_PROBE') revision = steer(handle);
              },
        }),
    ),
};
const cancel =
  prompt === 'CANCEL_PROBE'
    ? setInterval(() => {
        if (existsSync(join(process.env.HOME!, 'cancel'))) stop.abort();
      }, 20)
    : undefined;
const turn = await runWorker(
  { mode: 'auto' },
  bound,
  { title: 'fixture', detail: 'fixture', boundSession: 'native' },
  prompt,
  {
    cwd,
    resumeId: resume || undefined,
    signal,
    timeoutMs: 15000,
    usageTag: { kind: 'task', taskId: prompt },
    onOutput: (_, __, tool) => {
      if (tool) tools.push(tool);
    },
  },
)
  .catch((error) => {
    if (signal.aborted && error === signal.reason) return { cancelled: true };
    throw error;
  })
  .finally(() => clearInterval(cancel));
await revision;
const stale = await last?.('TOO_LATE_PROBE');
console.log(JSON.stringify({ turn, tools, calls: (await usageReport(project)).today, states, receipt, stale }));
