// Drive the real renderer, preload and IPC against the disposable startup project.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { dialog } from 'electron';

export async function checkDelivery({ run, until, open, record, dir }) {
  // The summary message is published after the first pending-review event.
  await until(
    "(async()=>(await agentHub.getOpenWorkspaces()).some(s=>s.activity==='idle' && s.path===" +
      JSON.stringify(dir) +
      '))()',
  );
  const prior = (await open()).workspace;
  const { runId } = record;
  const query = JSON.stringify({ dir, runId, conversationId: prior.conversationId });
  const pending = await run('agentHub.listArtifacts(' + query + ')');
  assert.equal(pending.conversationId, prior.conversationId);
  assert.equal(record.conversationId, prior.conversationId);
  assert.equal(pending.delivery.outcome, 'pending');
  assert.ok(pending.durationMs >= 0);
  const file = pending.items.find((row) => row.source === 'candidate' && row.name === 'bridge.txt');
  assert.ok(file);
  assert.match((await run('agentHub.getArtifact(' + JSON.stringify(file) + ')')).body, /bridge fixture/);
  const other = await run(
    'agentHub.listArtifacts(' + JSON.stringify({ dir, runId, conversationId: 'another-chat' }) + ')',
  );
  assert.equal(other.conversationId, prior.conversationId);
  assert.equal(other.items[0].revision, file.revision);
  await until("document.querySelector('[data-inspector] button[aria-label=全部成果与历史]')");
  await run("document.querySelector('[data-inspector] button[aria-label=全部成果与历史]').click()");
  await until('document.querySelector(\'button[data-file="bridge.txt"]\')');
  assert.equal(await run("document.querySelector('select[aria-label=历史版本]').value"), runId);
  await run("button('继续修改').click()");
  await until("document.querySelector('textarea[aria-label=修改要求]')");
  assert.equal(await run("document.querySelector('input[name=attachItem]').checked"), false);
  await run(`(()=>{
    const t=document.querySelector('textarea[aria-label=修改要求]');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,'补充使用说明');
    t.dispatchEvent(new Event('input',{bubbles:true}));
    document.querySelector('input[name=attachItem]').click();
  })()`);
  await until("button('添加到对话') && !button('添加到对话').disabled");
  await run("button('添加到对话').click()");
  await until(
    "document.querySelector('textarea')?.value.includes('补充使用说明') && document.querySelector('button[title^=移除][title$=txt]')",
  );
  const text = await run("document.querySelector('textarea').value");
  assert.ok(text.includes(runId) && text.includes('候选') && text.includes('当前项目'));
  const after = (await open()).workspace;
  assert.equal(after.conversationId, prior.conversationId);
  assert.equal(after.messages.length, prior.messages.length);
  assert.equal(after.activity, 'idle');
  console.log('PASS real candidate, historical conversation, explicit attachment, unsent draft');
}

export async function checkSnapshot({ run, record, dir }) {
  const { runId } = record;
  const query = JSON.stringify({ dir, runId });
  const list = () => run('agentHub.artifactSnapshots(' + JSON.stringify(dir) + ')');
  const snapshots = await list();
  assert.equal(snapshots.length, 1);
  for (const action of ['pin', 'unpin']) {
    await run('agentHub.manageSnapshot(' + [dir, runId, action].map((a) => JSON.stringify(a)).join(',') + ')');
    assert.equal(!!(await list())[0].pinned, action === 'pin');
  }
  const saved = await run('agentHub.listArtifacts(' + query + ')');
  const item = saved.items.find((i) => i.source === 'snapshot' && i.name === 'bridge.txt');
  assert.equal(saved.delivery.outcome, 'reverted');
  assert.ok(item);
  const body = await run('agentHub.getArtifact(' + JSON.stringify(item) + ')');
  assert.match(body.body, /bridge fixture/);
  const dest = join(dirname(dir), 'saved.txt');
  const save = dialog.showSaveDialog;
  try {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: dest });
    assert.equal(
      await run('agentHub.exportArtifacts(' + JSON.stringify({ dir, runId, format: 'file', items: [item] }) + ')'),
      true,
    );
    assert.equal(readFileSync(dest, 'utf8'), 'bridge fixture\n');
    const md = join(dirname(dir), 'report.md');
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: md });
    assert.equal(
      await run('agentHub.exportArtifacts(' + JSON.stringify({ dir, runId, format: 'report', items: [] }) + ')'),
      true,
    );
    const report = readFileSync(md, 'utf8');
    assert.ok(report.includes('bridge.txt') && report.includes(runId) && report.includes('已回滚'));
  } finally {
    dialog.showSaveDialog = save;
  }
  console.log('PASS snapshot pin, unpin, immutable preview and export after undo');
}
