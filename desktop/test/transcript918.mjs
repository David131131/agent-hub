// Simulate a discussion with a read-only, offline CLI that never starts a model.
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { serialize } from 'node:v8';
import assert from 'node:assert/strict';
export const localAnswer = `#!/bin/sh
case "$1" in
  --version) echo 'codex-cli 0.179.0' ;;
  login) echo 'Logged in with fixture' ;;
  usage|models|app-server) exit 1 ;;
  exec)
    case " $* " in *" --sandbox read-only "*) ;; *) exit 43 ;; esac
    tally="$(dirname "$0")/turns"
    echo 1 >> "$tally"
    n="$(wc -l < "$tally" | tr -d ' ')"
    while [ "$#" -gt 1 ]; do
      if [ "$1" = "-o" ]; then
        printf '{"reply":"synthesized-answer-%s"}\\n' "$n" > "$2"
        exit 0
      fi
      shift
    done
    exit 44 ;;
  *) exit 1 ;;
esac
`;
export async function measureLog({ call, wc, js, places, lag, write, data }) {
  const { dir } = places[0];
  const id = JSON.stringify(dir);
  const state = () =>
    js(`agentHub.getOpenWorkspaces(${id}).then(rows=>{const w=rows.find(w=>w.path===${id});
    return {id:w.conversationId,count:w.messages.length,last:w.messages.at(-1).content.slice(0,60)}})`);
  const initial = await state();
  assert.equal(initial.count, 10040);
  const send = wc.send;
  const channels = new Set(['hub:workspace', 'hub:progress', 'hub:transcript']);
  let buffer = [],
    dropNext = false;
  wc.send = function (channel, ...args) {
    if (channels.has(channel)) {
      const ev = args[0];
      if ((ev.state || ev).path === dir) {
        const messages = ev.state?.messages || ev.tail;
        buffer.push({ channel, event: ev, rows: messages?.length || 0 });
        if (dropNext && messages?.at(-1)?.role === 'user') {
          dropNext = false;
          return;
        }
      }
    }
    return send.call(this, channel, ...args);
  };
  try {
    for (let i = 1; i <= 8; i++) {
      buffer = [];
      dropNext = i === 7;
      const question = '第' + i + '次讨论，请说明原则，无需操作项目。';
      const answer = 'synthesized-answer-' + i;
      lag();
      const duration = await js(`(async()=>{
        const t=performance.now();
        await agentHub.chat(${id},${JSON.stringify(question)},undefined,${JSON.stringify(initial.id)});
        while(!document.body.innerText.includes('${answer}')){
          if(performance.now()-t>12000)throw Error('missing local answer '+${i}+' '+document.body.innerText.slice(-300));
          await new Promise(res=>setTimeout(res,8));
        }
        await new Promise(res=>requestAnimationFrame(()=>res()));
        return performance.now()-t
      })()`);
      const value = +duration.toFixed(2);
      const delay = lag();
      const bytes = buffer.reduce((sum, v) => sum + serialize(v.event).length, 0);
      const current = await state();
      assert.equal(current.id, initial.id);
      assert.equal(current.count, initial.count + i * 2);
      assert(current.last.includes(answer));
      assert(!dropNext);
      assert(buffer.length);
      assert.equal(
        readFileSync(join(dirname(data), 'turns'), 'utf8')
          .trim()
          .split('\n').length,
        i,
      );
      write({
        metric: 'turn',
        row: i,
        value,
        lag: delay,
        count: current.count,
        packets: buffer.length,
        messages: buffer.reduce((sum, v) => sum + v.rows, 0),
        bytes,
        deltas: buffer.filter((v) => v.channel === 'hub:transcript').length,
        missing: i === 7,
      });
    }
    assert(
      await js(
        "document.body.innerText.includes('第7次讨论') && document.body.innerText.includes('synthesized-answer-7')",
      ),
    );
  } finally {
    wc.send = send;
  }
}
