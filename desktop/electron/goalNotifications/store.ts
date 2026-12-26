import { createHash } from 'node:crypto';
import type { GoalInboxAction, GoalInboxState, GoalNotice } from '../../src/shared/goals.js';

export interface InboxHooks {
  open: (n: GoalNotice) => void;
  changed: (s: GoalInboxState) => void;
  visible: (n: GoalNotice) => boolean;
}
export interface InboxPorts extends InboxHooks {
  notify: (notice: GoalNotice, click: () => void) => () => void;
  save: (state: Memory) => void;
}
interface Entry { digest: string; dismissed?: boolean; seen?: boolean; until?: number }
interface Memory { muted: boolean; entries: [string, Entry][] }

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const delay = 15 * 60 * 1000;
const capacity = 500;
const keyPattern = /^[a-f0-9]{64}$/;

// Persist only opaque identities and notification preferences. The coordinator
// re-establishes which goals are still actionable after a restart.
export function goalInboxStore(ports: InboxPorts, saved?: Partial<Memory>) {
  const live = new Map<string, GoalNotice>();
  const latest = new Map<string, number>();
  const memory = new Map<string, Entry>();
  const popups = new Map<string, () => void>();
  let muted = saved?.muted === true;
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  if (Array.isArray(saved?.entries)) {
    for (const pair of saved.entries.slice(-capacity)) {
      if (!Array.isArray(pair)) continue;
      const [key, m] = pair;
      if (typeof key !== 'string' || !keyPattern.test(key) || !m || !keyPattern.test(m.digest)) continue;
      memory.set(key, { digest: m.digest, seen: m.seen === true, dismissed: m.dismissed === true,
        until: Number.isSafeInteger(m.until) ? Math.min(m.until!, Date.now()+delay) : undefined });
    }
  }
  function state(): GoalInboxState {
    return { muted, items: [...live.values()].filter(n=>!memory.get(hash(n.id))?.dismissed)
      .sort((a,b)=>b.at-a.at).map(n=>({...n})) };
  }
  function persist() {
    const active = new Set([...live.keys()].map(hash));
    for (const key of memory.keys()) {
      if (memory.size<=capacity) break;
      if (!active.has(key)) memory.delete(key);
    }
    ports.save({ muted, entries: [...memory.entries()].slice(-capacity) });
  }
  function close(id: string) {
    const hide=popups.get(id);
    popups.delete(id);
    hide?.();
  }
  // One shared wake-up, only while a snoozed item is still current.
  function reconcile() {
    clearTimeout(timer);
    let next=Infinity;
    for (const [id,n] of live) {
      const m=memory.get(hash(id))!;
      if (muted || m.dismissed || m.seen) continue;
      if (m.until && m.until>Date.now()) { next=Math.min(next,m.until); continue; }
      delete m.until;
      m.seen=true;
      if (ports.visible(n)) continue;
      const click=()=>{
        if (disposed || muted || m.dismissed || !m.seen || live.get(id)!==n || popups.get(id)!==hide) return;
        close(id);
        ports.open({...n});
      };
      const hide=ports.notify(n,click);
      popups.set(id,hide);
    }
    if (Number.isFinite(next)) {
      timer=setTimeout(()=>{ if (!disposed) reconcile(); },Math.max(1,next-Date.now()));
      timer.unref?.();
    }
    persist();
  }
  function update() {
    reconcile();
    ports.changed(state());
  }
  return {
    upsert(notice: GoalNotice) {
      if (disposed) return;
      const { id,dir,projectKey,conversationId,messageId,kind,title,message,sessionId,runId }=notice;
      const previous=live.get(id);
      if ((latest.get(id) ?? -Infinity)>notice.at) return;
      // Repeated status reads can carry a later time without a new decision.
      // Advance the watermark without bumping the notice or re-alerting.
      latest.set(id,notice.at);
      const key=hash(id);
      const digest=hash(JSON.stringify([dir,projectKey,conversationId,messageId,kind,title,message,sessionId,runId]));
      const old=memory.get(key);
      if (previous && old?.digest===digest) return;
      close(id);
      live.set(id,{...notice});
      memory.delete(key);
      memory.set(key,old?.digest===digest ? old : { digest });
      update();
    },
    remove(id: string) {
      if (disposed) return;
      close(id);
      latest.delete(id);
      const existed=live.delete(id);
      if (memory.delete(hash(id)) || existed) update();
    },
    handle(action: GoalInboxAction): GoalInboxState {
      if (disposed || action.type==='list') return state();
      if (action.type==='mute') {
        if (muted===action.muted) return state();
        muted=action.muted;
        if (muted) for (const id of popups.keys()) close(id);
      } else if (action.type==='snooze' || action.type==='dismiss') {
        const entry=memory.get(hash(action.id));
        if (!entry || !live.has(action.id) || entry.dismissed) return state();
        close(action.id);
        if (action.type==='dismiss') entry.dismissed=true;
        else { entry.seen=false; entry.until=Date.now()+delay; }
      } else return state();
      update();
      return state();
    },
    dispose() {
      disposed=true;
      clearTimeout(timer);
      for (const id of popups.keys()) close(id);
      live.clear();
      latest.clear();
    },
  };
}
