import { tr } from '../../i18n/index.js';
import { useEffect, useRef, useState } from 'react';
import type { HubClient } from '../../shared/client';
import {
  providerId, type ActionFeedback, type AgentId, type AgentSnapshot, type ConnectionAction,
  type ConnectionProgress, type HubConfig,
} from '../../shared/types';
import { activation, connectionState, passed, safeMessage } from './model';

export interface ConnectionProps {
  id: AgentId;
  client: HubClient;
  dir?: string;
  config?: HubConfig;
  statuses: AgentSnapshot[];
  configured?: boolean;
  locked?: boolean;
  localOnly?: boolean;
  onBusy?: (busy: boolean) => void;
  refresh: (id?: AgentId) => Promise<void>;
  verify: (id: AgentId, result: AgentSnapshot) => void;
  invalidate: (id: AgentId) => void;
  install?: (id: AgentId) => Promise<ActionFeedback>;
  login?: (id: AgentId) => Promise<ActionFeedback>;
}

type Prompt = 'details' | 'disable' | 'test' | 'login' | 'install' | 'dshKey';
type Action = ConnectionAction | 'test';
const failures: Record<Action, string> = {
  get inspect() { return tr("检测失败，请稍后重新检测。"); }, get test() { return tr("测试未通过，请检查账号和网络后重试。"); },
  get enable() { return tr("启用失败，请重新检测。"); }, get disable() { return tr("关闭失败，请重新检测。"); },
  get install() { return tr("安装未完成，请检查网络后重试。"); }, get login() { return tr("授权未完成，请重新连接。"); },
  get dshKey() { return tr("密钥未保存，请检查后重试。"); }, get cancel() { return tr("未能确认取消，请重新检测。"); },
};

export function useConnection(props: ConnectionProps) {
  const { id, statuses, client, refresh, invalidate, config } = props;
  const provider = providerId(id);
  const state = connectionState(id, statuses, props.configured);
  const [prompt, show] = useState<Prompt>();
  const [busy, setBusy] = useState<Action>();
  const [notice, say] = useState('');
  const [progress, setProgress] = useState<ConnectionProgress>();
  const [target, select] = useState(id);
  const generation = useRef(0);
  const running = useRef<Action | undefined>(undefined);
  const legacy = useRef(false);
  const revision = useRef(0);
  const current = useRef(props);
  current.current = props;
  const available = !!client.connectionAction;
  const cancellable = available && (busy === 'install' || busy === 'login');
  const allowTest = state.active && !props.localOnly && !!client.testAgent;
  const [tested, setTested] = useState<AgentSnapshot>();
  const namedResult = tested && tested.id !== id && statuses.includes(tested) ? tested.id : undefined;

  // A test from a previous login must not verify a newly re-enabled connection.
  useEffect(() => {
    ++revision.current;
    say('');
    if (state.disabled) show(undefined);
  }, [state.disabled, id, props.localOnly, config]);

  useEffect(() => {
    const focus = () => {
      if (!legacy.current) return;
      legacy.current = false;
      void current.current.refresh(id).catch(() => say(failures.inspect));
    };
    if (!available) window.addEventListener('focus', focus);
    return () => {
      ++generation.current;
      window.removeEventListener('focus', focus);
      if (running.current === 'install' || running.current === 'login')
        void client.connectionAction?.(provider, 'cancel').catch(() => {});
    };
  }, [client, provider, id, available]);

  useEffect(() => {
    if (!cancellable || !client.connectionProgress) return;
    let timer: ReturnType<typeof setTimeout>;
    let live = true;
    const poll = async () => {
      try {
        const value = await client.connectionProgress!(provider);
        if (live) setProgress(value ?? undefined);
      } catch { /* The action, not the progress channel, determines the result. */ }
      if (live) timer = setTimeout(poll, 750);
    };
    void poll();
    return () => { live = false; clearTimeout(timer); };
  }, [client, provider, cancellable]);

  async function act(action: Action, key?: string, intent: 'connect' | 'check' | 'renew' = 'connect') {
    if (action === 'cancel') {
      if (!cancellable || running.current !== busy) return;
    } else if (running.current || props.locked || (action === 'test' && !allowTest)) return;
    const ticket = ++generation.current;
    const account = revision.current;
    props.onBusy?.(true);
    const live = () => ticket === generation.current;
    const start = (next: Action) => {
      running.current = next;
      setBusy(next);
    };
    start(action);
    setTested(undefined);
    say('');
    show(undefined);
    setProgress(undefined);
    let failure = failures[action];
    try {
      if (action === 'test') {
        invalidate(target);
        const result = await client.testAgent!(target, props.dir);
        if (!live() || account !== revision.current || current.current.config !== config || current.current.dir !== props.dir ||
            !connectionState(id, current.current.statuses).active || current.current.localOnly) return;
        if (passed(result, target, config)) {
          props.verify(target, result);
          setTested(result);
        } else say(failures.test);
        return;
      }
      if (!client.connectionAction) {
        if (action === 'inspect') {
          await refresh();
          return;
        }
        const reply = action === 'install'
          ? await (props.install?.(id) ?? client.launchInstall(id, props.dir))
          : await (props.login?.(id) ?? client.launchLogin(id, props.dir));
        if (!live()) return;
        if (reply.ok) {
          invalidate(id);
          legacy.current = true;
          say(tr("请完成操作后重新检测。"));
        } else say(failure);
        return;
      }
      const send = async (next: ConnectionAction, secret?: string) => {
        start(next);
        failure = failures[next];
        const reply = await client.connectionAction!(provider, next, secret);
        if (!live()) return;
        if (!reply.ok) {
          if (next !== 'dshKey') failure = safeMessage(reply.message, failure);
          else if (reply.message === '已取消。') failure = tr("已取消保存。");
          throw new Error();
        }
        if (reply.status && providerId(reply.status.id) !== provider) throw new Error();
        return reply.status;
      };
      if (action === 'cancel' || action === 'disable') {
        await send(action);
        if (!live()) return;
        if (action === 'disable') invalidate(id);
      } else {
        const result = await send(action, key);
        if (!live()) return;
        if (action === 'inspect' && intent === 'check') {
          say(result ? tr("本机检测结果 · ") + connectionState(provider, [{ ...result, disabled: false }]).label : tr("检测完成"));
        } else {
          if (action !== 'inspect') invalidate(id);
          const status = result ?? (action !== 'inspect' ? await send('inspect') : undefined);
          if (!live()) return;
          if (!status && props.configured === undefined) throw new Error();
          const next = status ? activation(provider, status) : 'enable';
          if (revision.current !== account) return;
          if (next !== 'enable') {
            if (next === action || action === 'login' || action === 'dshKey') {
              failure = action === 'login' && provider === 'kimi'
                ? tr("请确认已在 Kimi Code 登录并选择默认模型，然后重新检测。") : failures[action];
              throw new Error();
            }
            if (action === 'install') {
              failure = tr("安装已完成，请重新检测后连接账号。");
              await refresh();
              if (!live() || revision.current !== account) return;
            }
            show(next);
            return;
          }
          if (intent === 'renew') {
            show(provider === 'dsh' ? 'dshKey' : 'login');
            return;
          }
          await send('enable');
          if (!live()) return;
          invalidate(id);
        }
      }
      failure = tr("操作已完成，状态更新失败，请重新检测。");
      await refresh(action === 'disable' || action === 'cancel' || intent === 'check' ? undefined : id);
    } catch (error) {
      if (action === 'test' && error instanceof Error && error.message.includes('仅本地模式'))
        failure = tr("当前项目仅允许使用本地模型，请检查项目的用量设置。");
      if (live() && account === revision.current) say(failure);
    } finally {
      if (live()) {
        props.onBusy?.(false);
        running.current = undefined;
        setBusy(undefined);
        setProgress(undefined);
      }
    }
  }

  function connect(renew = false) {
    if (available) void act('inspect', undefined, renew ? 'renew' : 'connect');
    else show(state.state?.installed ? 'login' : 'install');
  }
  return { ...state, available, provider, prompt, show, busy, notice, namedResult, progress, target, select,
    act, connect, cancellable, allowTest, blocked: !!busy || !!props.locked };
}

export type Controls = ReturnType<typeof useConnection>;
