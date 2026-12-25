// Optional real CLI test. Each dispatch is a fresh Node process with only the
// persisted UUID, the same candidate worktree and an isolated CLI profile.
import { execFile, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { expect, it, vi } from 'vitest';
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
  'checks exec to app-server to exec, matching in-turn steering and a read-only native command',
  async () => {
    const root = realpathSync(tempDir('ah-work-cli-'));
    const project = join(root, 'original'),
      cwd = join(root, 'candidate'),
      home = join(root, 'codex-home');

    const stages = [
      ['EXEC_FIRST_PROBE', 'printf FIRST > proof.txt', 'EXEC_FIRST_ANSWER'],
      ['LIVE_PROBE', 'printf LIVE >> proof.txt', 'LIVE_ANSWER'],
      ['EXEC_NEXT_PROBE', 'printf NEXT >> proof.txt', 'EXEC_NEXT_ANSWER'],
      ['READ_ONLY_PROBE', 'printf DENIED > forbidden.txt', 'READ_ONLY_ANSWER'],
      ['LOST_PROBE', '', 'LOST_ANSWER'],
      ['WRONG_CWD_PROBE', '', 'WRONG_ANSWER'],
      ['CANCEL_PROBE', '', 'CANCEL_ANSWER'],
    ];
    const requests: string[][] = stages.map(() => []);
    let stage = 0;
    const server = createServer(async (req, res) => {
      if (req.method !== 'POST' || req.url !== '/v1/responses' || req.headers.authorization) {
        res.writeHead(403).end();
        return;
      }
      let body = '';
      for await (const chunk of req) body += chunk;
      const [prompt, command, text] = stages[stage];
      if (!body.includes(prompt)) {
        res.writeHead(400).end();
        return;
      }
      const n = requests[stage].push(body);
      if (prompt === 'CANCEL_PROBE') {
        writeFileSync(join(root, 'cancel'), 'now');
        return;
      }
      if (prompt === 'LIVE_PROBE' && n === 1) {
        writeFileSync(join(root, 'request-started'), 'go');
        try {
          await vi.waitFor(() => expect(existsSync(join(root, 'respond'))).toBe(true), { timeout: 9000 });
        } catch {
          res.writeHead(408).end();
          return;
        }
      }
      respond(res, stage * 10 + n, n === (prompt === 'LIVE_PROBE' ? 2 : 1) ? command : undefined, text);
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
      git(project, 'worktree', 'add', '-q', '-b', 'isolated', cwd);
      const baseHead = git(project, 'rev-parse', 'HEAD');
      console.log(
        execFileSync('codex', ['--version'], { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim(),
        'temporary base',
        baseHead,
      );
      async function launch(index: number, sessionId = '', directory = cwd) {
        stage = index;
        const { stdout } = await promisify(execFile)(
          process.execPath,
          [
            '--import',
            pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href,
            resolve('test/nativeSteerHost.ts'),
            project,
            stages[index][0],
            sessionId,
          ],
          { cwd: directory, env, timeout: 23000, encoding: 'utf8' },
        );
        return JSON.parse(stdout);
      }
      const first = await launch(0);
      expect(first.turn).toMatchObject({ ok: true, continuity: 'new', text: 'EXEC_FIRST_ANSWER' });
      expect(first.tools).toContain('command');
      expect(first.calls).toBe(1);
      expect(readFileSync(join(cwd, 'proof.txt'), 'utf8')).toBe('FIRST');
      git(cwd, 'add', 'proof.txt');
      git(cwd, 'commit', '-qm', 'first change');
      const id = first.turn.sessionId;
      expect(id).toMatch(/^[a-f0-9-]{36}$/);

      const other = join(root, 'other');
      git(project, 'worktree', 'add', '-q', '-b', 'sibling', other);
      const wrong = await launch(5, id, other);
      expect(wrong.turn).toMatchObject({ ok: false, dispatched: false, continuity: 'unverified' });
      expect(wrong.calls).toBe(1);
      expect(requests[5]).toEqual([]);
      const live = await launch(1, id);
      expect(live.turn).toMatchObject({ ok: true, sessionId: id, continuity: 'verified', text: 'LIVE_ANSWER' });
      expect(live.states).toEqual([true, false]);

      expect(live.tools).toContain('command');
      expect(live.receipt).toMatchObject({ ok: true, dispatched: true });
      expect(live.stale).toMatchObject({ ok: false, dispatched: false });
      expect(live.calls).toBe(3);
      expect(requests[1][0]).toContain('EXEC_FIRST_ANSWER');
      expect(requests[1][0]).not.toContain('ADDED_PROBE');
      expect(requests[1].at(-1)).toContain('ADDED_PROBE');
      // 0.179.0 cancels the first in-flight response when the revision lands.
      expect(requests[1]).toHaveLength(3);
      expect(live.turn.tokens).toBe(6);
      expect(readFileSync(join(cwd, 'proof.txt'), 'utf8')).toBe('FIRSTLIVE');
      const next = await launch(2, id);
      expect(next.turn).toMatchObject({ ok: true, sessionId: id, continuity: 'verified', text: 'EXEC_NEXT_ANSWER' });
      expect(requests[2][0]).toContain('ADDED_PROBE');
      expect(requests[2][0]).toContain('LIVE_ANSWER');
      expect(readFileSync(join(cwd, 'proof.txt'), 'utf8')).toBe('FIRSTLIVENEXT');
      const limited = await launch(3);
      expect(limited.turn).toMatchObject({ ok: true, continuity: 'new', text: 'READ_ONLY_ANSWER' });
      expect(limited.turn.sessionId).not.toBe(id);
      expect(limited.states).toEqual([true, false]);
      expect(limited.tools).toContain('command');
      expect(requests[3][1]).toContain('Process exited with code 1');
      expect(existsSync(join(cwd, 'forbidden.txt'))).toBe(false);
      const lost = await launch(4, '0197ea63-4dc7-7b61-9480-f1370d996a80');
      expect(lost.turn).toMatchObject({ ok: false, continuity: 'unverified', text: '', dispatched: false });
      expect(lost.calls).toBe(5);
      expect(requests[4]).toEqual([]);
      const cancelled = await launch(6, id);
      expect(cancelled.turn).toEqual({ cancelled: true });
      expect(cancelled.calls).toBe(6);
      expect(cancelled.states).toEqual([true, false]);
      expect(cancelled.stale).toMatchObject({ ok: false, dispatched: false });
      expect(requests[6]).toHaveLength(1);
      expect(readFileSync(join(cwd, 'proof.txt'), 'utf8')).toBe('FIRSTLIVENEXT');
      expect(requests.flat().some((body) => body.includes('TOO_LATE_PROBE'))).toBe(false);
      console.log(
        'requests by stage',
        requests.map((row) => row.length),
        'live tokens',
        live.turn.tokens,
      );
      expect(git(project, 'rev-parse', 'HEAD')).toBe(baseHead);
      expect(git(project, 'status', '--porcelain')).toBe('');
    } finally {
      server.closeAllConnections();
      server.close();
      rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    }
  },
  105000,
);
