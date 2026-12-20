import { randomUUID } from 'node:crypto';
import { loadConfig } from '../config.js';
import { assertProject, projectKey } from '../projectIdentity.js';
import type { AgentId } from '../registry.js';
import { checkBudget, meterTurn, usageSettings } from '../usageStore.js';
import { engineTarget, recordVerifiedEngine, type EngineTarget } from './grants.js';
import type { Turn, ToolDefinition, ToolMessage } from './protocol.js';

const probe: ToolDefinition = {
  name: 'hub_probe',
  description: 'Return a verification receipt from the provided nonce. Has no side effects.',
  parameters: {
    type: 'object',
    properties: { nonce: { type: 'string' } },
    required: ['nonce'],
    additionalProperties: false,
  },
};

export function checkTarget(dir: string, key: string, expected: EngineTarget, requireGrant: boolean) {
  assertProject(dir, key);
  const config = loadConfig(dir);
  const current = engineTarget(config, expected.agent);
  if (current.identity !== expected.identity || (requireGrant && !config.hubWorkers?.includes(current.agent)))
    throw Error('项目成员、模型、授权或连接已改变，请重新验证。');
  if (current.provider === 'compatible' && usageSettings(dir).mode === 'local-only')
    throw Error('仅本地模式禁止向外部服务发送信息。');
}

// A model claiming it can use tools is not enough. Both the typed call and
// consuming the matching result must work before real files become available.
export async function verifyEngine(
  dir: string,
  agent: AgentId,
  confirm: (target: EngineTarget) => Promise<boolean>,
  transport: (target: EngineTarget) => Turn,
  assertCurrent: () => void,
  signal?: AbortSignal,
) {
  const key = projectKey(dir);
  const target = engineTarget(loadConfig(dir), agent);
  const validate = () => {
    signal?.throwIfAborted();
    assertCurrent();
    checkTarget(dir, key, target, false);
  };
  validate();
  checkBudget(dir, 2);
  if (!(await confirm(target))) throw Error('已取消，未启用 Hub 工具。');
  validate();
  checkBudget(dir, 2);
  const turn = transport(target);
  const stop = AbortSignal.any([AbortSignal.timeout(60000), ...(signal ? [signal] : [])]);
  const invoke = (messages: ToolMessage[]) => {
    validate();
    return meterTurn(dir, agent, { kind: 'tool-test' }, stop, () =>
      turn({ messages, tools: [probe], signal: stop, timeoutMs: 30000 }),
    );
  };
  const nonce = randomUUID();
  const receipt = randomUUID();
  const messages: ToolMessage[] = [
    {
      role: 'user',
      content:
        'Call hub_probe exactly once with nonce "' +
        nonce +
        '". When it returns, reply only with its receipt value, without quotes.',
    },
  ];
  const first = await invoke(messages);
  const call = first.calls?.[0];
  if (
    !first.ok ||
    first.calls?.length !== 1 ||
    !call?.id ||
    call.name !== probe.name ||
    !call.arguments ||
    typeof call.arguments !== 'object' ||
    Array.isArray(call.arguments) ||
    Object.keys(call.arguments).length !== 1 ||
    !Object.hasOwn(call.arguments, 'nonce') ||
    (call.arguments as { nonce: unknown }).nonce !== nonce
  )
    throw Error('模型未正确调用验证工具，保留只读能力。');
  const second = await invoke([
    ...messages,
    { role: 'assistant', content: first.text, calls: [call] },
    { role: 'tool', name: probe.name, id: call.id, content: JSON.stringify({ receipt }) },
  ]);
  if (!second.ok || second.calls?.length || second.text.trim() !== receipt)
    throw Error('模型未能处理工具返回值，保留只读能力。');
  stop.throwIfAborted();
  validate();
  recordVerifiedEngine(dir, key, target);
}
