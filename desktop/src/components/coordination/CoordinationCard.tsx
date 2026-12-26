import { JoinCheckNotice } from './JoinCheckNotice.js';
import { tr } from '../../i18n/index.js';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Loader2, RefreshCw } from 'lucide-react';
import type {
  CoordinationAction, CoordinationProps, CoordinationRecord, CoordinationSetup,
} from '../../shared/coordination';
import { Button } from '../ui/Button';
import { assignmentReceipt, validAssignment } from './guidance';
import { matchesRecord, running } from './model';
import { CoordinationPlan } from './CoordinationPlan';
import { GoalFollowup } from '../goals/GoalFollowup';
import { CoordinationProgress } from './CoordinationProgress';

export function CoordinationCard(props: CoordinationProps) {
  const {dir, conversationId, messageId, coordinationId} = props;
  return <Card key={JSON.stringify([dir,conversationId,messageId,coordinationId,coordinationId ? null : props.plan])} {...props}/>;
}

function Card(props: CoordinationProps) {
  const { client,dir,conversationId,messageId,coordinationId,onBack } = props;
  const [setup, setSetup] = useState<CoordinationSetup>();
  const [record, setRecord] = useState<CoordinationRecord>();
  const [pending, wait] = useState('');
  const [error, fail] = useState('');
  const [stale, invalidate] = useState(false);
  const id = useRef(coordinationId);
  const project = useRef<string | undefined>(undefined);
  const version = useRef(0);
  const mounted = useRef(false);
  const latest = useRef(props);
  const writing = useRef(false);
  const reading = useRef(false);
  const dirty = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useLayoutEffect(() => { latest.current = props; });
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      ++version.current;
      clearTimeout(timer.current);
    };
  }, []);

  // Coalesce events and heartbeat reads. A control action takes precedence over any pending read.
  function schedule() {
    if (!mounted.current || !id.current) return;
    if (writing.current || reading.current) { dirty.current = true; return; }
    if (timer.current !== undefined) return;
    timer.current = setTimeout(() => {
      timer.current = undefined;
      if (mounted.current) void refresh(true);
    }, 150);
  }
  function refresh(quiet = false) {
    const command: CoordinationAction = id.current ? {type:'status',id:id.current} : {type:'prepare'};
    return perform(command, quiet);
  }
  async function perform(command: CoordinationAction, quiet = false) {
    if (!mounted.current || writing.current) {
      if (command.type === 'status') dirty.current = true;
      return;
    }
    const read = command.type === 'prepare' || command.type === 'status';
    if (!read) writing.current = true;
    reading.current = read;
    const ticket = ++version.current;
    const valid = () => mounted.current && version.current === ticket;
    if (!quiet) { wait(command.type); fail(''); }
    try {
      if (command.type==='reassign') {
        // Keep the write lock across both the fresh receipt and the confirmed command.
        // Never substitute updated draft text or a new member for the reviewed one.
        const fresh = await latest.current.client.coordinate(dir,conversationId,messageId,{type:'status',id:command.id});
        if (!valid()) return;
        if (!('grant' in fresh) || !matchesRecord(fresh,latest.current,id.current,project.current))
          throw Error(tr("该记录不属于当前计划或项目，请重新打开对话。"));
        if (!record || !validAssignment(record,fresh,command)) {
          setRecord(fresh);
          throw Error(tr("分工或成员已变化，请刷新后重新确认。"));
        }
      }
      const result = await latest.current.client.coordinate(dir,conversationId,messageId,command);
      if (!valid()) return;
      if ('grant' in result) {
        if (!matchesRecord(result,latest.current,id.current,project.current))
          throw Error(tr("该记录不属于当前计划或项目，请重新打开对话。"));
        if (record?.progress && (!result.progress || result.progress.revision < record.progress.revision))
          throw Error(tr("目标进度已变化，请重新核对。"));
        if (command.type==='reassign' && !assignmentReceipt(result,command))
          throw Error(tr("未确认新草稿的去向。请先刷新，避免重复创建。"));
        id.current = result.grant.id;
        project.current = result.grant.projectKey;
        setRecord(result);
        setSetup(undefined);
      } else {
        if (command.type !== 'prepare' || id.current || (project.current && result.projectKey !== project.current))
          throw Error(tr("项目或计划已变化，请重新打开对话。"));
        project.current = result.projectKey;
        setSetup(result);
      }
      fail('');
      invalidate(false);
      return result;
    } catch (e) {
      if (valid()) {
        invalidate(true);
        fail(e instanceof Error ? e.message : tr("未能核对协调记录，请手动刷新。"));
      }
    } finally {
      if (valid()) {
        reading.current = false;
        writing.current = false;
        wait('');
        if (dirty.current) { dirty.current = false; schedule(); }
      }
    }
  }

  useEffect(() => {
    // Avoid dispatching even a read twice on development Strict Mode remount.
    let live = true;
    void Promise.resolve().then(() => { if (live) void refresh(); });
    return () => { live = false; };
  }, []);
  const lastRequest = useRef(props.refreshRequest);
  useEffect(() => {
    if (props.refreshRequest && props.refreshRequest !== lastRequest.current) schedule();
    lastRequest.current = props.refreshRequest;
  }, [props.refreshRequest]);
  const watch = !record || (!record.ended && running(record));
  useEffect(() => {
    if (!watch) return;
    const unsubscribe = client.onWorkSessions(path => {
      if (path !== dir) return;
      if (writing.current) dirty.current = true;
      else schedule();
    });
    return () => {
      unsubscribe();
      clearTimeout(timer.current);
      timer.current = undefined;
    };
  }, [dir,client,watch]);

  const heartbeat = !!record && watch;
  useEffect(() => {
    if (!heartbeat) return;
    let interval: number | undefined;
    function tick() {
      if (!document.hidden && !reading.current && !writing.current && timer.current===undefined)
        void refresh(true);
    }
    function visibility() {
      window.clearInterval(interval);
      if (document.hidden) return;
      tick();
      interval=window.setInterval(tick,30_000);
    }
    if (!document.hidden) interval=window.setInterval(tick,30_000);
    document.addEventListener('visibilitychange', visibility);
    return ()=>{
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange',visibility);
    };
  },[heartbeat]);

  const busy = !!pending;
  return <section data-coordination="" aria-label={tr("Lead 协调")}
    className="app-no-drag surface-card rounded-2xl overflow-hidden mt-3 text-xs text-ink leading-relaxed [overflow-wrap:anywhere]">
    {error && <div className="px-4 py-3 bg-warn-soft text-warn flex items-start gap-2">
      <div role="alert" className="flex-1 min-w-0">{error}
        <p>{id.current ? tr("显示上次读取的记录。刷新只核对进度，不会重复派发。") : tr("请重新核对计划和已有会话。不会自动重试。")}</p>
      </div>
      <Button size="sm" disabled={busy} onClick={()=>void refresh()}><RefreshCw size={13}/>{tr("重新核对")}</Button>
      {!id.current && !setup && <Button size="sm" disabled={busy} onClick={onBack}>{tr("返回原计划")}</Button>}
    </div>}
    {!record && !setup && !error && <p className="flex items-center gap-2 text-ink-secondary p-4" role="status">
      <Loader2 size={14} className="animate-spin"/>{id.current ? tr("读取协调记录…") : tr("核对成员、会话与项目基线…")}
    </p>}
    {setup && <CoordinationPlan {...props} setup={setup} pending={pending} stale={stale}
      refresh={()=>void refresh()} submit={(type,choice)=>void perform({type,choice,revision:setup.revision})}/>}
    {record && <CoordinationProgress {...props} record={record} pending={pending} stale={stale}
      refresh={()=>void refresh()} act={async command => {
        const result = await perform(command);
        return result && 'grant' in result ? result : undefined;
      }}/>}
    {record?.grant.joinCheck && <JoinCheckNotice check={record.grant.joinCheck}/>}
    {record?.progress && (record.ended || record.phase==='interrupted') && props.onLeadDraft &&
      <GoalFollowup key={record.grant.id} record={record} disabled={busy||stale} append={props.onLeadDraft}/>}
  </section>;
}
