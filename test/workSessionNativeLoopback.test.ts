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
import { expect, it } from 'vitest';
import { tempDir } from './helpers.js';

const enabled = process.env.AGENT_HUB_TEST_CODEX_LOOPBACK === '1' && process.platform === 'darwin';
const file = (path: string) => JSON.stringify(pathToFileURL(resolve('src/core', path)).href);
const program = [
  'import {runNativeTurn} from ' + file('workSessions/native/index.ts'),
  'import {ConfigSchema} from ' + file('config.ts'),
  'import {CodexAdapter} from ' + file('adapters/codex.ts'),
  'import {meteredAdapters,usageReport} from ' + file('usageStore.ts'),
  'import {runWorker} from ' + file('permissions.ts'),
  `
 const [project,prompt,resumeId]=process.argv.slice(1);
 const cwd=process.cwd();
 const cfg=ConfigSchema.parse({}).agents.codex;
 const workerSandbox=prompt==='READ_ONLY_PROBE'?'read-only':'workspace-write';
 const cli=new CodexAdapter({...cfg,workerSandbox,model:'gpt-5',effort:'medium'});
 const adapter=meteredAdapters(project,{codex:cli}).codex;
 const bound={...adapter,run:(text,options)=>runNativeTurn({adapter,member:'codex',requestId:prompt,prompt:text,options})};
 const tools=[];
 const turn=await runWorker({mode:'auto'},bound,{title:'fixture',detail:'fixture'},prompt,{
  cwd,signal:new AbortController().signal,resumeId:resumeId||undefined,
  usageTag:{kind:'task',taskId:prompt},timeoutMs:15000,onOutput:(_,__,tool)=>tools.push(tool)
 });
 console.log(JSON.stringify({turn,tools,calls:(await usageReport(project)).today}));
 `,
].join('\n');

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
  'resumes on the same candidate across fresh hosts, narrows sandbox and refuses a lost thread',
  async () => {
    const root = realpathSync(tempDir('ah-work-cli-'));
    const project = join(root, 'original'),
      cwd = join(root, 'candidate'),
      home = join(root, 'codex-home');
    const stages = [
      ['FIRST_PROBE', 'printf FIRST > proof.txt', 'FIRST_ANSWER'],
      ['FOLLOW_PROBE', 'printf SECOND >> proof.txt', 'FOLLOW_ANSWER'],
      ['READ_ONLY_PROBE', 'printf DENIED > forbidden.txt', 'READ_ONLY_ANSWER'],
      ['LOST_PROBE', '', 'LOST_ANSWER'],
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
      respond(res, stage * 10 + n, n === 1 ? command : undefined, text);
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
      async function launch(index: number, sessionId = '') {
        stage = index;
        const { stdout } = await promisify(execFile)(
          process.execPath,
          [
            '--import',
            pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href,
            '--input-type=module',
            '-e',
            program,
            project,
            stages[index][0],
            sessionId,
          ],
          { cwd, env, timeout: 23000, encoding: 'utf8' },
        );
        return JSON.parse(stdout);
      }
      const first = await launch(0);
      expect(first.turn).toMatchObject({ ok: true, continuity: 'new', text: 'FIRST_ANSWER' });
      expect(first.tools).toContain('command');
      expect(first.calls).toBe(1);
      expect(readFileSync(join(cwd, 'proof.txt'), 'utf8')).toBe('FIRST');
      git(cwd, 'add', 'proof.txt');
      git(cwd, 'commit', '-qm', 'first change');
      const id = first.turn.sessionId;
      expect(id).toMatch(/^[a-f0-9-]{36}$/);
      const next = await launch(1, id);
      expect(next.turn).toMatchObject({ ok: true, sessionId: id, continuity: 'verified', text: 'FOLLOW_ANSWER' });
      expect(next.calls).toBe(2);
      expect(requests[1][0].includes('FIRST_PROBE') && requests[1][0].includes('FIRST_ANSWER')).toBe(true);
      expect(readFileSync(join(cwd, 'proof.txt'), 'utf8')).toBe('FIRSTSECOND');
      const limited = await launch(2, id);
      expect(limited.turn).toMatchObject({ ok: true, sessionId: id, continuity: 'verified' });
      expect(limited.calls).toBe(3);
      expect(limited.tools).toContain('command');
      expect(requests[2][1].includes('Process exited with code 1')).toBe(true);
      expect(existsSync(join(cwd, 'forbidden.txt'))).toBe(false);
      const lost = await launch(3, '0197ea63-4dc7-7b61-9480-f1370d996a80');
      expect(lost.turn).toMatchObject({ ok: false, continuity: 'unverified', text: '' });
      expect(lost.turn.sessionId).toBeUndefined();
      expect(requests.map((row) => row.length)).toEqual([2, 2, 2, 0]);
      console.log('CLI attempts counted after missing ID', lost.calls);
      expect(git(project, 'rev-parse', 'HEAD')).toBe(baseHead);
      expect(git(project, 'status', '--porcelain')).toBe('');
    } finally {
      server.closeAllConnections();
      server.close();
      rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    }
  },
  70000,
);
