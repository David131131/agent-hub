import { useEffect, useRef, useState } from 'react';
import { KeyRound, ShieldCheck } from 'lucide-react';
import type { HubClient } from '../shared/client';
import type { ConnectionSettings } from '../shared/connections';
import type { LocalProviderId, LocalServiceViewState, LocalModelRef } from '../shared/localModels';
import { Button } from './ui/Button';
import { useUsage } from './UsageControls';
import { LocalModelsPanel } from './localModels';

type Props = { client: HubClient; onRefresh: () => Promise<void>; onVerified: () => void };
const services = ['ollama', 'lmstudio'] as const;
const message = (err: unknown) => (err instanceof Error ? err.message : '无法读取连接设置。');

export function ConnectionsPanel({ kind, ...props }: Props & { kind: 'local' | 'api' }) {
  const [settings, set] = useState<ConnectionSettings>();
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
        {error || '读取本机设置…'}
      </p>
    );
  return kind === 'local' ? <Local {...props} settings={settings} /> : <Api {...props} settings={settings} />;
}

function Local({ client, settings, onVerified, onRefresh }: Props & { settings: ConnectionSettings }) {
  const [states, update] = useState<LocalServiceViewState[]>(() =>
    services.map((provider) => ({
      service: { provider, port: settings[provider].port },
      selectedModelId: settings[provider].model,
      models: [],
    })),
  );
  const seq = useRef({ ollama: 0, lmstudio: 0 });
  const pending = useRef(new Set<LocalProviderId>());
  const tested = useRef(new Set<string>());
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
    const state = states.find((s) => s.service.provider === provider)!;
    const port = state.service.port ?? settings[provider].port;
    const ticket = ++seq.current[provider];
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
      const identity = JSON.stringify([provider, port, model]);
      if (kind === 'test') tested.current.add(identity);
      if (kind === 'select') {
        patch(provider, { selectedModelId: model });
        await onRefresh();
      }
      if (tested.current.has(identity) && (kind === 'select' || state.selectedModelId === model)) onVerified();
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
    <LocalModelsPanel
      services={states}
      onDetect={(id) => void request(id, 'detect')}
      onRefresh={(id) => void request(id, 'refresh')}
      onSelect={run('select')}
      onTestModel={run('test')}
      onCancelTest={(id) => {
        cancel(id);
        patch(id, { busy: undefined, testingModelId: undefined, feedback: { ok: false, message: '测试已取消。' } });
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
  );
}

function Api({ client, settings, onVerified, onRefresh }: Props & { settings: ConnectionSettings }) {
  const localOnly = useUsage()?.settings.mode === 'local-only';
  const [saved, set] = useState(settings.api);
  const [url, address] = useState(saved?.url ?? '');
  const [model, choose] = useState(saved?.model ?? '');
  const [key, secret] = useState('');
  const [busy, wait] = useState(false);
  const [feedback, say] = useState('');
  const current = saved && url === saved.url && model === saved.model && !key;
  async function handle(action: 'test' | 'save' | 'remove') {
    if (busy) return;
    wait(true);
    secret('');
    say('');
    try {
      if (action === 'test') {
        const state = await client.testAgent!('compatible');
        if (state.auth === 'ok') onVerified();
        say(state.auth === 'ok' ? '测试成功。可在项目团队中启用自定义 API。' : state.detail || '测试失败。');
      } else {
        const next = await client.saveApi(action === 'remove' ? null : { url, model, key });
        set(next.api);
        address(next.api?.url ?? '');
        choose(next.api?.model ?? '');
        say(next.api ? '已保存到本机。测试成功后，请在项目团队中启用。' : '已移除连接和密钥。');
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
    <section className="surface-card rounded-2xl p-5 text-ink space-y-5">
      <header className="flex gap-3">
        <KeyRound className="mt-1 text-ink-muted" size={18} />
        <div>
          <h3 className="font-semibold text-[15px]">OpenAI 兼容接口</h3>
          <p className="mt-1 text-xs text-ink-muted">
            支持 Chat Completions，用于对话、规划、评审和总结。测试与正式调用均可能产生费用。
          </p>
        </div>
      </header>
      <form
        autoComplete="off"
        onSubmit={(ev) => {
          ev.preventDefault();
          void handle('save');
        }}
      >
        <fieldset disabled={busy} className="grid grid-cols-2 gap-4 text-xs text-ink-secondary">
          <label className="col-span-2">
            服务地址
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
          <label>
            模型 ID
            <input
              className={input}
              required
              maxLength={200}
              placeholder="服务商提供的模型名称"
              value={model}
              onChange={(e) => choose(e.target.value)}
            />
          </label>
          <label>
            API 密钥
            <input
              className={input}
              type="password"
              autoComplete="off"
              maxLength={4096}
              required
              placeholder={saved ? '已保存，修改时需重新输入' : '输入密钥'}
              value={key}
              onChange={(e) => secret(e.target.value)}
            />
          </label>
          <div className="col-span-2 flex items-start gap-2 text-xs text-ink-muted leading-5">
            <ShieldCheck size={16} className="mt-0.5 shrink-0" />
            密钥由系统加密保存在本机。启用后，项目上下文会发送至所填服务。请确认你信任该地址。
          </div>
          <div className="col-span-2 flex items-center gap-2 flex-wrap">
            <Button
              type="submit"
              variant={current ? 'secondary' : 'primary'}
              disabled={!key.trim() || !url.trim() || !model.trim()}
            >
              保存连接
            </Button>
            {client.testAgent && saved && (
              <Button
                type="button"
                variant={current ? 'primary' : 'secondary'}
                disabled={!current || localOnly}
                title={localOnly ? '仅本地模式不测试云端接口' : undefined}
                onClick={() => void handle('test')}
              >
                测试已保存的连接
              </Button>
            )}
            {saved && (
              <Button type="button" variant="ghost" className="ml-auto" onClick={() => void handle('remove')}>
                移除连接
              </Button>
            )}
          </div>
        </fieldset>
      </form>
      {(busy || feedback) && (
        <p role="status" className="text-sm text-ink-secondary">
          {busy ? '处理中…' : feedback}
        </p>
      )}
    </section>
  );
}
