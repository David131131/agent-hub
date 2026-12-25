import { tr } from '../../i18n/index.js';
import { Check, CircleHelp, Cloud, Loader2, Monitor, Network, Play } from 'lucide-react';
import type { LocalModelInfo, LocalModelsPanelProps, LocalServiceViewState } from '../../shared/localModels';
import { Button } from '../ui/Button';

const sources = {
  local: ['本机', Monitor],
  cloud: ['云端', Cloud],
  remote: ['其他设备', Network],
  unknown: ['来源未知', CircleHelp],
} as const;
const features = {
  get text() { return tr("对话"); },
  get streaming() { return tr("流式"); },
  get vision() { return tr("图片理解"); },
  get structuredOutput() { return tr("结构化输出"); },
  get toolCalling() { return tr("工具调用"); },
} as const;
const support = { get supported() { return tr("支持"); }, get unsupported() { return tr("不支持"); }, get unknown() { return tr("待确认"); } };
function size(n: number) {
  const unit = n >= 1e9 ? 'GB' : n >= 1e6 ? 'MB' : 'KB';
  return Number((n / (unit === 'GB' ? 1e9 : unit === 'MB' ? 1e6 : 1e3)).toFixed(2)) + ' ' + unit;
}

export function LocalModelRow({
  model,
  selected,
  controls,
  state,
  disabled,
}: {
  model: LocalModelInfo;
  selected: boolean;
  controls: LocalModelsPanelProps;
  state: LocalServiceViewState;
  disabled: boolean;
}) {
  const { service } = state;
  const ref = { service, modelId: model.id };
  const [source, Icon] = sources[model.source];
  const testing = state.busy === 'test' && state.testingModelId === model.id;
  const blocked = !model.dispatchAllowed || model.source !== 'local' || model.availability !== 'available';
  const caps = model.capabilities;
  const keys = Object.keys(features) as (keyof typeof features)[];
  const available = keys.filter((key) => caps[key] === 'supported');
  const tooltip = keys.map((key) => features[key] + ' · ' + support[caps[key]]).join('\n');
  const context = caps.contextLength;
  const info = [
    model.parameterSize,
    model.quantization,
    model.sizeBytes ? size(model.sizeBytes) : tr("大小未知"),
    typeof context === 'number' ? context.toLocaleString('en-US') + ' tokens' : tr("上下文未知"),
  ];
  return (
    <div className={'flex items-center gap-2 p-2.5 rounded-xl min-w-0 ' + (selected ? 'bg-active' : 'hover:bg-hover')}>
      <button
        type="button"
        disabled={disabled || blocked}
        aria-label={tr("选择 ") + model.id}
        aria-pressed={selected}
        title={model.id + '\n' + tooltip}
        onClick={() => controls.onSelect(ref)}
        className="flex flex-1 min-w-0 items-start gap-3 text-left rounded-lg cursor-pointer disabled:cursor-default focus-visible:outline-2 focus-visible:outline-offset-2"
      >
        <span
          className={
            'grid place-items-center size-4 shrink-0 mt-0.5 rounded-full border ' +
            (selected ? 'bg-accent text-accent-ink border-transparent' : 'border-line-strong')
          }
        >
          {selected && <Check size={11} strokeWidth={3} />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex gap-2 items-center">
            <span className="truncate font-medium text-[13px]">{model.name}</span>
            <span
              className={
                'inline-flex items-center gap-1 shrink-0 text-[11px] ' +
                (model.source === 'local' ? 'text-ink-muted' : 'text-warn')
              }
            >
              <Icon size={12} />
              {tr(source)}
            </span>
            {model.loaded === true && <span className="text-[11px] text-ok shrink-0">{tr("已加载")}</span>}
          </span>
          <span className="block text-xs text-ink-muted my-1 break-words tabular-nums">
            {info.filter(Boolean).join(' · ')}
          </span>
          <span className="flex flex-wrap items-center gap-1.5 text-[11px] text-ink-secondary">
            {available.map((key) => (
              <span key={key} className="bg-hover px-1.5 py-0.5 rounded">
                {features[key]}
              </span>
            ))}
            {keys.some((k) => caps[k] === 'unknown') && (
              <span className="inline-flex items-center gap-1 text-ink-muted" title={tooltip}>
                <CircleHelp size={12} />
                {available.length ? tr("部分能力待确认") : tr("能力待确认")}
              </span>
            )}
          </span>
          {blocked && (
            <span className="block mt-1 text-xs leading-5 text-warn">{model.blockedReason || tr("当前不可用")}</span>
          )}
        </span>
      </button>
      {testing && controls.onCancelTest ? (
        <Button size="sm" type="button" onClick={() => controls.onCancelTest?.(service.provider)}>
          <Loader2 size={13} className="animate-spin" />
          {tr("取消测试")}
        </Button>
      ) : (
        <Button
          variant="ghost"
          size="sm"
          type="button"
          className="shrink-0"
          disabled={disabled || blocked}
          aria-label={tr("测试 ") + model.id}
          onClick={() => controls.onTestModel(ref)}
        >
          {testing ? <Loader2 size={13} className="animate-spin" /> : <Play size={12} />} {testing ? tr("测试中") : tr("测试")}
        </Button>
      )}
    </div>
  );
}
