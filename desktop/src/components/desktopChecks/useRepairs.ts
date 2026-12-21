import { useEffect, useRef, useState } from 'react';
import type { RepairClient, RepairScope, RepairRecord } from '../../shared/repairs';
import { failureMessage } from '../deliverables/model';
import { inProgress } from './repairs';

type Command = 'pause' | 'takeover' | 'resume' | 'stop' | 'clear' | 'full' | 'partial';
export function useRepairs(client: RepairClient, { dir, conversationId }: RepairScope) {
  const [rows, setRows] = useState<RepairRecord[]>();
  const [busy, setBusy] = useState(false);
  const [problem, warn] = useState('');
  const [error, fail] = useState('');
  const [revision, reload] = useState(0);
  const [loaded, markLoaded] = useState(-1);
  const serial = useRef(0);
  const locked = useRef(false);
  const scope = { dir, conversationId };

  // Poll only while a record is active. Reading never dispatches or resumes a job.
  useEffect(() => {
    if (busy) return;
    const ticket = ++serial.current;
    let timer: number;
    async function read() {
      try {
        const list = await client.desktopRepairs!({ dir, conversationId });
        if (ticket !== serial.current) return;
        const local = list.filter(r => r.dir === dir && (!conversationId || !r.conversationId || r.conversationId === conversationId));
        setRows(local);
        warn('');
        markLoaded(revision);
        if (local.some(inProgress)) timer = window.setTimeout(read, 900);
      } catch (e) {
        if (ticket === serial.current) { warn(failureMessage(e)); markLoaded(revision); }
      }
    }
    void read();
    return () => { serial.current++; clearTimeout(timer); };
  }, [client, dir, conversationId, busy, revision]);

  async function act(row: RepairRecord, command: Command) {
    if (locked.current || problem || loaded !== revision) return;
    locked.current = true;
    serial.current++;
    setBusy(true);
    fail('');
    try {
      if (command === 'full' || command === 'partial') {
        if (row.canReplay && !inProgress(row)) await client.replayDesktopRepair!(scope, row.id, command === 'partial');
      } else {
        await client.controlDesktopRepair!(scope, row.id, command);
      }
    } catch (e) { fail(failureMessage(e)); }
    finally {
      locked.current = false;
      setBusy(false);
      reload(n => n + 1);
    }
  }
  return { rows, busy: busy || loaded !== revision, problem, error, act, refresh: () => { fail(''); reload(n => n + 1); } };
}
