import { tr } from '../../i18n/index.js';
import { useEffect, useRef, useState } from 'react';
import type { DesktopCase, DesktopCheck, DesktopCheckClient } from '../../shared/desktopChecks';
import type { CheckCommand } from '../../shared/checks';
import type { PreviewSource } from '../../shared/previews';
import { failureMessage } from '../deliverables/model';
import { isActive } from './model';

// One mounted session per runtime. A late confirmation must not leave a check running.
export function useDesktopCheck(client: DesktopCheckClient, { dir, runId }: PreviewSource, runtimeId: string) {
  const [report, setReport] = useState<DesktopCheck>();
  const [busy, setBusy] = useState('');
  const [revision, refresh] = useState(0);
  const [error, setError] = useState('');
  const [pollError, setPollError] = useState('');
  const active = useRef('');
  const serial = useRef(0);
  const locked = useRef(false);
  const live = useRef(true);

  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      serial.current++;
      if (active.current) void client.controlDesktopCheck?.(active.current, 'stop').catch(() => {});
      active.current = '';
    };
  }, [client, runtimeId]);

  function accept(r: DesktopCheck, id?: string) {
    if (r.runtimeId !== runtimeId || r.dir !== dir || r.runId !== runId || (id && r.id !== id)) throw new Error(tr("验收目标已变化，请重新确认窗口。"));
    active.current = isActive(r) ? r.id : '';
    setReport(r);
  }

  const id = isActive(report) ? report?.id : undefined;
  useEffect(() => {
    if (!id || busy) return;
    const ticket = ++serial.current;
    let timer: number;
    async function poll(key: string) {
      try {
        const r = await client.desktopCheckStatus!(key);
        if (ticket !== serial.current) return;
        accept(r, key);
        setPollError('');
      } catch (e) {
        if (ticket === serial.current) setPollError(failureMessage(e));
      }
      if (ticket === serial.current && active.current) timer = window.setTimeout(() => void poll(key), 550);
    }
    timer = window.setTimeout(() => void poll(id), 350);
    return () => { serial.current++; clearTimeout(timer); };
  }, [client, id, busy, runtimeId, revision]);

  async function act(label: string, job: () => Promise<void>) {
    if (locked.current || !live.current) return;
    locked.current = true;
    serial.current++;
    setBusy(label);
    setPollError('');
    setError('');
    try { await job(); }
    catch (e) { if (live.current) setError(failureMessage(e)); }
    finally {
      locked.current = false;
      if (live.current) { setBusy(''); refresh(n => n + 1); }
    }
  }
  function start(steps: DesktopCase[], capture: boolean) {
    if (active.current) return;
    void act(tr("等待授权"), async () => {
      const r = await client.startDesktopCheck!({ dir, runId, runtimeId, steps, capture });
      if (!live.current) {
        if (isActive(r)) await client.controlDesktopCheck!(r.id, 'stop');
        return;
      }
      accept(r);
    });
  }
  function control(command: CheckCommand) {
    if (!id || active.current !== id) return;
    void act(tr("处理中"), async () => {
      const r = await client.controlDesktopCheck!(id, command);
      if (live.current) accept(r, id);
    });
  }
  return { report, busy, error: pollError || error, act, start, control, live,
    reset: () => { setReport(undefined); setError(''); setPollError(''); } };
}
