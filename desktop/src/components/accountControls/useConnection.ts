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
  refresh: (id?: AgentId) => Promise<void>;
  verify: (id: AgentId, result: AgentSnapshot) => void;
  invalidate: (id: AgentId) => void;
  install?: (id: AgentId) => Promise<ActionFeedback>;
  login?: (id: AgentId) => Promise<ActionFeedback>;
}

type Prompt = 'details' | 'disable' | 'test' | 'login' | 'install' | 'dshKey';
type Action = ConnectionAction | 'test';
const failures: Record<Action, string> = {
  inspect: '检测失败，请稍后重新检测。', test: '测试未通过，请检查账号和网络后重试。',
  enable: '启用失败，请重新检测。', disable: '关闭失败，请重新检测。',
  install: '安装未完成，请检查网络后重试。', login: '授权未完成，请重新连接。',
  dshKey: '密钥未保存，请检查后重试。', cancel: '未能确认取消，请重新检测。',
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
  const current = useRef(props);
  current.current = props;
  const available = !!client.connectionAction;
  const cancellable = available && (busy === 'install' || busy === 'login');
  const allowTest = !state.disabled && !props.localOnly && !!client.testAgent && !!state.state?.installed
    && state.state.auth !== 'missing';

  useEffect(() => {
    const focus = () => {
      if (!legacy.current) return;
      legacy.current = false;
      void current.current.refresh(id).catch(() => say(failures.inspect));
    };
    window.addEventListener('focus', focus);
    return () => {
      ++generation.current;
      window.removeEventListener('focus', focus);
      if (running.current === 'install' || running.current === 'login')
        void client.connectionAction?.(provider, 'cancel').catch(() => {});
    };
  }, [client, provider, id]);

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
    const live = () => ticket === generation.current;
    const start = (next: Action) => {
      running.current = next;
      setBusy(next);
    };
    start(action);
    say('');
    show(undefined);
    setProgress(undefined);
    let failure = failures[action];
    try {
      if (action === 'test') {
        invalidate(target);
        const result = await client.testAgent!(target, props.dir);
        if (!live() || current.current.config !== config || current.current.dir !== props.dir ||
            connectionState(id, current.current.statuses).disabled || current.current.localOnly) return;
        if (passed(result, target, config)) props.verify(target, result);
        else say(failures.test);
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
          say('请完成操作后重新检测。');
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
          say(result ? (!result.installed ? '未安装' : result.auth === 'ok' ? '已检测到可用连接' : '尚未连接') : '检测完成');
        } else {
          if (action !== 'inspect') invalidate(id);
          const status = result ?? (action !== 'inspect' ? await send('inspect') : undefined);
          if (!live()) return;
          if (!status && props.configured === undefined) throw new Error();
          const next = status ? activation(provider, status) : 'enable';
          if (next === 'install' || (next !== 'enable' && (action === 'inspect' || action === 'install'))) {
            if (action === next) throw new Error();
            show(next);
            return;
          }
          if (intent === 'renew') {
            show(provider === 'dsh' ? 'dshKey' : 'login');
            return;
          }
          if (status && !status.installed && props.configured === undefined) throw new Error();
          if (status?.auth === 'missing' && props.configured === undefined) throw new Error();
          await send('enable');
          if (!live()) return;
          invalidate(id);
        }
      }
      failure = '操作已完成，状态更新失败，请重新检测。';
      await refresh(action === 'disable' || action === 'cancel' || intent === 'check' ? undefined : id);
    } catch {
      if (live()) say(failure);
    } finally {
      if (live()) {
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
  return { ...state, available, provider, prompt, show, busy, notice, progress, target, select,
    act, connect, cancellable, allowTest, blocked: !!busy || !!props.locked };
}

export type Controls = ReturnType<typeof useConnection>;
