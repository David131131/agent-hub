// Opt-in real CLI, fake model. Each pair shares one scheduler, profile and adapter.
// The model endpoint withholds both first replies until the two requests overlap.
import { execFile, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { expect, it } from 'vitest';
import { tempDir } from './helpers.js';

const enabled = process.env.AGENT_HUB_TEST_CODEX_LOOPBACK === '1' && process.platform === 'darwin';
function respond(res: ServerResponse, index: number, command: string | undefined, text: string) {
  const item = command
    ? {
        type: 'function_call',
        id: 'fc_' + index,
        call_id: 'call_' + index,
        name: 'exec_command',
        arguments: JSON.stringify({ cmd: command, login: false }),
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
    item: { ...item, ...(command ? { arguments: '' } : { status: 'in_progress', content: [] }) },
  });
  if (!command) send('response.output_text.delta', { delta: text });
  send('response.output_item.done', { item });
  send('response.completed', {
    response: {
      id,
      status: 'completed',
      output: [item],
      usage: { input_tokens: 2, output_tokens: 1, total_tokens: 3 },
    },
  });
  res.end();
}

it.skipIf(!enabled)(
  'runs distinct Codex threads concurrently, resumes after restart and stops only one',
  async () => {
    const root = realpathSync(tempDir('hub-pair-'));
    const project = join(root, 'original'),
      home = join(root, 'codex-home');
    const candidates = [join(root, 'first'), join(root, 'second')];
    let round = 0;
    const requests: string[][][] = [],
      pair = new Map<number, ServerResponse>();
    let sequence = 0;
    const server = createServer(async (req, res) => {
      if (req.method !== 'POST' || req.url !== '/v1/responses' || req.headers.authorization) {
        res.writeHead(403).end();
        return;
      }
      let body = '';
      for await (const chunk of req) body += chunk;
      const i = [0, 1].find((i) => body.includes('PAIR_' + i + '_ROUND_' + round));
      if (i === undefined) {
        res.writeHead(400).end();
        return;
      }
      if (requests[round][i].push(body) > 1) {
        respond(res, ++sequence, undefined, 'ANSWER_' + i + '_ROUND_' + round);
        return;
      }
      pair.set(i, res);
      if (pair.size === 2) {
        for (const [index, response] of pair) {
          // Hold the last request for A until the B tool event cancels A.
          if (round === 2 && index === 0) continue;
          respond(response, ++sequence, 'printf ' + index + '_' + round + ' >> proof.txt', '');
        }
      }
    });
    try {
      mkdirSync(home);
      mkdirSync(project);
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw Error('No loopback endpoint');
      const base = 'http://127.0.0.1:' + address.port + '/v1',
        blocked = 'http://127.0.0.1:1';
      const env = {
        HOME: root,
        TMPDIR: root,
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
      const git = (dir: string, ...args: string[]) =>
        execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=t@t', ...args], {
          cwd: dir,
          env,
          encoding: 'utf8',
        }).trim();
      git(project, 'init', '-q');
      git(project, 'commit', '--allow-empty', '-qm', 'start');
      candidates.forEach((path, i) => git(project, 'worktree', 'add', '-q', '-b', 'trial' + i, path));
      const baseHead = git(project, 'rev-parse', 'HEAD');
      console.log(execFileSync('codex', ['--version'], { cwd: root, env, encoding: 'utf8' }).trim());
      let ids: string[] = [];
      for (round = 0; round < 3; round++) {
        requests.push([[], []]);
        pair.clear();
        const { stdout } = await promisify(execFile)(
          process.execPath,
          [
            '--import',
            pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href,
            resolve('test/workGroupNativeHost.ts'),
            project,
            String(round),
            ...candidates,
            ...ids,
          ],
          { cwd: root, env, timeout: 32000, encoding: 'utf8' },
        );
        const { turns, calls, cancelled } = JSON.parse(stdout);
        expect(pair.size).toBe(2);
        expect(calls).toBe((round + 1) * 2);
        expect(cancelled).toEqual(round === 2 ? ['PAIR_0_ROUND_2'] : []);
        for (const i of [0, 1]) {
          const bodies = requests[round][i];
          expect(bodies.join('')).not.toContain('PAIR_' + (1 - i) + '_ROUND_');
          expect(bodies.join('')).not.toContain('ANSWER_' + (1 - i) + '_ROUND_');
          for (let earlier = 0; earlier < round; earlier++) {
            expect(bodies[0]).toContain('PAIR_' + i + '_ROUND_' + earlier);
            expect(bodies[0]).toContain('ANSWER_' + i + '_ROUND_' + earlier);
          }
          if (round === 2 && i === 0) {
            expect(bodies).toHaveLength(1);
            expect(turns[i]).toEqual({ aborted: true });
            continue;
          }
          expect(bodies).toHaveLength(2);
          expect(turns[i]).toMatchObject({
            ok: true,
            text: 'ANSWER_' + i + '_ROUND_' + round,
            continuity: round ? 'verified' : 'new',
            sessionId: round ? ids[i] : expect.stringMatching(/^[a-f0-9-]{36}$/),
          });
          git(candidates[i], 'add', 'proof.txt');
          git(candidates[i], 'commit', '-qm', 'round ' + round);
        }
        if (!round) {
          ids = turns.map((t: { sessionId: string }) => t.sessionId);
          expect(ids[0]).not.toEqual(ids[1]);
        }
      }
      expect(candidates.map((cwd) => readFileSync(join(cwd, 'proof.txt'), 'utf8'))).toEqual(['0_00_1', '1_01_11_2']);
      expect(git(project, 'rev-parse', 'HEAD')).toBe(baseHead);
      expect(git(project, 'status', '--porcelain')).toBe('');
    } finally {
      server.closeAllConnections();
      server.close();
      rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    }
  },
  110000,
);
