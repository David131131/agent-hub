import { useEffect, useRef, useState } from 'react';
import type { HubClient } from '../../shared/client';
import type { ProjectEnvironment } from '../../shared/development';
import type { RuntimeDetection, RuntimeStatus } from '../../shared/runtime';
import { tr } from '../../i18n';
import { detail, type FileBook } from '../code/book';

export type Target = { id: string; entry: string; runtime?: RuntimeDetection };
export type Running = { target: Target; debug: boolean; id?: string; started: number };
export type RunPhase = RuntimeStatus['phase'] | 'ready';
export const phaseText = (phase: RunPhase) =>
  ({
    ready: tr('就绪'),
    checking: tr('检查环境中'),
    confirming: tr('等待确认'),
    starting: tr('启动中'),
    running: tr('正在运行'),
    stopping: tr('正在停止'),
    exited: tr('已退出'),
    failed: tr('启动失败'),
    stopped: tr('已停止'),
  })[phase];

export function useLaunch(client: HubClient, book: FileBook, visible: boolean) {
  const [error, fail] = useState('');
  const { dir } = book.source;
  const [targets, setTargets] = useState<Target[]>([]);
  const [environment, setEnvironment] = useState<ProjectEnvironment>();
  const [preferred, select] = useState('');
  const [loading, scanning] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const [run, update] = useState<Running>();
  const [status, record] = useState<RuntimeStatus>();
  const [stopping, closing] = useState(false);
  const current = useRef<Running | undefined>(undefined);
  const alive = useRef(false);
  const pending = useRef(false);
  const actual = targets.find((t) => t.id === preferred) ?? targets[0];
  const scan = () => setRefresh((n) => n + 1);
  const { active: tab } = book;
  const saved =
    tab?.disk && !tab.origin.candidate && !tab.origin.live && /\.html?$/i.test(tab.path) ? tab.path : undefined;
  const previousPage = useRef<string | undefined>(undefined);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      const last = current.current;
      current.current = undefined;
      if (last?.id) void client.stopRuntime?.(last.id).catch(() => {});
    };
  }, [client, book]);
  useEffect(() => {
    if (!visible || run) return;
    let valid = true;
    scanning(true);
    const source = { dir };
    void Promise.allSettled([
      client.projectPreviews?.(source),
      client.detectRuntime?.(source),
      client.projectEnvironment?.(book.source),
    ]).then(([html, runtimes, env]) => {
      if (!valid) return;
      const pages: Target[] =
        html.status === 'fulfilled'
          ? (html.value?.entries ?? [])
              .filter((f) => f.type === 'text/html')
              .map((f) => ({ entry: f.name, id: 'html:' + f.name }))
          : [];
      const apps: Target[] =
        runtimes.status === 'fulfilled'
          ? (runtimes.value ?? []).map((runtime) => ({
              runtime,
              entry: runtime.entry,
              id: runtime.kind + ':' + runtime.entry,
            }))
          : [];
      if (!apps.length && !pages.length && (html.status === 'rejected' || runtimes.status === 'rejected'))
        fail(tr('无法检测此项目的运行入口。'));
      if (saved && !pages.some((p) => p.entry === saved)) pages.unshift({ id: 'html:' + saved, entry: saved });
      const options = [
        ...apps.filter((a) => !a.runtime?.unavailable),
        ...pages,
        ...apps.filter((a) => a.runtime?.unavailable),
      ];
      setTargets(options);
      setEnvironment(env.status === 'fulfilled' ? env.value : undefined);
      const newlyOpened = saved && saved !== previousPage.current;
      previousPage.current = saved;
      select((old) =>
        newlyOpened ? 'html:' + saved : options.some((o) => o.id === old) ? old : (options[0]?.id ?? ''),
      );
      scanning(false);
    });
    return () => {
      valid = false;
    };
  }, [client, dir, refresh, run, visible, book.saveCount, saved]);
  async function launch(target: Target, debug: boolean) {
    if (!alive.current || current.current || pending.current || target.runtime?.unavailable) return;
    const instance: Running = { target, debug, started: Date.now() };
    current.current = instance;
    update(instance);
    record(undefined);
    fail('');
    if (!target.runtime) return;
    pending.current = true;
    try {
      const state = await client.startRuntime!({
        dir,
        kind: target.runtime.kind,
        fingerprint: target.runtime.fingerprint,
      });
      if (current.current !== instance || !alive.current) {
        await client.stopRuntime?.(state.id).catch(() => {});
        return;
      }
      instance.id = state.id;
      record(state);
    } catch (e) {
      if (current.current === instance && alive.current) {
        current.current = undefined;
        update(undefined);
        fail(detail(e));
      }
    } finally {
      pending.current = false;
    }
  }
  async function stop(again = false) {
    const last = current.current;
    if (!last || stopping) return;
    closing(true);
    try {
      if (last.id) await client.stopRuntime?.(last.id);
      if (!alive.current || current.current !== last) return;
      current.current = undefined;
      record(undefined);
      update(undefined);
      if (again) await launch(last.target, last.debug);
    } catch (e) {
      if (alive.current) fail(detail(e));
    } finally {
      if (alive.current) closing(false);
    }
  }
  const phase: RunPhase = stopping
    ? 'stopping'
    : !run
      ? 'ready'
      : !run.target.runtime
        ? 'running'
        : (status?.phase ?? 'checking');
  useEffect(() => {
    if (!run?.id || ['stopping', 'exited', 'failed', 'stopped'].includes(phase)) return;
    const id = run.id;
    let dead = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const next = await client.getRuntimeStatus!(id);
        if (dead || run !== current.current || next.id !== id) return;
        record((old) => (JSON.stringify(old) === JSON.stringify(next) ? old : next));
        timer = setTimeout(poll, visible ? (next.phase === 'running' ? 900 : 340) : 2200);
      } catch (e) {
        if (!dead && run === current.current) fail(detail(e));
      }
    };
    void poll();
    return () => {
      dead = true;
      clearTimeout(timer);
    };
  }, [run, run?.id, client, phase, visible]);
  return { targets, actual, select, loading, scan, environment, launch, stop, status, run, phase, error, fail };
}
