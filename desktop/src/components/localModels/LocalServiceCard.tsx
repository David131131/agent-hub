import { tr } from '../../i18n/index.js';
import { useEffect, useState } from 'react';
import { Boxes, Cable, HardDrive, Loader2, Power, RefreshCw, Server } from 'lucide-react';
import type { LocalModelsPanelProps, LocalServiceViewState, LocalServiceStatus } from '../../shared/localModels';
import { Button } from '../ui/Button';
import { LocalModelRow } from './LocalModelRow';

const statuses: Record<LocalServiceStatus['status'], string> = {
  get online() { return tr("已连接"); },
  get offline() { return tr("未启动或无法连接"); },
  get timeout() { return tr("连接超时"); },
  get unauthorized() { return tr("需要认证"); },
  get incompatible() { return tr("接口不兼容"); },
  get error() { return tr("连接失败"); },
};

export function LocalServiceCard({
  state,
  controls,
}: {
  state: LocalServiceViewState;
  controls: LocalModelsPanelProps;
}) {
  const { service, status, models, busy, feedback } = state;
  const { provider } = service;
  const ollama = provider === 'ollama';
  const name = ollama ? 'Ollama' : 'LM Studio';
  const port = service.port ?? (ollama ? 11434 : 1234);
  const [draft, setDraft] = useState(String(port));
  useEffect(() => setDraft(String(port)), [port]);
  const valid = /^[1-9]\d{0,4}$/.test(draft) && Number(draft) <= 65535;
  const changed = draft !== String(port);
  const online = status?.status === 'online';
  const selected = controls.selected;
  const matches =
    selected?.service.provider === provider &&
    (selected.service.host ?? '127.0.0.1') === (service.host ?? '127.0.0.1') &&
    (selected.service.port ?? (ollama ? 11434 : 1234)) === port;
  const selectedId = state.selectedModelId ?? (matches ? selected?.modelId : undefined);
  const missing = !!selectedId && online && !busy && !models.some((m) => m.id === selectedId);
  const label =
    busy === 'detect' ? tr("检测中") : busy === 'refresh' ? tr("刷新中") : status ? statuses[status.status] : tr("尚未检测");
  const Icon = ollama ? Boxes : Server;
  const apply = () => {
    if (!busy && valid && changed) controls.onPortChange(provider, Number(draft));
  };
  const waiting = busy === 'detect' || busy === 'refresh';
  return (
    <section aria-label={name} aria-busy={!!busy} className="min-w-0 rounded-2xl surface-card">
      <div className="flex flex-wrap items-center justify-between gap-3 p-4">
        <div className="flex items-center gap-2.5">
          <div className="rounded-xl size-9 shrink-0 grid place-items-center bg-hover text-ink-secondary">
            <Icon size={19} />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h3 className="font-semibold text-[14px]">{name}</h3>
              {status?.version && (
                <span className="text-[11px] text-ink-muted max-w-28 truncate">{status.version}</span>
              )}
            </div>
            <div
              role="status"
              className={
                'flex items-center gap-1.5 mt-0.5 text-xs ' +
                (waiting || !status ? 'text-ink-muted' : online ? 'text-ok' : 'text-warn')
              }
            >
              {waiting ? (
                <Loader2 size={12} className="animate-spin" />
              ) : (
                <span className="size-1.5 rounded-full bg-current" />
              )}
              {label}
              {online && !waiting && status?.latencyMs !== undefined && (
                <span className="text-ink-muted tabular-nums">· {status.latencyMs} ms</span>
              )}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <label className="flex items-center rounded-lg border border-line px-2.5 h-7 text-xs text-ink-muted font-mono focus-within:border-line-strong">
            {service.host === '::1' ? '[::1]' : '127.0.0.1'}
            <span className="mr-1">:</span>
            <input
              aria-label={name + tr(" 端口")}
              inputMode="numeric"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              disabled={!!busy}
              aria-invalid={!valid}
              className="w-[5ch] text-ink bg-transparent outline-none"
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation();
                }
                if (e.key === 'Enter') apply();
                if (e.key === 'Escape') setDraft(String(port));
              }}
            />
          </label>
          {changed ? (
            <>
              <Button type="button" size="sm" variant="primary" disabled={!valid || !!busy} onClick={apply}>
                {tr("应用端口")}
              </Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => setDraft(String(port))}>
                {tr("取消")}
              </Button>
            </>
          ) : (
            <>
              <Button type="button" size="sm" disabled={!!busy} onClick={() => controls.onDetect(provider)}>
                <Cable size={14} />
                {tr("测试连接")}
              </Button>
              <Button type="button" size="sm" disabled={!!busy} onClick={() => controls.onRefresh(provider)}>
                <RefreshCw size={13} className={busy === 'refresh' ? 'animate-spin' : ''} />
                {tr("刷新列表")}
              </Button>
            </>
          )}
        </div>
      </div>
      {!valid && (
        <p role="alert" className="px-4 pb-3 text-xs text-err">
          {tr("请输入 1 到 65535 之间的整数端口。")}
        </p>
      )}
      {feedback && (
        <p role="status" className={'px-4 pb-3 text-xs break-words ' + (feedback.ok ? 'text-ok' : 'text-err')}>
          {feedback.message}
        </p>
      )}
      {missing && (
        <p role="status" className="px-4 pb-3 text-xs text-warn">
          {tr("之前选择的模型已不在列表中，请重新选择。")}
        </p>
      )}
      {online && models.length > 0 ? (
        <div className="border-t border-line">
          <div className="flex items-center justify-between px-4 pt-3 text-xs text-ink-muted">
            <span>
              {models.length}{tr(" 个模型 · ")}{models.filter((m) => m.dispatchAllowed).length}{tr(" 个可选")}
            </span>
            {selectedId && !missing && (
              <span className="max-w-[50%] truncate" title={selectedId}>
                {tr("默认模型 · ")}{selectedId}
              </span>
            )}
          </div>
          <div className="px-2 py-2 space-y-1 max-h-[400px] overflow-y-auto">
            {models.map((m) => (
              <LocalModelRow
                key={m.id}
                state={state}
                controls={controls}
                model={m}
                selected={selectedId === m.id}
                disabled={changed || !!busy}
              />
            ))}
          </div>
        </div>
      ) : (
        <div className="flex items-start gap-2.5 px-4 py-3.5 border-t border-line text-xs leading-5 text-ink-secondary">
          {online ? (
            <HardDrive className="mt-0.5 shrink-0" size={15} />
          ) : (
            <Power className="mt-0.5 shrink-0" size={15} />
          )}
          <p>
            {waiting
              ? tr("正在读取服务信息…")
              : !status
                ? tr("点击「测试连接」检查本机服务。")
                : online
                  ? ollama
                    ? tr("未发现已安装的模型。请在 Ollama 中自行添加模型后刷新列表。")
                    : tr("服务未返回可用模型。请在 LM Studio 中添加或加载模型后刷新列表。")
                  : status.status === 'offline'
                    ? ollama
                      ? tr("打开 Ollama 应用，确认服务已启动，再测试连接。")
                      : tr("打开 LM Studio，在 Developer 页面启动本地服务器，再测试连接。")
                    : status.message || tr("请检查服务和端口后重试。")}
          </p>
        </div>
      )}
    </section>
  );
}
