// Opt-in macOS experiment with the installed CLI. Only the model side is a
// deterministic loopback fixture. Do not substitute the user's CLI profile.
import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { expect, it, vi } from 'vitest';
import { tempDir } from './helpers.js';

const enabled = process.env.AGENT_HUB_TEST_CODEX_LOOPBACK === '1' && process.platform === 'darwin';
const timeout = 12000;
const wait = (condition: () => boolean) => vi.waitFor(() => expect(condition()).toBe(true), { timeout, interval: 25 });
const readOnly = 'PROBE_READ_ONLY';
const worker = 'PROBE_WORKER';
const follow = 'PROBE_RESUME';
const steer = 'PROBE_STEER';
const extra = 'PROBE_EXTRA';
const firstAnswer = 'WORKER_ANSWER';
const rejected = 'WRONG_TURN';

it.skipIf(!enabled)(
  'checks local Codex exec, resume, sandbox and in-flight app-server steering with a fake model',
  async () => {
    const root = realpathSync(tempDir('ah-native-loopback-'));
    const cwd = join(root, 'project'),
      home = join(root, 'codex-home');
    const children = new Set<ChildProcessWithoutNullStreams>();
    const inputs: string[] = [];
    const blocked = 'http://127.0.0.1:1';
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const server = createServer(async (req, res) => {
      if (req.method !== 'POST' || req.url !== '/v1/responses' || req.headers.authorization) {
        res.writeHead(403).end();
        return;
      }
      let body = '';
      for await (const chunk of req) body += chunk;
      if (!body.includes('PROBE_')) {
        res.writeHead(400).end();
        return;
      }
      const index = inputs.push(body);
      if (body.includes(steer) && !body.includes(extra)) await gate;
      // Issue only these two literal project-local writes, once in each mode.
      const tool =
        (body.includes(worker) || body.includes(readOnly)) &&
        !body.includes('function_call_output') &&
        !body.includes(follow);
      const cmd = body.includes(worker) ? 'printf WORKER_OK > result.txt' : 'printf DENY > should-not-exist.txt';
      const text = body.includes(worker) && !body.includes(follow) ? firstAnswer : 'FIXTURE_ANSWER';
      const item = tool
        ? {
            type: 'function_call',
            id: 'fc_' + index,
            call_id: 'call_' + index,
            name: 'exec_command',
            arguments: JSON.stringify({ cmd, login: false, workdir: cwd }),
          }
        : {
            type: 'message',
            id: 'msg_' + index,
            role: 'assistant',
            status: 'completed',
            content: [{ type: 'output_text', text }],
          };
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      const send = (type: string, data: object) =>
        res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...data }) + '\n\n');
      const id = 'resp_' + index;
      send('response.created', { response: { id, status: 'in_progress', output: [] } });
      send('response.output_item.added', {
        item: { ...item, ...(tool ? { arguments: '' } : { status: 'in_progress', content: [] }) },
      });
      if (!tool) send('response.output_text.delta', { delta: text });
      send('response.output_item.done', { item });
      send('response.completed', {
        response: {
          id,
          status: 'completed',
          output: [item],
          usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
        },
      });
      res.end();
    });
    try {
      mkdirSync(cwd);
      mkdirSync(home);
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw Error('Missing loopback endpoint');
      const base = 'http://127.0.0.1:' + address.port + '/v1';
      const env = {
        HOME: root,
        TMPDIR: root,
        PATH: process.env.PATH,
        CODEX_HOME: home,
        XDG_CONFIG_HOME: root,
        LANG: 'en_US.UTF-8',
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
          'model = "gpt-5"',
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
      const git = (...args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
      git('init', '-q');
      git('-c', 'user.name=Fixture', '-c', 'user.email=t@t', 'commit', '--allow-empty', '-qm', 'base');
      const head = git('rev-parse', 'HEAD');
      const version = execFileSync('codex', ['--version'], { cwd, env, timeout, encoding: 'utf8' }).trim();
      console.log(version, 'temporary Git baseline', head);
      function launch(args: string[]) {
        const child = spawn('codex', args, { env, cwd, timeout: timeout * 2 });
        children.add(child);
        child.stderr.resume();
        child.once('close', () => children.delete(child));
        return child;
      }
      async function execute(sandbox: 'workspace-write' | 'read-only', ...args: string[]) {
        const child = launch(['exec', '--sandbox', sandbox, '--json', ...args]);
        const closed = once(child, 'close');
        let output = '';
        child.stdout.on('data', (chunk) => {
          output += chunk;
        });
        child.stdin.end();
        expect((await closed)[0]).toBe(0);
        const events = output
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line));
        const threadId = events.find((e) => e.type === 'thread.started')?.thread_id;
        expect(threadId).toMatch(/^[a-f0-9-]{36}$/);
        expect(events.some((e) => e.type === 'turn.completed')).toBe(true);
        return {
          threadId,
          command: events.find((e) => e.type === 'item.completed' && e.item?.type === 'command_execution')?.item,
        };
      }
      const run = await execute('workspace-write', '--', worker);
      expect(run.command.exit_code).toBe(0);
      expect(readFileSync(join(cwd, 'result.txt'), 'utf8')).toBe('WORKER_OK');
      const next = await execute('workspace-write', 'resume', run.threadId, follow);
      expect(next.threadId).toBe(run.threadId);
      expect(inputs.some((body) => body.includes(worker) && body.includes(firstAnswer) && body.includes(follow))).toBe(
        true,
      );
      const independent = await execute('read-only', '--', readOnly);
      expect(independent.threadId).not.toBe(run.threadId);
      expect(independent.command.status).toBe('failed');
      expect(independent.command.exit_code).not.toBe(0);
      expect(existsSync(join(cwd, 'should-not-exist.txt'))).toBe(false);
      expect(inputs.filter((body) => body.includes(readOnly)).every((body) => !body.includes(firstAnswer))).toBe(true);

      // Exercise the separate experimental protocol. The production adapter
      // still uses exec and cannot consume these notifications.
      const child = launch(['app-server', '--listen', 'stdio://']);
      const closed = once(child, 'close');
      const lines: string[] = [];
      createInterface({ input: child.stdout }).on('line', (line) => lines.push(line));
      const send = (message: object) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
      let seq = 0;
      async function call(method: string, params: object) {
        const id = ++seq;
        send({ id, method, params });
        const result = () =>
          lines.map((line) => JSON.parse(line)).find((e) => e.id === id && ('result' in e || 'error' in e));
        await wait(() => !!result());
        return result();
      }
      const init = await call('initialize', { clientInfo: { name: 'consultation_fixture', version: '1.0' } });
      expect(init.result).toBeDefined();
      send({ method: 'initialized' });
      const started = await call('thread/start', {
        cwd,
        sandbox: 'read-only',
        modelProvider: 'loopback',
        approvalPolicy: 'never',
      });
      expect(started.result.modelProvider).toBe('loopback');
      const threadId = started.result.thread.id;
      const input = (text: string) => [{ type: 'text', text }];
      const turn = (await call('turn/start', { threadId, input: input(steer) })).result.turn;
      await wait(() => inputs.some((body) => body.includes(steer)));
      expect(turn.status).toBe('inProgress');
      const wrong = await call('turn/steer', { threadId, expectedTurnId: 'invalid', input: input(rejected) });
      expect(wrong.error).toBeDefined();
      const ack = await call('turn/steer', { threadId, expectedTurnId: turn.id, input: input(extra) });
      expect(ack.result.turnId).toBe(turn.id);
      release();
      await wait(() =>
        lines.some((line) => {
          const { method, params } = JSON.parse(line);
          return (
            method === 'turn/completed' &&
            params.threadId === threadId &&
            params.turn.id === turn.id &&
            params.turn.status === 'completed'
          );
        }),
      );
      child.stdin.end();
      expect((await closed)[0]).toBe(0);
      const turns = inputs.filter((body) => body.includes(steer));
      expect(turns.length).toBeGreaterThanOrEqual(2);
      expect(turns.at(-1)?.includes(extra)).toBe(true);
      expect(inputs.some((body) => body.includes(rejected))).toBe(false);
      expect(git('rev-parse', 'HEAD')).toBe(head);
      expect(git('status', '--porcelain')).toBe('?? result.txt');
      console.log('Same exec thread resumed, independent write denied, confirmed steering requests', turns.length);
    } finally {
      release();
      await Promise.allSettled(
        [...children].map((child) => {
          const close = once(child, 'close');
          child.kill('SIGKILL');
          return close;
        }),
      );
      server.closeAllConnections();
      server.close();
      rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    }
  },
  60000,
);
