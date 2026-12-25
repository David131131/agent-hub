import { tr } from '../../i18n/index.js';
import { CheckCircle2, Ellipsis, Loader2 } from 'lucide-react';
import { agentMeta } from '../../shared/types';
import { Button } from '../ui/Button';
import { AgentDot } from '../ui/Icons';
import { AgentSprite } from '../pixel/AgentSprite';
import { shouldShowMascot, useMascotMode } from '../pixel/registry';
import { ConnectionDialog } from './ConnectionDialog';
import { type ConnectionProps, useConnection } from './useConnection';

export function ConnectionRow(props: ConnectionProps) {
  const c = useConnection(props);
  const { provider, active, disabled, busy, state, label } = c;
  const native = props.configured === undefined;
  const info = agentMeta(provider);
  const mascots = shouldShowMascot(useMascotMode(), false);
  const name = provider === 'gemini' ? 'Gemini' : info.name;
  const title = (active ? tr("关闭") : tr("启用")) + ' ' + name;
  const by = provider === 'gemini' ? 'Google · Antigravity' : provider === 'kimi' ? tr("月之暗面 · 只读") : info.provider;
  const toggle = () => active ? c.show('disable') : c.connect();
  const primary = disabled ? tr("启用") : !state ? tr("连接") : !state.installed ? (label === '需升级' ? tr("升级") : tr("安装"))
    : provider === 'dsh' ? tr("配置密钥") : tr("连接");
  return (
    <div className="min-w-0" id={'connection-' + provider} tabIndex={-1}>
      <div className={'flex items-center gap-3 ' + (native ? 'px-4 py-3 [@media(max-height:740px)]:py-2' : 'py-1')}>
        {native ? <button type="button" aria-label={tr("查看 ") + name + tr(" 连接详情")} disabled={c.blocked}
          className="flex flex-1 min-w-0 items-center gap-3 text-left cursor-pointer rounded-lg" onClick={() => c.show('details')}>
          <span aria-hidden="true" className="w-11 flex justify-center shrink-0">
            {mascots ? <AgentSprite agent={provider} size={42} state={label === '测试通过' ? 'done' : 'idle'}/> : <AgentDot agent={provider}/>}
          </span>
          <span className="min-w-0"><strong className="block text-ink text-sm font-semibold truncate">{name}</strong>
            <span className="block text-xs text-ink-muted truncate mt-0.5">{by}</span>
          </span>
        </button> : <span className="flex-1 text-[13px] text-ink font-medium">{info.connection === 'api' ? (provider === 'compatible' ? info.provider : info.shortName + ' API') : info.shortName}</span>}
        <span role="status" className={'flex items-center gap-1.5 text-xs shrink-0 w-[86px] ' +
          (active && !busy && !label.startsWith('待') ? 'text-ok' : 'text-ink-muted')}>
          {busy ? <Loader2 className="animate-spin" size={13}/> : label === '测试通过' ? <CheckCircle2 size={13}/> :
            <span className="rounded-full size-1.5 bg-current"/>}
          {busy ? busy === 'test' ? tr("测试中") : busy === 'inspect' ? tr("检测中") : busy === 'cancel' ? tr("取消中") : tr("处理中") : tr(label)}
        </span>
        {native && <>
          {active ? <Button size="sm" className="w-[84px]" disabled={c.blocked || !c.allowTest}
            title={props.localOnly ? tr("仅本地模式不测试官方账号") : tr("仅测试该成员，可能消耗额度")}
            onClick={() => { c.select(props.id); c.show('test'); }}>{tr("测试连接")}</Button> :
            <Button size="sm" className="w-[84px]" variant="ghost" disabled={c.blocked} onClick={toggle}>{primary}</Button>}
          <Button variant="ghost" size="sm" className="!px-1.5" aria-label={name + tr(" 更多选项")} disabled={c.blocked}
            onClick={() => c.show('details')}><Ellipsis size={17}/></Button>
        </>}
        {c.available && <button type="button" role="switch" aria-label={title} title={title} aria-checked={active} onClick={toggle}
          disabled={c.blocked} className={'shrink-0 cursor-pointer w-9 h-[21px] rounded-full p-[3px] disabled:opacity-50 focus-visible:outline-offset-2 ' +
            (active ? 'bg-ok' : 'bg-ink-muted/50')}>
          <span className={'block size-[15px] rounded-full bg-white shadow-sm motion-safe:transition-transform ' + (active ? 'translate-x-[15px]' : '')}/>
        </button>}
      </div>
      {c.namedResult && !disabled && <p className="px-4 pb-2 text-xs text-ok" role="status">{agentMeta(c.namedResult).name}{tr(" 测试通过。")}</p>}
      {c.notice && <p className="px-4 pb-2 text-xs text-ink-secondary" role="status">{c.notice}</p>}
      {(c.prompt || c.cancellable) && <ConnectionDialog {...props} controls={c}/>}
    </div>
  );
}
