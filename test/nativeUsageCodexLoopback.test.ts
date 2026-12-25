// Optional installed CLI. No account, real model or user project is used.
// Distinct round sizes distinguish a cumulative resume from an invocation.
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { it, expect } from 'vitest';
import { tempDir } from './helpers.js';
import { trackCodex, execUsage, type CodexMeter } from '../src/core/workSessions/native/codexUsage.js';
import { codexEvents } from '../src/core/adapters/usage.js';
it.runIf(process.env.AGENT_HUB_TEST_CODEX_LOOPBACK === '1' && process.platform === 'darwin')(
  'checks reported Codex totals across a genuine exec resume with isolated simulated responses',
  async () => {
    const root = realpathSync(tempDir('hub-usage-codex-'));
    const cwd = join(root, 'work'),
      home = join(root, 'cli');
    const requests: number[] = [];
    const server = createServer(async (req, res) => {
      if (req.url !== '/v1/responses' || req.method !== 'POST' || req.headers.authorization || requests.length >= 2) {
        res.writeHead(403).end();
        return;
      }
      for await (const _ of req) {
      }
      const n = requests.length + 1,
        id = 'resp_' + n;
      const text = 'fixture-' + n;
      const item = {
        type: 'message',
        id: 'msg_' + n,
        role: 'assistant',
        status: 'completed',
        content: [{ type: 'output_text', text }],
      };
      const usage = {
        input_tokens: 100 * n,
        input_tokens_details: { cached_tokens: 30 * n },
        output_tokens: 8 * n,
        output_tokens_details: { reasoning_tokens: n },
        total_tokens: 108 * n,
      };
      requests.push(usage.total_tokens);
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      const send = (type: string, data: object) =>
        res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...data }) + '\n\n');
      send('response.created', { response: { id, status: 'in_progress', output: [] } });
      send('response.output_item.added', { item: { ...item, status: 'in_progress', content: [] } });
      send('response.output_text.delta', { delta: text });
      send('response.output_item.done', { item });
      send('response.completed', { response: { id, status: 'completed', output: [item], usage } });
      res.end();
    });
    try {
      mkdirSync(cwd);
      mkdirSync(home);
      mkdirSync(join(root, 'tmp'));
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const addr = server.address();
      if (!addr || typeof addr === 'string') throw Error('no endpoint');
      const base = 'http://127.0.0.1:' + addr.port + '/v1';
      const blocked = 'http://127.0.0.1:1';
      const env = {
        HOME: root,
        TMPDIR: join(root, 'tmp'),
        PATH: process.env.PATH,
        CODEX_HOME: home,
        XDG_CONFIG_HOME: root,
        LANG: 'en_US.UTF-8',
        AGENT_HUB_HOME: join(root, 'hub'),
        OPENAI_BASE_URL: base,
        NO_PROXY: '127.0.0.1,localhost',
        ALL_PROXY: blocked,
        HTTP_PROXY: blocked,
        HTTPS_PROXY: blocked,
      };
      writeFileSync(
        join(home, 'config.toml'),
        [
          'model_provider = "loopback"',
          'approval_policy = "never"',
          '[analytics]',
          'enabled = false',
          '[model_providers.loopback]',
          'name = "Loopback"',
          'base_url = "' + base + '"',
          'wire_api = "responses"',
          'requires_openai_auth = false',
          'request_max_retries = 0',
          'stream_max_retries = 0',
        ].join('\n'),
      );
      const invoke = promisify(execFile);
      const version = (await invoke('codex', ['--version'], { env, cwd })).stdout.trim();
      let thread: string | undefined;
      const meter: CodexMeter = { version };
      const results = [];
      const original = [];
      for (const n of [1, 2]) {
        const opts = trackCodex({ mode: 'worker', cwd, resumeId: thread }, meter);
        const args = [
          'exec',
          '--skip-git-repo-check',
          '--json',
          '--sandbox',
          'read-only',
          '--model',
          'gpt-5',
          ...(thread ? ['resume', thread] : []),
          '--',
          'TEST_' + n,
        ];
        const running = invoke('codex', args, { env, cwd, timeout: 20000, encoding: 'utf8' });
        running.child.stdin?.end();
        const { stdout } = await running;
        const feed = codexEvents(undefined, (type, id) => {
          if (type === 'thread.started') {
            if (thread) expect(id).toBe(thread);
            expect(id).toMatch(/^[0-9a-f-]{36}$/i);
            thread = String(id);
          }
        });
        feed.push(stdout, 'stdout');
        expect(thread).toBeTruthy();
        const { tokens, tokenUsage } = feed.finish();
        original.push(tokens);
        results.push(execUsage(opts, thread, { tokens, tokenUsage }));
      }
      console.log(
        version,
        'mock',
        requests,
        'exec',
        original,
        'per turn',
        results.map((r) => r.tokens),
      );
      expect(requests).toEqual([108, 216]);
      expect(original).toEqual([108, 324]);
      expect(results.map((r) => r.tokens)).toEqual(requests);
      expect(results[1].tokenUsage).toMatchObject({ scope: 'delta', input: 200, output: 16, cacheRead: 60 });
    } finally {
      server.closeAllConnections();
      server.close();
      rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    }
  },
  50000,
);
