import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { ChevronRight, Loader2, X } from 'lucide-react';
import { agentMeta, modelSettings, providerId, type AgentId } from '../../shared/types';
import { Button } from '../ui/Button';
import { roles, safeMessage } from './model';
import type { ConnectionProps, Controls } from './useConnection';

export function ConnectionDialog({ controls: c, config, id, localOnly }: ConnectionProps & { controls: Controls }) {
  const ref = useRef<HTMLDialogElement>(null);
  const key = useRef<HTMLInputElement>(null);
  const name = agentMeta(c.provider).name;
  const role = roles(c.provider, config);
  const model = config && modelSettings(config.agents, c.target).model;
  const targets = config?.enabledAgents.filter(agent => providerId(agent) === c.provider) ?? [];
  if (!targets.includes(id)) targets.unshift(id);
  const dsh = c.provider === 'dsh';
  const guide = c.provider === 'gemini' && c.available;
  const close = () => c.cancellable ? void c.act('cancel') : c.show(undefined);
  const test = () => { c.select(id); c.show('test'); };
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  useEffect(() => {
    if (c.prompt === 'dshKey') key.current?.focus();
    else ref.current?.querySelector<HTMLElement>('h3')?.focus();
  }, [c.prompt]);

  const cancel = <Button onClick={close} variant="ghost">取消</Button>;
  const footer = 'flex flex-wrap items-center justify-end gap-2 pt-2';
  const box = 'rounded-xl bg-hover text-ink-secondary px-3 py-2.5 text-xs leading-5';
  const version = c.state?.version?.match(/^v?\d+(?:\.\d+){1,3}\b/)?.[0];
  return createPortal(
    <dialog ref={ref} onCancel={e => { e.preventDefault(); close(); }} onKeyDown={e => e.stopPropagation()}
      aria-label={name + ' 连接操作'} className="app-no-drag fixed m-auto w-[435px] max-w-[94vw] max-h-[90vh] overflow-auto rounded-2xl bg-surface text-ink border border-line shadow-2xl backdrop:bg-black/30 backdrop:backdrop-blur-sm">
      <div className="p-5 space-y-3 text-[13px] text-ink-secondary leading-relaxed">
        <header className="flex items-center justify-between">
          <span className="font-medium">{name}</span>
          <Button variant="ghost" size="sm" aria-label="关闭" onClick={close}><X size={16}/></Button>
        </header>
        <h3 tabIndex={-1} className="text-[17px] font-semibold text-ink outline-none">
          {c.cancellable ? c.busy === 'install' ? '正在安装' : '等待官方授权'
            : c.prompt === 'disable' ? '在这台电脑上关闭 ' + name + '？'
            : c.prompt === 'install' ? (guide ? '查看 Google 官方安装说明？' : version ? '升级官方工具？' : '安装官方工具？')
            : c.prompt === 'dshKey' ? '配置 DeepSeek 密钥'
            : c.prompt === 'login' ? '使用官方账号连接'
            : c.prompt === 'test' ? '只测试这一个成员？' : '连接详情'}
        </h3>
        {c.cancellable ? <>
          <p role="status" className="flex gap-2 items-center">
            <Loader2 size={16} className="animate-spin shrink-0"/>
            {safeMessage(c.progress?.message, c.busy === 'install' ? '请稍候，安装后将检查连接。' : '请在官方页面完成授权，返回后会自动更新。')}
          </p>
          {c.provider === 'kimi' && c.busy === 'login' && c.progress?.code && /^[A-Z0-9-]{4,16}$/i.test(c.progress.code) &&
            <div className={box}>仅在 Kimi 官方页面输入此一次性代码
              <strong className="block mt-2 text-lg tracking-widest text-ink select-text">{c.progress.code}</strong>
            </div>}
          <div className={footer}>{cancel}</div>
        </> : c.prompt === 'details' ? <>
          <div className={box}>{c.label}{version && ' · ' + version}
            <p>{c.provider === 'kimi' ? '只读对话、规划与评审。' : '沿用官方工具、账号、权限和会话。'}</p>
            {c.state?.auth === 'unknown' && !c.disabled &&
              <p>免费检测尚未确认账号可用。可单独测试，或在此更新授权。</p>}
            {role && <p>当前项目涉及 {role}</p>}
            {localOnly && <p>仅本地模式下暂停云端调用。</p>}
          </div>
          <div className="grid gap-1">
            {!c.active && <Button variant="ghost" className="justify-between" onClick={() => c.connect()}>连接并启用<ChevronRight size={14}/></Button>}
            {c.state?.installed && c.active && <Button variant="ghost" className="justify-between" onClick={() => c.connect(true)}>
              {dsh ? '更换密钥' : '重新登录'}<ChevronRight size={14}/></Button>}
            {c.allowTest && <Button variant="ghost" className="justify-between" onClick={test}>
              测试连接<ChevronRight size={14}/></Button>}
            <Button variant="ghost" className="justify-between" onClick={() => void c.act('inspect', undefined, 'check')}>
              重新检测<ChevronRight size={14}/></Button>
          </div>
        </> : c.prompt === 'disable' ? <>
          <p>所有项目都将停止向它派发新任务和刷新额度。已有登录、设置、会话及团队分工都会保留。</p>
          <div className={box}>{role && '当前项目涉及 ' + role + '。'}其他项目也可能需要重新选择成员。正在执行的任务不会因此停止。</div>
          <div className={footer}>{cancel}<Button variant="danger" onClick={() => void c.act('disable')}>确认关闭</Button></div>
        </> : c.prompt === 'test' ? <>
          <p>只发送一条简短的测试消息，可能消耗账号额度或产生费用。不会测试其他成员。</p>
          {targets.length > 1 ? <select aria-label="测试成员" value={c.target} onChange={e => c.select(e.target.value as AgentId)}
            className="block bg-canvas text-ink w-full p-2 border border-line rounded-lg">
            {targets.map(agent => <option key={agent} value={agent}>{agentMeta(agent).name}</option>)}
          </select> : <p className={box}>{agentMeta(id).name}</p>}
          {model && <p className="break-all">项目模型 · {model}</p>}
          <div className={footer}>{cancel}<Button variant="primary" disabled={!c.allowTest || !targets.includes(c.target)}
            onClick={() => void c.act('test')}>开始测试</Button></div>
        </> : c.prompt === 'dshKey' ? <form autoComplete="off" className="space-y-3" onSubmit={e => {
          e.preventDefault();
          const value = key.current!.value.trim();
          key.current!.value = '';
          if (value) void c.act('dshKey', value);
        }}>
          <p>密钥将以<strong className="text-warn">明文</strong>保存到本机 DSH 用户配置文件，替换原有密钥。调用可能单独计费。</p>
          <input ref={key} aria-label="DeepSeek API 密钥" type="password" autoComplete="off" required
            pattern="\s*[A-Za-z0-9._\-]{1,1024}\s*" title="请检查密钥格式和长度"
            placeholder="DeepSeek API 密钥" className="w-full bg-canvas border border-line text-ink rounded-lg p-2.5"/>
          <div className={footer}><Button type="button" variant="ghost" onClick={close}>取消</Button>
            <Button type="submit" variant="primary">保存并启用</Button></div>
        </form> : c.prompt === 'install' ? <>
          {guide ? <p>将在浏览器打开 Antigravity 官方安装指南。完成安装后，请返回这里重新检测。</p> :
            <p>将下载并安装 {name} 到这台电脑。完成后再检查账号状态，不发送测试消息。</p>}
          <div className={footer}>{cancel}<Button variant="primary" onClick={() => void c.act('install')}>{guide ? '打开指南' : version ? '确认升级' : '确认安装'}</Button></div>
        </> : <>
          <p>{dsh ? '请完成官方密钥配置后再检测。' : '请在官方授权页面登录。登录后，Agent Hub 将使用这台电脑上的官方账号。'}</p>
          <div className={footer}>{cancel}<Button variant="primary" onClick={() => void c.act('login')}>{dsh ? '配置密钥' : '继续授权'}</Button></div>
        </>}
      </div>
    </dialog>, document.body,
  );
}
