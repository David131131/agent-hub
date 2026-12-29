// Optional macOS end-to-end run with a local Responses stub. Read the installed
// client only. Isolate its home, do not forward keys and never call login.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';

function respond(res,index,command,text) {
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
  const send = (type,data) =>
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

export async function prepareCodex(bin, profile, commands, prompts) {
  const home = join(profile, 'codex-test');
  mkdirSync(home);
  const cli = execFileSync('/usr/bin/which', ['codex'], { encoding:'utf8' }).trim();
  assert(cli.startsWith('/') && !cli.includes("'") && !cli.includes('\n') && cli !== bin);
  const env = { HOME: profile, TMPDIR: profile, CODEX_HOME: home, XDG_CONFIG_HOME: profile, PATH: process.env.PATH };
  const version = execFileSync(cli, ['--version'], { encoding:'utf8', env }).trim();
  assert.equal(version, 'codex-cli 0.179.0');

  const answers = ['已添加主题按钮，保留倒计时和任务列表。','已扩大手机上的点击区域。'];
  let count = 0;
  const service = createServer(async (request, response) => {
    try {
      assert(request.method === 'POST' && request.url === '/v1/responses' && !request.headers.authorization);
      const chunks = [];
      let size = 0;
      for await (const part of request) {
        size += part.length;
        assert(size < 12 * 1024 * 1024);
        chunks.push(part);
      }
      const body = Buffer.concat(chunks).toString();
      const stage = Math.floor(count / 2);
      const executed = count % 2 === 1;
      assert(stage < 2 && body.includes(prompts[0]));
      assert.equal(body.includes('"input_image"'), stage === 1);
      if (stage) assert(body.includes(prompts[1]) && body.includes(answers[0]));
      if (executed) assert(body.includes('function_call_output'));
      respond(response, ++count, executed ? undefined : commands[stage], answers[stage]);
    } catch {
      response.writeHead(400).end();
    }
  });
  service.listen(0, '127.0.0.1');
  await once(service, 'listening');
  const base = 'http://127.0.0.1:' + service.address().port + '/v1';
  writeFileSync(join(home, 'config.toml'), [
    'model_provider = "loopback"', 'model = "gpt-5"', 'approval_policy = "never"',
    '[analytics]', 'enabled = false', '[model_providers.loopback]', 'name = "Loopback"',
    'base_url = "' + base + '"', 'wire_api = "responses"', 'requires_openai_auth = false',
    'request_max_retries = 0', 'stream_max_retries = 0',
  ].join('\n'));
  // The wrapper records Hub dispatches without capturing prompts or thread IDs.
  writeFileSync(bin, `#!/bin/sh
set -eu
case "$1" in
  --version) ;;
  login) test "$2" = status; echo 'Logged in with offline fixture'; exit 0;;
  exec)
    test -f index.html
    case " $* " in *" --sandbox workspace-write "*) ;; *) exit 40;; esac
    case " $* " in *" --output-schema "*) exit 41;; esac
    if grep -q 'data-theme-switch' index.html; then
      case " $* " in *" resume "*) ;; *) exit 42;; esac
      case " $* " in *" --image "*) ;; *) exit 43;; esac
      test "$(cat "$AGENT_HUB_HOME/first-dir")" = "$PWD"
      echo with-image >> "$AGENT_HUB_HOME/fake-worker.log"
    else
      case " $* " in *" resume "*|*" --image "*) exit 44;; esac
      printf '%s' "$PWD" > "$AGENT_HUB_HOME/first-dir"
      echo first >> "$AGENT_HUB_HOME/fake-worker.log"
    fi;;
  *) exit 45;;
esac
block=http://127.0.0.1:1
exec /usr/bin/env -i PATH="$PATH" HOME="$HOME" TMPDIR="$HOME" CODEX_HOME="$HOME/codex-test" XDG_CONFIG_HOME="$HOME" LANG=en_US.UTF-8 OPENAI_BASE_URL="${base}" NO_PROXY=127.0.0.1,localhost HTTP_PROXY="$block" HTTPS_PROXY="$block" ALL_PROXY="$block" '${cli}' "$@"
`, {mode:0o700});
  return {
    verify(n, round) {
      assert.equal(count, n * 2);
      assert.equal(round.tokens, 6); // Two mock events of 3, even on native resume.
      console.log(version, 'round', n, 'responses', count, 'continuity', round.continuity);
    },
    close() { service.close(); },
  };
}
