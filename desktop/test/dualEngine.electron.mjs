// Run after desktop:build. Production IPC, real Git and isolated project, simulated Ollama and native dialog choices.
import { app, dialog } from 'electron';
import { isolatedDesktop } from './isolatedDesktop.mjs';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import assert from 'node:assert/strict';

const { data } = isolatedDesktop({ review: false });
const model = 'independent-fixture:8b';
const metadata = {
  '/api/tags': { models: [{ name: model, size: 1234, digest: 'a'.repeat(64), details: { format: 'gguf' } }] },
  '/api/show': {
    model_info: { 'general.architecture': 'fixture' },
    capabilities: ['completion', 'tools'],
    streaming: false,
  },
  '/api/ps': { models: [] },
};
const task = {
  id: 'write',
  title: '写入示例',
  instructions: '建立 demo.txt，并将 first 改为 second',
  type: 'general',
  agent: 'ollama',
  acceptance: '文件显示 second',
  dependsOn: [],
};
const turns = [];
const tool = (name, args) => ({
  role: 'assistant',
  content: '',
  tool_calls: [{ function: { name, arguments: args } }],
});
const text = (content) => ({ role: 'assistant', content });
function answer(body) {
  const msg = body.messages.at(-1);
  if (!body.tools?.length)
    return text(JSON.stringify({ reply: '计划就绪', plan: { goal: '测试', summary: '写入示例', tasks: [task] } }));
  if (body.tools[0].function.name === 'hub_probe') {
    return msg.role === 'tool'
      ? text(JSON.parse(msg.content).receipt)
      : tool('hub_probe', { nonce: msg.content.match(/nonce "([^"]+)"/)[1] });
  }
  const outputs = body.messages.filter((m) => m.role === 'tool').map((m) => m.content);
  if (!outputs.length) return tool('create_file', { path: 'demo.txt', content: 'first' });
  if (outputs.length === 1) return tool('read_file', { path: 'demo.txt' });
  if (outputs.length === 2 && outputs[1].includes('first'))
    return tool('edit_file', { path: 'demo.txt', oldText: 'first', newText: 'second' });
  if (outputs.length === 3) return tool('git_status', {});
  return text('修改完成。');
}
const server = createServer(async (req, res) => {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  if (metadata[req.url]) return res.end(JSON.stringify(metadata[req.url]));
  if (req.url !== '/api/chat') return res.writeHead(404).end();
  const body = JSON.parse(raw);
  turns.push(body);
  res.end(JSON.stringify({ message: answer(body), done: true, prompt_eval_count: 5, eval_count: 3 }));
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
app.on('quit', () => {
  server.close();
  server.closeAllConnections();
});
writeFileSync(join(data, 'connections.json'), JSON.stringify({ ollama: { model, port: server.address().port } }));
const timer = setTimeout(() => {
  console.error('dual engine smoke timed out');
  app.exit(1);
}, 75000);
app.once('browser-window-created', (_, win) => {
  const run = (source) => win.webContents.executeJavaScript(source);
  const call = (method, ...args) =>
    run(
      'agentHub.' + method + '(' + args.map((a) => (a === undefined ? 'undefined' : JSON.stringify(a))).join(',') + ')',
    );
  win.webContents.once('did-finish-load', async () => {
    let dir;
    try {
      win.show();
      for (let i = 0; i < 100 && !(await run('!!document.querySelector("#setup-title")')); i++) await wait(60);
      const sample = await call(
        'createProject',
        { name: 'local-worker', initGit: true },
        { enabledAgents: ['ollama'], lead: 'ollama' },
      );
      dir = sample.path;
      let opened = await call('openProject', dir);
      assert.equal(opened.config.engines.ollama.kind, 'candidate');
      await call('saveUsage', dir, { mode: 'local-only', dailyLimit: 20 });
      let allow = false;
      const approvals = [];
      dialog.showMessageBox = async (_owner, opts) => {
        approvals.push(opts.message);
        if (opts.buttons[1]?.includes('验证并启用')) return { response: allow ? 1 : 0 };
        if (opts.message.includes('Hub 工具') || opts.message.includes('执行这次任务')) return { response: 1 };
        if (
          ['确认执行与验收', '确认采纳本次改动？', '确认撤销本次改动？', '允许在本机运行这项检查？'].includes(
            opts.message,
          )
        )
          return { response: opts.message.startsWith('允许') ? 1 : 0 };
        throw Error('unexpected dialog ' + opts.message);
      };
      await assert.rejects(call('setHubEngine', dir, 'ollama', true), /取消/);
      assert.equal(turns.length, 0);
      allow = true;
      const updated = await call('setHubEngine', dir, 'ollama', true);
      assert.equal(updated.engines.ollama.kind, 'hub');
      assert.equal(turns.length, 2);
      assert.ok(turns.every((t) => !JSON.stringify(t).includes(dir)));
      console.log('PASS native denial, two metered fixture probes, project-scoped grant');
      await call('setPermissionMode', dir, 'ask');
      opened = await call('openProject', dir);
      await call('chat', dir, '写入示例', undefined, opened.workspace.conversationId);
      const current = () => call('getOpenWorkspaces').then((rows) => rows.find((s) => s.path === dir));
      const proposal = (await current()).messages.find((m) => m.plan);
      assert.ok(proposal, 'missing proposal');
      await call('executePlan', dir, proposal.id);
      const [record] = await call('listRuns', dir);
      const history = await call('getRunDetail', record.runId);
      assert.equal(history.result.delivery.outcome, 'pending', JSON.stringify(history.result.tasks));
      assert.equal(approvals.filter((m) => m.includes('Hub 工具')).length, 4);
      const file = join(dir, 'demo.txt');
      assert.equal(existsSync(file), false);
      const diff = await call('changeList', record.runId);
      await call('decideReview', record.runId, diff.head, 'accept');
      assert.equal(readFileSync(file, 'utf8'), 'second');
      await call('decideReview', record.runId, diff.head, 'undo');
      assert.equal(existsSync(file), false);
      const report = await call('getUsage', dir);
      assert.equal(report.records.filter((r) => r.kind === 'task').length, 5);
      assert.equal(report.today, turns.length);
      assert.equal(
        report.records.reduce((n, r) => n + r.tokens, 0),
        8 * turns.length,
      );
      console.log('PASS local-only plan, 4 approved tools, 5 metered turns, delivery, accept and undo');
      const revoked = await call('setHubEngine', dir, 'ollama', false);
      assert.equal(revoked.engines.ollama.kind, 'candidate');
      assert.equal(revoked.effective.hubWorkers, undefined);
      console.log('PASS revocation removes execution access');
      clearTimeout(timer);
      app.exit(0);
    } catch (e) {
      console.error(
        e,
        'turns',
        turns.map((t) => t.tools?.length),
      );
      if (dir)
        console.error(
          (await call('getOpenWorkspaces'))
            .find((s) => s.path === dir)
            ?.messages.slice(-2)
            .map((m) => [m.type, m.text?.slice(-240)]),
        );
      app.exit(1);
    }
  });
});
await import('../dist-electron/main.mjs');
