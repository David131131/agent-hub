import { tr } from '../../i18n/index.js';
import type { WorkspaceState } from '../../shared/types.js';
import type { WorkState } from '../../shared/workSessions.js';
import type { ConsultationState } from '../../shared/consultations.js';
import { unread, type Entry, type Preferences } from './sessions.js';

export function attentionRows(entries: Entry[], prefs: Preferences, current: string,
  workspace: WorkspaceState, state: ConsultationState, work?: WorkState) {
  const topics = new Map(state.topics.map(t=>[t.id,t]));
  const jobs = new Map(work?.projectKey===state.projectKey?work.sessions.map(s=>[s.id,s] as const):[]);
  const byRun=new Set([...jobs.values()].map(s=>s.rounds.at(-1)?.id).filter(Boolean));
  const leadRequest=workspace.requests?.find(r=>!byRun.has(r.repairId??r.runId));
  return entries.flatMap(entry=>{
    const lead=entry.page==='lead';
    if (lead && entry.id!==workspace.conversationId) return [];
    const topic=entry.page==='consult'?topics.get(entry.id):undefined;
    const session=entry.page==='work'?jobs.get(entry.id):undefined;
    if (!lead&&!session&&!topic) return [];
    const round=session?.rounds.at(-1);
    const outcome=lead?workspace.delivery?.outcome:round?.phase??topic?.phase;
    const request=lead?leadRequest:round?workspace.requests?.find(r=>(r.repairId??r.runId)===round.id):undefined;
    const failure=outcome==='failed'||outcome==='interrupted'||outcome==='partial'||
      (outcome==='pending' && round?.verification==='failed')||request?.phase==='interrupted';
    if (entry.checkpoint && !entry.urgent && !request && !failure && outcome==='pending') return [];
    const waiting=request?.phase==='waiting';
    const review=outcome==='pending' || (lead ? workspace.notice==='待审阅' && !workspace.requests?.length : entry.urgent && !entry.live);
    const fresh=!!prefs.conversation && unread(entry,prefs,current);
    if (!waiting&&!failure&&!review&&!fresh) return [];
    // An active waiting card and the current result already have their own actions.
    if (entry.key===current) return [];
    const priority=waiting?0:failure?1:review?2:3;
    const version=entry.stamp || (lead?workspace.runId:round?.id) || '';
    const hint=waiting?tr("需要协助"):failure?tr("检查中断或失败原因"):review?
      (round?.canReview || lead?tr("审阅改动"):entry.status || tr("核对进度")):tr("查看新回复");
    const detail=round?.files.length?tr("{0} 个文件",round.files.length):'';
    return [{entry,priority,hint,detail,receipt:[entry.key,version,priority,request?.id??''].join('/')}];
  }).sort((a,b)=>a.priority-b.priority||b.entry.updated-a.entry.updated);
}
