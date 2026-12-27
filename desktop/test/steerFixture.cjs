// Offline stdio peer for the production renderer → preload → native transport smoke test.
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { join } = require('node:path');
const id = '0197ea63-4dc7-7b61-9480-f1370d996a80';
const turnId = '0197ea63-4dc7-7b61-9480-f1370d996a81';
const cwd = process.cwd();
const emit = (x) => process.stdout.write(JSON.stringify(x) + '\n');
const event = (method, params) => emit({ method, params: { ...params, threadId: id, turnId } });
const thread = { id, cwd };
const turn = { id: turnId, status: 'inProgress' };
require('node:readline')
  .createInterface({ input: process.stdin })
  .on('line', (line) => {
    const request = JSON.parse(line);
    const reply = (result) => emit({ id: request.id, result });
    switch (request.method) {
      case 'initialize':
        reply({ userAgent: 'agent_hub/0.179.0' });
        break;
      case 'initialized':
        break;
      case 'thread/start':
        assert.equal(request.params.cwd, cwd);
        assert.equal(request.params.sandbox, 'workspace-write');
        reply({
          thread,
          cwd,
          model: request.params.model,
          approvalPolicy: 'never',
          sandbox: { type: 'workspaceWrite', networkAccess: false, writableRoots: [] },
        });
        break;
      case 'turn/start':
        assert.equal(request.params.threadId, id);
        fs.appendFileSync(join(process.env.AGENT_HUB_HOME, 'calls'), cwd + '\n');
        event('turn/started', { turn });
        reply({ turn });
        if (fs.existsSync(join(process.env.AGENT_HUB_HOME, 'observe-editor'))) {
          setTimeout(() => fs.writeFileSync('summary.md', '# 工作中的汇总\n'), 500);
        }
        break;
      case 'turn/steer':
        assert.equal(request.params.threadId, id);
        assert.equal(request.params.expectedTurnId, turnId);
        assert.equal(request.params.input[0].text, '加上预算对照表');
        reply({ turnId });
        setTimeout(() => {
          fs.writeFileSync('summary.md', '# 每月收支汇总\n\n预算对照表\n');
          event('thread/tokenUsage/updated', { tokenUsage: { total: { totalTokens: 26 }, last: { totalTokens: 26 } } });
          event('item/completed', { item: { type: 'agentMessage', text: '已添加每月收支汇总说明。' } });
          event('turn/completed', { turn: { id: turnId, status: 'completed' } });
        }, 700);
        break;
      default:
        throw Error('Unexpected request');
    }
  });
