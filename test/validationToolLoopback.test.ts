// Real official CLI and subprocess transport. No provider account, network
// service, screenshot or model invocation. Opt in on a supported machine.
import { execFile, execFileSync } from 'node:child_process';
import { createServer, type ServerResponse } from 'node:http';
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { CodexAdapter } from '../src/core/adapters/codex.js';
import { ConfigSchema } from '../src/core/config.js';
import { codexWorkOptions } from '../src/core/workSessions/native/codex.js';
import { openPageTool, supportsPageTool } from '../src/core/validation916/mcp.js';
import { tempDir } from './helpers.js';

const enabled = process.env.AGENT_HUB_TEST_CODEX_LOOPBACK === '1' && process.platform === 'darwin';
function respond(res: ServerResponse, i: number, namespace?: string) {
  const item = namespace
    ? { type: 'function_call', id: 'fc_' + i, call_id: 'call_' + i, namespace, name: 'validate_page', arguments: '{}' }
    : {
        type: 'message',
        id: 'msg_' + i,
        role: 'assistant',
        status: 'completed',
        content: [{ type: 'output_text', text: 'done' }],
      };
  const id = 'resp_' + i;
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
  const send = (type: string, fields: object) =>
    res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...fields }) + '\n\n');
  send('response.created', { response: { id, status: 'in_progress', output: [] } });
  send('response.output_item.added', {
    item: { ...item, ...(namespace ? { arguments: '' } : { status: 'in_progress', content: [] }) },
  });
  if (!namespace) send('response.output_text.delta', { delta: 'done' });
  send('response.output_item.done', { item });
  send('response.completed', {
    response: {
      id,
      status: 'completed',
      output: [item],
      usage: { input_tokens: 3, output_tokens: 1, total_tokens: 4 },
    },
  });
  res.end();
}

it.skipIf(!enabled)(
  'isolates a one-process page tool, preserving existing MCP, native UUID and user config',
  async () => {
    const root = realpathSync(tempDir('ah-page-cli-'));
    const cwd = join(root, 'work'),
      home = join(root, 'cli');
    const requests: { input: string; tools: string; namespace?: string }[] = [];
    const server = createServer(async (req, res) => {
      if (req.method !== 'POST' || req.url !== '/v1/responses' || req.headers.authorization)
        return void res.writeHead(403).end();
      let body = '';
      for await (const b of req) body += b;
      const { input, tools } = JSON.parse(body);
      const namespace = tools.find((t: { name: string }) => /^mcp__hub_/.test(t.name))?.name;
      requests.push({ input: JSON.stringify(input), tools: JSON.stringify(tools), namespace });
      respond(res, requests.length, requests.length === 1 ? namespace : undefined);
    });
    const ac = new AbortController();
    const seen: string[] = [];
    try {
      mkdirSync(home);
      mkdirSync(cwd);
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const addr = server.address();
      if (!addr || typeof addr === 'string') throw Error();
      const base = 'http://127.0.0.1:' + addr.port + '/v1',
        blocked = 'http://127.0.0.1:1';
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
      const file = join(home, 'config.toml');
      // Stand-in for an existing unrelated MCP server.
      const stub =
        'require("node:readline").createInterface({input:process.stdin}).on("line",line=>{' +
        'const m=JSON.parse(line);if(m.id==null)return;const result=m.method==="initialize"?' +
        '{protocolVersion:"2025-06-18",capabilities:{tools:{}},serverInfo:{name:"fixture",version:"1"}}:' +
        'm.method==="tools/list"?{tools:[{name:"original",description:"other",inputSchema:{type:"object",properties:{}}}]}:{};' +
        'console.log(JSON.stringify({jsonrpc:"2.0",id:m.id,result}))})';
      const helper = join(root, 'stub.cjs');
      writeFileSync(helper, stub);
      const config = [
        'model_provider="loopback"',
        'approval_policy="never"',
        '[analytics]',
        'enabled=false',
        '[model_providers.loopback]',
        'name="Loopback"',
        'base_url="' + base + '"',
        'wire_api="responses"',
        'requires_openai_auth=false',
        'request_max_retries=0',
        'stream_max_retries=0',
        '[mcp_servers.previous]',
        'command=' + JSON.stringify(process.execPath),
        'args=' + JSON.stringify([helper]),
      ].join('\n');
      writeFileSync(file, config);
      execFileSync('git', ['init', '-q'], { cwd, env });
      const version = execFileSync('codex', ['--version'], {
        cwd,
        env,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim();
      expect(supportsPageTool('codex', version)).toBe(true);
      const adapter = new CodexAdapter({ ...ConfigSchema.parse({}).agents.codex, model: 'gpt-5' });
      const api = await openPageTool(cwd, ac.signal, async (a) => {
        seen.push(a);
        return 'page receipt 731';
      });
      const turn = async (resumeId?: string) => {
        const opts = codexWorkOptions({ cwd, mode: 'worker', workerAccess: 'auto', resumeId, signal: ac.signal });
        const args = adapter.buildArgs('test', resumeId ? opts : api.bind(opts), { lastMessage: join(root, 'answer') });
        expect(args[args.indexOf('--sandbox') + 1]).toBe('workspace-write');
        const child = promisify(execFile)('codex', args, { cwd, env, timeout: 25_000, encoding: 'utf8' });
        child.child.stdin?.end();
        const { stdout } = await child;
        return stdout
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line));
      };
      const first = await turn();
      ac.abort();
      await api.close();
      const id = first.find((e) => e.type === 'thread.started')?.thread_id;
      expect(id).toBeTruthy();
      expect(requests[0].namespace).toBeTruthy();
      expect(seen).toEqual(['check']);
      expect(requests[1]?.input).toContain('page receipt 731');
      expect(requests[0].tools).not.toContain('agent-hub-page-');
      const second = await turn(id);
      expect(second.find((e) => e.type === 'thread.started')?.thread_id).toBe(id);
      expect(requests[2].namespace).toBeUndefined();
      expect(requests.every((r) => r.tools.includes('mcp__previous'))).toBe(true);
      expect(readFileSync(file, 'utf8')).toBe(config);
      console.log('page tool declaration, serialized tools delta', requests[0].tools.length - requests[2].tools.length);
    } finally {
      ac.abort();
      server.closeAllConnections();
      server.close();
      rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    }
  },
  65_000,
);
