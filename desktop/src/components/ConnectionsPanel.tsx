import { tr } from '../i18n/index.js';
import { ConnectionRow } from './accountControls/ConnectionRow';
import { paused } from './accountControls/model';
import type { AgentSnapshot, HubConfig } from '../shared/types';
import { useEffect, useRef, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import type { HubClient } from '../shared/client';
import type { ConnectionSettings } from '../shared/connections';
import type { LocalProviderId, LocalServiceViewState, LocalModelRef } from '../shared/localModels';
import { agentDisplay as agentMeta } from '../shared/routing';
import { CLOUD_ENDPOINTS, CLOUD_IDS, type ApiProvider, type AgentId, type CloudId } from '../shared/types';
import { AgentSprite } from './pixel/AgentSprite';
import { shouldShowMascot, useMascotMode } from './pixel/registry';
import { AgentDot } from './ui/Icons';
import { Button } from './ui/Button';
import { useUsage } from './UsageControls';
import { verifiedTarget } from '../shared/setup';
import { LocalModelsPanel } from './localModels';

type Props = {
  dir?: string;
  statuses?: AgentSnapshot[];
  config?: HubConfig;
  client: HubClient;
  onRefresh: () => Promise<void>;
  onVerified: (id: AgentId) => void;
  onInvalidate: (id: AgentId) => void;
};
const services = ['ollama', 'lmstudio'] as const;
const message = (err: unknown) => (err instanceof Error ? err.message : tr("无法读取连接设置。"));

export function ConnectionsPanel({ kind, ...props }: Props & { kind: 'local' | 'api' | 'cloud' }) {
  const [settings, set] = useState<ConnectionSettings>();
  const [provider, select] = useState<CloudId>('qwen');
  const mascots = shouldShowMascot(useMascotMode(), false);
  const [busy, wait] = useState(false);
  const [error, say] = useState('');
  useEffect(() => {
    let current = true;
    props.client
      .getConnections()
      .then((data) => {
        if (current) set(data);
      })
      .catch((err) => {
        if (current) say(message(err));
      });
    return () => {
      current = false;
    };
  }, [props.client]);
  if (!settings)
    return (
      <p role="status" className="text-sm text-ink-muted">
        {error || tr("读取本机设置…")}
      </p>
    );
  if (kind === 'local') return <Local {...props} settings={settings} />;
  const id = kind === 'cloud' ? provider : 'compatible';
  return (
    <div className="space-y-4">
      {kind === 'cloud' && (
        <fieldset aria-label={tr("云端服务商")} disabled={busy} className="grid grid-cols-5 gap-2">
          {CLOUD_IDS.map((item) => {
            const saved = settings.providers[item];
            return (
              <button
                key={item}
                id={'connection-tab-' + item}
                type="button"
                aria-label={agentMeta(item).shortName}
                aria-pressed={provider === item}
                onClick={() => select(item)}
                className={
                  'min-w-0 px-2 py-3 rounded-xl cursor-pointer transition-colors [@media(max-height:740px)]:py-1.5 ' +
                  (provider === item ? 'surface-card text-ink' : 'hover:bg-hover text-ink-secondary')
                }
              >
                {mascots && (
                  <span className="flex justify-center mb-2" aria-hidden="true">
                    <AgentSprite agent={item} size={40} />
                  </span>
                )}
                <span className="flex justify-center items-center gap-1.5 font-semibold text-sm">
                  {(!mascots || provider === item) && <AgentDot agent={item} size="sm" />}
                  {agentMeta(item).shortName}
                </span>
                <span className="block mt-1 text-[11px] truncate text-ink-muted" title={saved?.model}>
                  {paused(item, props.statuses ?? []) ? tr("已关闭") : saved ? tr("已保存 · ") + saved.model : agentMeta(item).provider}
                </span>
              </button>
            );
          })}
        </fieldset>
      )}
      <Api key={id} {...props} id={id} settings={settings} update={set} busy={busy} wait={wait} />
      {kind === 'cloud' && (id === 'qwen' || id === 'glm') && (
        <p className="text-xs leading-5 text-ink-muted px-1">
          {tr("已在电脑上加载 ")}{agentMeta(id).shortName}{tr(" 模型？到「本地模型」连接 Ollama 或 LM Studio，无需填写云端密钥。")}
        </p>
      )}
    </div>
  );
}

function Local({ client, settings, statuses = [], config, onVerified, onInvalidate, onRefresh }: Props & { settings: ConnectionSettings }) {
  const [states, update] = useState<LocalServiceViewState[]>(() =>
    services.map((provider) => ({
      service: { provider, port: settings[provider].port },
      selectedModelId: settings[provider].model,
      models: [],
    })),
  );
  const seq = useRef({ ollama: 0, lmstudio: 0 });
  const pending = useRef(new Set<LocalProviderId>());
  const tested = useRef({ ollama: new Set<string>(), lmstudio: new Set<string>() });
  const disabled = services.filter(id => paused(id, statuses));
  const previous = useRef(disabled);
  useEffect(() => {
    for (const id of disabled) {
      if (previous.current.includes(id)) continue;
      tested.current[id].clear();
      cancel(id);
      patch(id, { busy: undefined, testingModelId: undefined, feedback: undefined, status: undefined, models: [] });
    }
    previous.current = disabled;
  }, [statuses]);
  function patch(id: LocalProviderId, value: Partial<LocalServiceViewState>) {
    update((all) => all.map((s) => (s.service.provider === id ? { ...s, ...value } : s)));
  }
  function cancel(id: LocalProviderId) {
    ++seq.current[id];
    if (pending.current.delete(id)) void client.localAction({ type: 'cancel', provider: id }).catch(() => {});
  }
  useEffect(
    () => () => {
      services.forEach(cancel);
    },
    [client],
  );
  async function request(provider: LocalProviderId, kind: 'detect' | 'refresh' | 'test' | 'select', model?: string) {
    if (disabled.includes(provider)) return;
    const state = states.find((s) => s.service.provider === provider)!;
    const port = state.service.port ?? settings[provider].port;
    const ticket = ++seq.current[provider];
    const identity = JSON.stringify([provider, port, model]);
    if (kind === 'test') tested.current[provider].delete(identity);
    if (kind === 'select' || (kind === 'test' && state.selectedModelId === model)) onInvalidate(provider);
    pending.current.add(provider);
    patch(provider, {
      busy: kind === 'select' ? 'refresh' : kind,
      testingModelId: kind === 'test' ? model : undefined,
      feedback: undefined,
    });
    try {
      const reply = await client.localAction(
        kind === 'select' || kind === 'test'
          ? { type: kind, provider, port, model: model! }
          : { type: 'scan', provider, port },
      );
      if (seq.current[provider] !== ticket) return;
      patch(provider, {
        ...(kind === 'test' ? {} : { models: reply.models, status: reply.status }),
        feedback: reply.feedback,
      });
      if (!model || !reply.feedback?.ok) return;
      if (kind === 'test') tested.current[provider].add(identity);
      if (kind === 'select') {
        patch(provider, { selectedModelId: model });
        await onRefresh();
      }
      if (!disabled.includes(provider) && seq.current[provider] === ticket && tested.current[provider].has(identity) && (kind === 'select' || state.selectedModelId === model)) onVerified(provider);
    } catch (err) {
      if (seq.current[provider] === ticket) patch(provider, { feedback: { ok: false, message: message(err) } });
    } finally {
      if (seq.current[provider] === ticket) {
        pending.current.delete(provider);
        patch(provider, { busy: undefined, testingModelId: undefined });
      }
    }
  }
  const run = (kind: 'test' | 'select') => (ref: LocalModelRef) =>
    void request(ref.service.provider, kind, ref.modelId);
  return (
    <>
    {client.connectionAction && <div className="surface-card rounded-xl px-4 py-2 divide-y divide-line">
      {states.map(state => <ConnectionRow key={state.service.provider} id={state.service.provider} client={client}
        config={config} statuses={statuses} configured={!!state.selectedModelId} locked={!!state.busy}
        refresh={onRefresh} invalidate={onInvalidate} verify={onVerified}/> )}
      <p className="pt-2 text-xs text-ink-muted">{tr("关闭连接会保留端口和默认模型，不退出本机应用。启用后可检查服务和选择模型。")}</p>
    </div>}
    <LocalModelsPanel
      services={states.filter(s => !disabled.includes(s.service.provider))}
      onDetect={(id) => void request(id, 'detect')}
      onRefresh={(id) => void request(id, 'refresh')}
      onSelect={run('select')}
      onTestModel={run('test')}
      onCancelTest={(id) => {
        cancel(id);
        patch(id, { busy: undefined, testingModelId: undefined, feedback: { ok: false, message: tr("测试已取消。") } });
      }}
      onPortChange={(id, port) => {
        cancel(id);
        patch(id, {
          service: { provider: id, port },
          models: [],
          selectedModelId: undefined,
          status: undefined,
          busy: undefined,
          feedback: undefined,
          testingModelId: undefined,
        });
      }}
    />
    </>
  );
}

function Api({
  client,
  statuses = [],
  config,
  dir,
  id,
  settings,
  update,
  onVerified,
  onInvalidate,
  onRefresh,
  busy,
  wait,
}: Props & {
  id: ApiProvider;
  settings: ConnectionSettings;
  update: (next: ConnectionSettings) => void;
  busy: boolean;
  wait: (value: boolean) => void;
}) {
  const localOnly = useUsage()?.settings.mode === 'local-only';
  const disabled = paused(id, statuses);
  const epoch = useRef(0);
  const [changing, setChanging] = useState(false);
  const custom = id === 'compatible';
  const saved = custom ? settings.api : settings.providers[id];
  const endpoints = custom ? undefined : CLOUD_ENDPOINTS[id];
  const name = agentMeta(id).shortName;
  const [url, address] = useState(saved?.url ?? endpoints?.[0].url ?? '');
  const [model, choose] = useState(saved?.model ?? '');
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const [key, secret] = useState('');
  const [feedback, say] = useState('');
  useEffect(() => {
    ++epoch.current;
    say('');
  }, [disabled, localOnly]);
  const current = saved && url === saved.url && model === saved.model && !key;
  async function handle(action: 'test' | 'save' | 'remove') {
    if (busy || changing || (action === 'test' && (disabled || localOnly || !current))) return;
    const request = epoch.current;
    wait(true);
    onInvalidate(id);
    secret('');
    say('');
    try {
      if (action === 'test') {
        const state = await client.testAgent!(id, dir);
        if (!mounted.current || request !== epoch.current || state.disabled) return;
        if (saved && verifiedTarget(state, id, saved.model)) {
          onVerified(id);
          say(tr("测试成功。可在项目团队中启用 ") + name + '。');
        } else {
          say(state.auth === 'ok' ? tr("测试结果与已保存的模型不符，请重新检测。") : tr("测试失败，请检查密钥、模型和网络。"));
        }
      } else {
        const next = await client.saveApi(
          action === 'remove'
            ? custom
              ? null
              : { provider: id, remove: true }
            : { url, model, key, ...(custom ? {} : { provider: id }) },
        );
        const entry = custom ? next.api : next.providers[id];
        update(next);
        address(entry?.url ?? endpoints?.[0].url ?? '');
        choose(entry?.model ?? '');
        say(entry ? tr("已保存到本机。测试成功后，请在项目团队中启用。") : tr("已移除连接和密钥。"));
        await onRefresh();
      }
    } catch (err) {
      say(message(err));
    } finally {
      wait(false);
    }
  }
  const input =
    'block w-full text-sm bg-canvas px-3 py-2 mt-1.5 rounded-lg border border-line focus:outline-none focus:border-line-strong text-ink';
  return (
    <section className="surface-card rounded-2xl p-5 text-ink space-y-5 [@media(max-height:740px)]:p-3 [@media(max-height:740px)]:space-y-3">
      <header>
        <ConnectionRow id={id} client={client} statuses={statuses} config={config} onBusy={setChanging}
          configured={!!saved} locked={busy} refresh={onRefresh} verify={onVerified} invalidate={onInvalidate}/>
        <p className="mt-1 text-xs text-ink-muted">
          {tr("用于对话、规划、评审和总结。请选择支持 Chat Completions 的模型，测试和调用可能单独计费。")}
        </p>
      </header>
      <form
        autoComplete="off"
        onSubmit={(ev) => {
          ev.preventDefault();
          void handle('save');
        }}
      >
        <fieldset
          disabled={busy || changing}
          className="grid grid-cols-2 gap-4 text-xs text-ink-secondary [@media(max-height:740px)]:gap-3"
        >
          {endpoints ? (
            <div className="col-span-2">
              <label>
                {tr("服务区域")}
                <select
                  className={input}
                  value={url}
                  onChange={(e) => {
                    address(e.target.value);
                    secret('');
                    choose(e.target.value === saved?.url ? saved.model : '');
                    say('');
                  }}
                >
                  {endpoints.map((endpoint) => (
                    <option key={endpoint.url} value={endpoint.url}>
                      {endpoint.label}
                    </option>
                  ))}
                </select>
              </label>
              <p className="mt-1.5 break-all font-mono text-[11px] text-ink-muted">{url}</p>
            </div>
          ) : (
            <label className="col-span-2">
              {tr("服务地址")}
              <input
                className={input}
                type="url"
                required
                maxLength={1024}
                placeholder="https://api.example.com/v1"
                value={url}
                onChange={(e) => address(e.target.value)}
              />
            </label>
          )}
          <label>
            {id === 'doubao' ? tr("模型 ID 或接入点 ID") : tr("模型 ID")}
            <input
              className={input}
              required
              maxLength={200}
              placeholder={id === 'doubao' ? tr("填入方舟控制台中的 ID") : tr("服务商提供的模型名称")}
              value={model}
              onChange={(e) => choose(e.target.value)}
            />
          </label>
          <label>
            {tr("API 密钥")}
            <input
              className={input}
              type="password"
              autoComplete="off"
              maxLength={4096}
              required
              placeholder={saved ? tr("已保存，修改时需重新输入") : tr("输入密钥")}
              value={key}
              onChange={(e) => secret(e.target.value)}
            />
          </label>
          <div className="col-span-2 flex items-start gap-2 text-xs text-ink-muted leading-5">
            <ShieldCheck size={16} className="mt-0.5 shrink-0" />
            {tr("关闭连接会保留本机加密保存的密钥。启用后，项目上下文会发送至所选服务。")}
            {!custom && tr("请使用该区域的标准 API 密钥。")}
          </div>
          <div className="col-span-2 flex items-center gap-2 flex-wrap">
            <Button
              type="submit"
              variant={current ? 'secondary' : 'primary'}
              disabled={!key.trim() || !url.trim() || !model.trim()}
            >
              {tr("保存连接")}
            </Button>
            {client.testAgent && saved && (
              <Button
                type="button"
                variant={current ? 'primary' : 'secondary'}
                disabled={!current || localOnly || disabled}
                title={disabled ? tr("请先启用连接") : localOnly ? tr("仅本地模式不测试云端接口") : undefined}
                onClick={() => void handle('test')}
              >
                {tr("测试已保存的连接")}
              </Button>
            )}
            {saved && (
              <Button type="button" variant="ghost" className="ml-auto" onClick={() => void handle('remove')}>
                {tr("移除连接")}
              </Button>
            )}
          </div>
        </fieldset>
      </form>
      {(busy || feedback) && (
        <p role="status" className="text-sm text-ink-secondary">
          {busy ? tr("处理中…") : feedback}
        </p>
      )}
    </section>
  );
}
