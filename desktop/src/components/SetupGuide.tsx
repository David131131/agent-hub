import { WindowsGit } from './WindowsGit';
import { useEffect, useRef, useState } from 'react';
import { Check, Loader2, RefreshCw } from 'lucide-react';
import { setupAgent, setupStep } from '../shared/setup';
import { agentMeta } from '../shared/routing';
import { providerId, type AgentId, type AgentSnapshot, type DesktopMeta } from '../shared/types';
import type { HubClient } from '../shared/client';
import { Button } from './ui/Button';
import { HubLogo } from './ui/Icons';

interface Props {
  client: HubClient;
  dir?: string;
  enabled: AgentId[];
  preferred: AgentId;
  statuses: AgentSnapshot[];
  meta: DesktopMeta;
  refresh: (ping: boolean) => Promise<void>;
  connections: (tab: 'local' | 'cloud' | 'api') => void;
  dismiss: () => void;
  finish: (agent: AgentId) => void;
}
export function SetupGuide({ client, dir, enabled, preferred, statuses, meta, refresh, connections: openConnections, dismiss, finish }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const [selected, select] = useState(() => setupAgent(enabled, statuses, preferred));
  const [busy, setBusy] = useState('');
  const [message, say] = useState('');
  const [error, fail] = useState('');
  const [confirmed, confirm] = useState(false);
  const [passed, pass] = useState(false);
  const agent = statuses.find((s) => s.id === selected);
  const isDsh = selected && providerId(selected) === 'dsh';
  const step = setupStep(agent, confirmed, passed);
  const name = selected ? agentMeta(providerId(selected)).shortName : 'Agent';
  const connections = enabled.filter((id, index) =>
    selected && providerId(id) === providerId(selected)
      ? id === selected
      : index === enabled.findIndex((other) => providerId(id) === providerId(other)),
  );
  const runtime = meta.nodeRuntime;
  const waiting = useRef(false);
  const run = async (label: string, fn: () => Promise<void>) => {
    if (waiting.current) return;
    waiting.current = true;
    setBusy(label);
    say('');
    fail('');
    try {
      await fn();
    } catch (e) {
      fail((e as Error).message);
    } finally {
      waiting.current = false;
      setBusy('');
    }
  };
  const check = () =>
    run('正在检测…', async () => {
      confirm(false);
      pass(false);
      await refresh(false);
    });
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    el.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')?.focus();
    return () => el.close();
  }, []);
  useEffect(() => {
    const focus = () => {
      if (!passed && !waiting.current) void check();
    };
    window.addEventListener('focus', focus);
    return () => window.removeEventListener('focus', focus);
  });
  const next = () => {
    if (!selected) return;
    if (step === 3) {
      finish(selected);
      return;
    }
    void run(['正在打开终端…', '正在打开终端…', '正在测试连接…'][step]!, async () => {
      if (step < 2) {
        const res = step === 0 ? await client.launchInstall(selected, dir) : await client.launchLogin(selected, dir);
        if (!res.ok) throw new Error(res.message);
        say(res.message + ' 完成后回到这里重新检测。');
        return;
      }
      const result = await client.testAgent!(selected, dir);
      if (result.id !== selected || !result.installed || result.auth !== 'ok')
        throw new Error(result.detail || '测试未通过，请检查登录状态和网络后重试。');
      await refresh(false);
      pass(true);
    });
  };
  return (
    <dialog
      ref={ref}
      aria-labelledby="setup-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) {
          if (step === 3 && selected) finish(selected);
          else dismiss();
        }
      }}
      onKeyDown={(e) => e.stopPropagation()}
      className="app-no-drag fixed m-auto w-[560px] max-w-[92vw] max-h-[92vh] overflow-auto p-0 bg-surface text-ink border border-line rounded-2xl shadow-2xl backdrop:bg-black/30 backdrop:backdrop-blur-[4px]"
    >
      <div className="p-7 space-y-5">
        <header className="flex items-center gap-3">
          <HubLogo className="size-11" />
          <div>
            <h2 id="setup-title" className="font-semibold text-lg">
              {dir ? '连接项目成员' : '连接你的第一个 Agent'}
            </h2>
            <p className="text-[13px] text-ink-secondary mt-1">
              选一家完成连接就能开始，之后可在「账号」里添加其他成员。
            </p>
          </div>
        </header>
        <WindowsGit />
        <div className="flex flex-wrap gap-2">
          {connections.map((id) => (
            <button
              key={id}
              disabled={!!busy}
              aria-pressed={selected === id}
              onClick={() => {
                select(id);
                say('');
                fail('');
                confirm(false);
                pass(false);
              }}
              className="cursor-pointer focus-visible:outline-offset-2 focus-visible:outline-ink-secondary flex-1 border rounded-xl py-3 space-y-1 transition-colors hover:bg-hover disabled:cursor-default"
              style={{
                borderColor: selected === id ? 'var(--agent-' + agentMeta(id).color + ')' : 'var(--border-subtle)',
                background: selected === id ? 'var(--agent-' + agentMeta(id).color + '-soft)' : undefined,
              }}
            >
              <div className="text-[13px] font-semibold" style={{ color: 'var(--agent-' + agentMeta(id).color + ')' }}>
                {agentMeta(providerId(id)).shortName}
              </div>
              <div className="text-[11px] text-ink-secondary">
                {(() => {
                  const s = statuses.find((s) => s.id === id);
                  return !s?.installed
                    ? '未安装'
                    : s.auth === 'ok'
                      ? '已登录'
                      : s.auth === 'missing'
                        ? '待登录'
                        : '已安装';
                })()}
              </div>
            </button>
          ))}
        </div>
        <ol className="flex items-center gap-3 text-[13px]">
          {['安装 CLI', isDsh ? '配置密钥' : '登录账号', '测试连接'].map((label, i) => (
            <li
              key={label}
              aria-current={step === i ? 'step' : undefined}
              className={
                'flex items-center gap-2 ' +
                (i === 2 ? '' : 'flex-1 after:h-px after:flex-1 after:bg-line ') +
                (step === i ? ' font-semibold' : ' text-ink-secondary')
              }
            >
              <span
                className={
                  'grid size-6 rounded-full place-items-center text-xs ' +
                  (step > i ? 'text-ok bg-ok-soft' : step === i ? 'bg-ink text-surface' : 'bg-hover')
                }
              >
                {step > i ? <Check size={14} /> : i + 1}
              </span>
              {label}
            </li>
          ))}
        </ol>
        <section className="bg-canvas border border-line p-4 rounded-xl text-[13px] leading-relaxed">
          <h3 className="font-semibold">
            {
              [
                '安装 ' + name + ' 的命令行工具',
                isDsh ? '配置 DeepSeek API Key' : '使用官方账号登录',
                '确认 ' + name + ' 能正常回复',
                name + ' 连接成功',
              ][step]
            }
          </h3>
          <p className="text-ink-secondary mt-1">
            {
              [
                '安装命令会在终端打开。请按终端提示操作，完成后回到这里。',
                isDsh ? agent?.loginHint : '在终端或浏览器中完成官方登录。Agent Hub 不会保存你的密码。',
                isDsh
                  ? '将向 DeepSeek API 发送一次简短的只读测试，按用量计费。'
                  : '仅向所选 Agent 发送一次简短的只读请求，可能消耗少量额度。',
                dir
                  ? '现在可以回到项目开始对话。'
                  : selected && agentMeta(selected).optIn
                    ? '新建或导入项目后，在顶部「团队」勾选 '+name+'，按需指定为负责人。'
                    : '接下来新建项目或导入已有文件夹，即可开始对话。',
              ][step]
            }
          </p>
          {step === 0 && agent && (
            <code className="block text-[11px] mt-2 select-text break-all">{agent.installCommand}</code>
          )}
          {step === 0 && runtime && (
            <p className="text-xs mt-2 text-ink-muted">
              {runtime.source === 'unavailable' ? runtime.message + ' 请在账号页重试。' : 'Node.js 和 npm 已就绪'}
            </p>
          )}
          {step === 1 && agent?.auth === 'unknown' && (
            <Button
              size="sm"
              className="mt-2"
              disabled={!!busy}
              onClick={() => {
                confirm(true);
                say('');
                fail('');
              }}
            >
              {isDsh ? '已配置密钥，继续测试' : '我已登录，继续测试'}
            </Button>
          )}
          {step === 2 && error && selected && (
            <Button
              size="sm"
              className="mt-2"
              disabled={!!busy}
              onClick={() =>
                void run('正在打开终端…', async () => {
                  const res = await client.launchLogin(selected, dir);
                  if (!res.ok) throw new Error(res.message);
                  say(res.message);
                })
              }
            >
              {isDsh ? '重新配置密钥' : '重新登录'}
            </Button>
          )}
        </section>
        {message && (
          <p role="status" className="text-xs text-ink-secondary break-all">
            {message}
          </p>
        )}
        {error && (
          <p role="alert" className="text-xs text-err select-text break-all max-h-24 overflow-auto">
            {error}
          </p>
        )}
        {step !== 3 && (
          <div className="flex items-center flex-wrap gap-1 text-xs text-ink-muted">
            <span className="mr-1">其他连接方式</span>
            <Button variant="ghost" size="sm" disabled={!!busy} onClick={() => openConnections('cloud')}>云端 API</Button>
            <Button variant="ghost" size="sm" disabled={!!busy} onClick={() => openConnections('local')}>本地模型</Button>
            <Button variant="ghost" size="sm" disabled={!!busy} onClick={() => openConnections('api')}>自定义 API</Button>
          </div>
        )}
        <footer className="flex items-center gap-2">
          {step !== 3 && (
            <Button variant="ghost" disabled={!!busy} onClick={dismiss}>
              稍后设置
            </Button>
          )}
          <span className="flex-1" />
          {step !== 3 && (
            <Button disabled={!!busy} onClick={() => void check()}>
              <RefreshCw size={14} />
              重新检测
            </Button>
          )}
          <Button variant="primary" disabled={!!busy || !selected} onClick={next}>
            {busy && <Loader2 className="animate-spin" size={14} />}
            {busy ||
              [
                isDsh && agent?.version ? '升级 DSH' : '安装 ' + name,
                isDsh ? '配置 API Key' : '登录 ' + name,
                '测试连接',
                dir ? '进入对话' : '开始使用',
              ][step]}
          </Button>
        </footer>
      </div>
    </dialog>
  );
}
