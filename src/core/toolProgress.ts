import type { AgentRunOptions } from './types.js';

// Only these fixed labels can enter the activity log. Tool arguments, paths and
// model output stay out of this event, including for unrecognized MCP tools.
const labels = {
  read: '读取文件',
  searchCode: '搜索代码',
  search: '搜索内容',
  find: '查找文件',
  write: '写入文件',
  modify: '修改文件',
  gitStatus: '查看 Git 状态',
  gitDiff: '查看文件差异',
  runTest: '运行测试',
  typecheck: '检查类型',
  build: '构建项目',
  command: '执行命令',
  edit: '编辑文件',
  call: '调用工具',
  fetch: '读取网页',
  web: '搜索资料',
  plan: '更新计划',
  tool: '使用工具',
} as const;

export type ToolAction = keyof typeof labels;
export function activityLabel(action: ToolAction) {
  return Object.hasOwn(labels, action) ? labels[action] : undefined;
}
export function reportTool(send: AgentRunOptions['onOutput'], name: string, action: ToolAction) {
  send?.(name + ' · ' + labels[action] + '\n', 'stdout', action);
}
