import { tr } from '../../i18n/index.js';
import { useEffect, useRef, useState } from 'react';
import type { BrowserCheck, CheckClient, CheckCommand, CheckRequest } from '../../shared/checks';
import { failureMessage } from '../deliverables/model';
import { active } from './report';

// Mounted once per preview token. Never reconnect controls to a report from history.
export function useCheck(client: CheckClient) {
  const [report, setReport] = useState<BrowserCheck>();
  const [busy, setBusy] = useState<CheckCommand | 'start'>();
  const [error, setError] = useState('');
  const [pollError, setPollError] = useState('');
  const current = useRef<BrowserCheck | undefined>(undefined);
  const locked = useRef(false);
  const stopping = useRef(false);
  const [revision, refresh] = useState(0);
  const epoch = useRef(0);
  const alive = useRef(true);
  const polling = active(report);

  function display(result: BrowserCheck) {
    current.current = result;
    setReport(result);
    setPollError('');
  }

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      ++epoch.current;
      const owned = current.current;
      if (owned && active(owned) && !stopping.current) void client.controlBrowserCheck?.(owned.id, 'stop').catch(() => {});
    };
  }, [client]);

  useEffect(() => {
    const id = report?.id;
    if (!id || !polling || busy || !client.browserCheckStatus) return;
    const version = epoch.current;
    let live = true;
    let timer: number;
    const valid = () => live && version === epoch.current && id === current.current?.id;
    const poll = async () => {
      let delay = 450;
      try {
        const result = await client.browserCheckStatus!(id);
        if (!valid()) return;
        if (result.id !== id) throw new Error(tr("验收记录已切换。"));
        display(result);
        if (!active(result)) return;
        if (result.phase !== 'running') delay = 850;
      } catch (e) {
        if (valid()) setPollError(tr("状态同步失败，正在重试。") + failureMessage(e));
        delay = 1800;
      }
      if (valid()) timer = window.setTimeout(poll, delay);
    };
    timer = window.setTimeout(poll, 240);
    return () => { live = false; clearTimeout(timer); };
  }, [client, report?.id, polling, busy, revision]);

  async function issue(command: CheckCommand | CheckRequest) {
    const starting = typeof command !== 'string';
    const check = current.current;
    if (locked.current || !alive.current || starting === active(check)) return;
    locked.current = true;
    stopping.current = command === 'stop';
    const version = ++epoch.current;
    setBusy(starting ? 'start' : command);
    setError('');
    try {
      const next = starting
        ? await client.startBrowserCheck!(command)
        : await client.controlBrowserCheck!(check!.id, command);
      if (!alive.current || version !== epoch.current) {
        if (starting && active(next)) void client.controlBrowserCheck?.(next.id, 'stop').catch(() => {});
        return;
      }
      if (!starting && next.id !== check!.id) throw new Error(tr("验收记录已切换，请重新打开预览。"));
      display(next);
      return true;
    } catch (e) {
      if (alive.current && version === epoch.current) setError(failureMessage(e));
    } finally {
      locked.current = false;
      stopping.current = false;
      if (alive.current && version === epoch.current) {
        setBusy(undefined);
        refresh(n => n + 1);
      }
    }
  }

  return { report, busy, issue, error: error || pollError, polling };
}
