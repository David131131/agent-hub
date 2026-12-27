import type { Hub } from '../../src/core/hub.js';
import { loadConfig } from '../../src/core/config.js';
import { explicitArtwork, imageCandidates, imageIntent } from '../../src/core/imageIntent.js';
import type { LeadImage, TurnTools } from '../../src/core/imageDelegation.js';
import { leadRecipient } from '../../src/core/leadRecipient.js';
import { generateMedia } from '../../src/core/media.js';
import { inputKind, type Asset, type MediaRequest, type Upload } from '../../src/core/mediaTypes.js';
import { checkBudget, usageSettings } from '../../src/core/usageStore.js';
import { providerId, agentMeta, type AgentId } from '../../src/core/registry.js';
import { assertProject } from '../../src/core/projectIdentity.js';
import { requireConnection } from '../../src/core/providerAccess.js';
import { availableAgents } from '../../src/core/router.js';
import { remainingQuota } from '../../src/core/quotaCache.js';
import type { WorkerPolicy } from '../../src/core/permissions.js';
import type { CreativeReceipt, WorkspaceState } from '../src/shared/types.js';
import { tr } from '../src/i18n/index.js';
import { storeAsset } from './workspaces.js';

export function creativeTools(hub: Hub, text: string, media?: MediaRequest, newRequest = true): TurnTools | undefined {
  const files = media?.files.length;
  const local = hub.config.workMode === 'local-only';
  const enabled = newRequest && !local && imageIntent(text);
  if (!files && !enabled) return;
  const ready = availableAgents(hub.statuses);
  const quota = remainingQuota(hub.config);
  const artists = enabled ? imageCandidates(text, hub.config.enabledAgents.filter(id =>
    ready.has(id) && quota[providerId(id)] !== 0 && !!hub.adapters[id])) : [];
  return {
    ...(files && { recipient: hub.lead.activeAgent, shareReferences: media.shareReferences === true && !local }),
    ...(enabled && { artists }),
  };
}

interface ImageWork {
  hub: Hub;
  projectKey: string;
  state: WorkspaceState;
  text: string;
  call: LeadImage;
  media?: MediaRequest;
  policy: WorkerPolicy;
  signal: AbortSignal;
  activity: (label: string, member: AgentId) => void;
}

/** Execute one validated final proposal. No arbitrary tools, API credentials,
 * paths, session IDs, alternate models or retries are accepted from the Lead. */
export async function createLeadImage(work: ImageWork): Promise<{ imageJob: CreativeReceipt; artifact?: Asset }> {
  const { call, hub, projectKey, state, media, policy, signal, text, activity } = work;
  const { agent, prompt } = call;
  const provider = providerId(agent);
  const references: Upload[] = media?.shareReferences ? media.files.filter(f => inputKind(f.name) === 'image') : [];
  const cid = state.conversationId;
  const identity = leadRecipient(hub.config, agent).recipient.fingerprint;
  const verify = () => {
    signal.throwIfAborted();
    assertProject(hub.cwd, projectKey);
    requireConnection(agent);
    const config = loadConfig(hub.cwd);
    if ((provider !== 'codex' && provider !== 'gemini') || state.conversationId !== cid ||
        usageSettings(hub.cwd).mode === 'local-only' || !config.enabledAgents.includes(agent) ||
        !creativeTools(hub, text, media)?.artists?.includes(agent) ||
        leadRecipient(config, agent).recipient.fingerprint !== identity) {
      throw Error('生图成员、权限或项目已变化，未继续生成。');
    }
    checkBudget(hub.cwd);
  };
  const name = agentMeta(agent).name;
  try {
    verify();
    // An inferred request, local preference, or any attached material needs
    // a separate look even when routine project edits are automatically approved.
    const auto = explicitArtwork(text) && policy.mode !== 'ask' &&
      !media?.files.length && hub.config.workMode !== 'local-first';
    if (!auto) {
      activity(tr('等待确认生图委派'), agent);
      const allowed = await policy.approve?.({
        kind: 'worker', agent, material: 'image',
        title: tr('由 {0} 使用原生生图工具生成一张图', name),
        cwd: tr('独立临时目录'),
        detail: [tr('使用该成员额度。不会自动改用计费 API。'),
          references.length ? tr('参考图片') + ' · ' + references.map(f => f.name).join(' · ') : tr('仅发送下列生图描述'),
          prompt].join('\n\n'),
      }, signal);
      signal.throwIfAborted();
      if (!allowed) return { imageJob: { agent, status: 'declined', reason: '没有调用生图成员。' } };
    }
    verify();
    activity(tr('正在生成图片'), agent);
    const output = await generateMedia(prompt, {
      mode: provider === 'codex' ? 'codex-image' : 'gemini-image', agent, files: references,
    }, hub.adapters, signal);
    signal.throwIfAborted();
    assertProject(hub.cwd, projectKey);
    const artifact = storeAsset(state, output.bytes, 'generated-' + Date.now() + '.' + output.ext, 'image', output.source);
    return { imageJob: { agent, status: 'generated' }, artifact };
  } catch (error) {
    signal.throwIfAborted();
    const reason = error instanceof Error && /^(?:生图成员、权限|今日|本日|当天|已达到|预算)/.test(error.message)
      ? error.message.slice(0, 300) : '请检查成员连接、原生生图权限和剩余额度。未自动重试或切换服务。';
    return { imageJob: { agent, status: 'failed', reason } };
  }
}
