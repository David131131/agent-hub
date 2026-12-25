// Optional macOS test. Real Codex, local synthetic responses, no user home or login.
// Each question restarts the host. Only the topic's private meter survives.
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { copyFileSync, existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { tempDir } from './helpers.js';
import type { CodexMeter } from '../src/core/workSessions/native/codexUsage.js';
import { supportsConsultationResume } from '../src/core/consultations/index.js';

const run = promisify(execFile);
const file = (name: string) => JSON.stringify(pathToFileURL(resolve('src/core', name + '.ts')).href);
const program = [
  'import {ConfigSchema} from ' + file('config'),
  'import {CodexAdapter} from ' + file('adapters/codex'),
  'import {runConsultation} from ' + file('consultations/index'),
  'import {meteredAdapters,usageReport} from ' + file('usageStore'),
  `
  const [text,serialized,image]=process.argv.slice(1);
  const meter=JSON.parse(serialized) ?? undefined;
  const cwd=process.cwd();
  const cli=new CodexAdapter({...ConfigSchema.parse({}).agents.codex,model:'gpt-5',effort:'medium',
      workerSandbox:'danger-full-access',extraArgs:['--invalid-worker-option']});
  const adapter=meteredAdapters(cwd,{codex:cli}).codex;
  const answer=await runConsultation({
    cwd,adapter,agent:'codex',topicId:'fixture',text,codexMeter:meter,resumeId:meter?.thread,
    history:meter && !meter.thread ? [] : [{role:'user',text:'HISTORY_CANARY'}],
    images:image?[image]:undefined,timeoutMs:18000,signal:new AbortController().signal,
  });
  const {today,records}=await usageReport(cwd);
  console.log(JSON.stringify({answer,meter,today,records}));
  `,
].join('\n');

function respond(res: ServerResponse, n: number, command?: string) {
  const id = 'response_' + n,
    text = 'FIXED_REPLY_' + n;
  const item = command
    ? {
        type: 'function_call',
        id: 'fc_' + n,
        call_id: 'call_' + n,
        name: 'exec_command',
        arguments: JSON.stringify({ cmd: command, login: false }),
      }
    : {
        type: 'message',
        id: 'msg_' + n,
        role: 'assistant',
        status: 'completed',
        content: [{ type: 'output_text', text }],
      };
  const usage = {
    input_tokens: n * 100,
    input_tokens_details: { cached_tokens: n * 30 },
    output_tokens: n * 8,
    output_tokens_details: { reasoning_tokens: n },
    total_tokens: n * 108,
  };
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
  const send = (type: string, fields: object) =>
    res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...fields }) + '\n\n');
  send('response.created', { response: { id, status: 'in_progress', output: [] } });
  send('response.output_item.added', {
    item: { ...item, ...(command ? { arguments: '' } : { status: 'in_progress', content: [] }) },
  });
  if (!command) send('response.output_text.delta', { delta: text });
  send('response.output_item.done', { item });
  send('response.completed', { response: { id, status: 'completed', output: [item], usage } });
  res.end();
}

it.runIf(process.platform === 'darwin' && process.env.AGENT_HUB_TEST_CODEX_LOOPBACK === '1')(
  'restarts a metered consultation with an image, keeps local reads, denies writes and never retries a lost ID',
  async () => {
    const root = realpathSync(tempDir('hub-consult-loopback-'));
    const home = join(root, 'cli'),
      cwd = join(root, 'project'),
      tmp = join(root, 'tmp'),
      image = join(root, 'pixel.png');
    const requests: string[] = [];
    const server = createServer(async (req, res) => {
      if (req.method !== 'POST' || req.url !== '/v1/responses' || req.headers.authorization) {
        res.writeHead(403).end();
        return;
      }
      let body = '';
      for await (const data of req) body += data;
      const n = requests.push(body);
      if (n > 5) return void res.writeHead(400).end();
      respond(res, n, n === 3 ? 'cat note.txt; printf BAD > forbidden.txt' : undefined);
    });
    try {
      for (const path of [cwd, home, tmp]) mkdirSync(path);
      writeFileSync(join(cwd, 'note.txt'), 'READ_TOOL_PROOF');
      copyFileSync(resolve('desktop/public/mascots/codex-idle.png'), image);
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const addr = server.address();
      if (!addr || typeof addr === 'string') throw Error('No loopback endpoint');
      const base = 'http://127.0.0.1:' + addr.port + '/v1',
        blocked = 'http://127.0.0.1:1';
      const env = {
        PATH: process.env.PATH,
        HOME: root,
        CODEX_HOME: home,
        AGENT_HUB_HOME: join(root, 'hub'),
        TMPDIR: tmp,
        XDG_CONFIG_HOME: root,
        LANG: 'en_US.UTF-8',
        OPENAI_BASE_URL: base,
        NO_PROXY: '127.0.0.1,localhost',
        ALL_PROXY: blocked,
        HTTPS_PROXY: blocked,
        HTTP_PROXY: blocked,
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
      const version = (await run('codex', ['--version'], { cwd, env, timeout: 5000 })).stdout.trim();
      expect(supportsConsultationResume('codex', version), version).toBe(true);
      async function send(prompt: string, meter?: CodexMeter, attachment = '') {
        const args = [
          '--import',
          pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href,
          '--input-type=module',
          '-e',
          program,
          prompt,
          JSON.stringify(meter ?? null),
          attachment,
        ];
        return JSON.parse((await run(process.execPath, args, { env, cwd, timeout: 24000 })).stdout);
      }
      const first = await send('ASK_ONE', { version });
      expect(first.answer).toMatchObject({ ok: true, tokens: 108, text: 'FIXED_REPLY_1' });
      const id = first.answer.sessionId;
      expect(id).toMatch(/^[a-f0-9-]{36}$/);
      expect(first.meter).toMatchObject({ thread: id, total: { tokens: 108 } });
      const second = await send('ASK_TWO', first.meter, image);
      expect(second.answer).toMatchObject({ ok: true, sessionId: id, text: 'FIXED_REPLY_2', tokens: 216 });
      expect(second.meter.total.tokens).toBe(324);
      expect(second.records[1]).toMatchObject({
        continuation: 'native',
        tokens: 216,
        contextChars: { summary: 0, attachments: 1 },
      });
      expect(requests[1].includes('ASK_ONE'), 'ASK_ONE').toBe(true);
      expect(requests[1].includes('FIXED_REPLY_1'), 'FIXED_REPLY_1').toBe(true);
      expect(requests[1].includes('input_image'), 'input_image').toBe(true);
      expect(requests[1].includes('HISTORY_CANARY'), 'HISTORY_CANARY').toBe(false);
      const third = await send('ASK_TOOLS', second.meter);
      expect(third.answer).toMatchObject({ ok: true, sessionId: id, text: 'FIXED_REPLY_4', tokens: 756 });
      expect(third.meter.total.tokens).toBe(1080);
      expect(requests[3].includes('READ_TOOL_PROOF'), 'READ_TOOL_PROOF').toBe(true);
      expect(requests[3].includes('Process exited with code 1'), 'Process exited with code 1').toBe(true);
      expect(existsSync(join(cwd, 'forbidden.txt'))).toBe(false);
      const history = await send('HISTORY_MODE');
      expect(history.answer).toMatchObject({ ok: true, tokens: 540 });
      expect(history.answer.sessionId).toBeUndefined();
      expect(requests[4].includes('HISTORY_CANARY'), 'HISTORY_CANARY').toBe(true);
      expect(requests[4].includes('ASK_ONE'), 'ASK_ONE').toBe(false);
      const lost = await send('LOST_ID', { version, thread: randomUUID() });
      expect(lost.answer).toMatchObject({ ok: false, text: '' });
      expect(lost.answer.sessionId).toBeUndefined();
      expect(lost.answer.error).toContain('原生会话');
      expect(lost.today).toBe(5);
      expect(requests).toHaveLength(5);
      console.log(
        version,
        'verified cumulative totals',
        first.meter.total.tokens,
        second.meter.total.tokens,
        third.meter.total.tokens,
        'ledger',
        lost.records.map((r: { tokens?: number }) => r.tokens),
      );
    } finally {
      server.closeAllConnections();
      server.close();
      rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    }
  },
  90000,
);
