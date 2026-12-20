import { it, expect } from 'vitest';
import { codexEvents } from '../src/core/adapters/usage.js';
import { toolActivity } from '../src/core/journal.js';

it('carries command, edit and tool events in structured form through split Codex JSONL without leaking arguments', () => {
  const steps: string[] = [];
  const chunks: string[] = [];
  const stream = codexEvents((chunk, _source, tool) => {
    chunks.push(chunk);
    const step = toolActivity('', tool);
    if (step) steps.push(step);
  });
  for (const type of ['command_execution', 'file_change', 'mcp_tool_call']) {
    const line = JSON.stringify({ type: 'item.started', item: { id: type, type, arguments: 'never-expose-this' } });
    stream.push(line.slice(0, 12), 'stdout');
    stream.push(line.slice(12) + '\n', 'stdout');
    stream.push(line.replace('item.started', 'item.completed') + '\n', 'stdout');
  }
  stream.finish();
  expect(steps).toEqual(['执行命令', '编辑文件', '调用工具']);
  expect(chunks.join('')).not.toContain('never-expose-this');
  expect(toolActivity('Claude · 写入文件')).toBeUndefined();
  expect(toolActivity('Codex · 调用工具')).toBeUndefined();
});
