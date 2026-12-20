import { createHash } from 'node:crypto';
import type { HubConfig } from './config.js';
import { apiCredentials, localChoice } from './connections.js';
import { DSH_MODELS, isApiProvider, modelSettings, providerId, type AgentId } from './registry.js';

// Resolve the same member overrides and account defaults used by the adapters.
// Only the model, a public service label and an opaque identity leave this file.
export function leadRecipient(config: HubConfig, agent: AgentId) {
  const provider = providerId(agent);
  const choice = modelSettings(config.agents, agent);
  let model = choice.model || undefined;
  let service: string | undefined;
  let destination: unknown;
  if (provider === 'ollama' || provider === 'lmstudio') {
    const local = localChoice(provider);
    model ??= local.model;
    service = '127.0.0.1:' + local.port;
    destination = service;
  } else if (isApiProvider(provider)) {
    const api = apiCredentials(provider);
    model ??= api?.model;
    service = api && new URL(api.url).host;
    destination = api?.url;
  } else {
    // Match GeminiAdapter.buildArgs and DshAdapter's effort-only patch.
    if (provider === 'gemini' && model && choice.effort && /^(none|low|medium|high|xhigh|max)$/i.test(choice.effort))
      model = model.replace(/-(none|low|medium|high|xhigh|max)$/i, '-' + choice.effort.toLowerCase());
    if (provider === 'dsh' && !model && choice.effort) model = DSH_MODELS[0].id;
    const settings = config.agents[provider];
    destination = [settings.bin, 'extraArgs' in settings ? settings.extraArgs : undefined, choice.effort];
  }
  const fingerprint = createHash('sha256').update(JSON.stringify([agent, model, destination])).digest('hex');
  return { recipient: { model, fingerprint }, service };
}
