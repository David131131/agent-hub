import { lstat, open, readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { deliveryRecord } from '../../src/core/review.js';
import { projectKey } from '../../src/core/projectIdentity.js';
import { agentMeta } from '../../src/core/registry.js';
import { conversationTitle, searchableText } from '../src/shared/conversations.js';
import type { ProjectEntry } from '../src/shared/types.js';
import type { WorkspaceHit, WorkspaceQuery, WorkspaceResults, SearchStatus } from '../src/shared/workspaceSearch.js';
import { storedConsultation } from './consultationStore.js';
import { storedWork } from './workSessions/store.js';
import { parseConversation, workspacePaths } from './workspaces.js';
import { listProjects } from './projects.js';

type Kind = Exclude<WorkspaceHit['kind'],'project'>;
type Item = { id:string; kind:Kind; title:string; member?:string; status:SearchStatus; updatedAt:number; request?:string };
type Doc = { roundId?:string; attention?:WorkspaceHit['attention']; item:Item; chunks:{id?:string;text:string;normalized:string}[]; length:number; limited:boolean };
type Entry = {stamp:string; doc:Doc};
type Scan = {docs:Doc[];incomplete:boolean};
type Live = (dir:string, item:Item)=>SearchStatus|undefined;
const MAX_TEXT=32_000_000, MAX_FILE=16*1024*1024, MAX_ENTRIES=12_000;
const idPattern=/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}\.json$/;
const missing=(e:unknown)=>(e as NodeJS.ErrnoException)?.code==='ENOENT';

// Index only displayed messages, changed file names and titles. Never copy drafts,
// credentials, native IDs, tool output or raw persisted records to the renderer.
function extract(raw:string, kind:Kind, key:string, expected?:string):Doc {
  const chunks:Doc['chunks']=[];
  let length=0,limited=false;
  function add(text:string|undefined,id?:string){
    if(!text)return;
    const left=1_000_000-length;
    if(text.length>left)limited=true;
    if(left<=0)return;
    text=text.slice(0,left).replace(/\s+/g,' ').trim();
    if(text){chunks.push({id,text,normalized:text.toLowerCase()});length+=text.length;}
  }
  let item:Item;
  let attention:Doc['attention'],roundId:string|undefined;
  if(kind==='lead'){
    const w=parseConversation(raw,expected);
    const agent=w.lead?.activeAgent ?? w.lead?.configuredLead;
    const outcome=w.delivery?.outcome;
    let plan: (typeof w.messages)[number] | undefined;
    for(let i=w.messages.length-1;i>=0;i--){
      const message=w.messages[i];
      if (message.plan && (!message.planDecision || message.planDecision==='pending')) {plan=message;break;}
    }
    const status:SearchStatus=w.requests?.length || outcome==='interrupted'?'interrupted':
      outcome==='failed'||outcome==='partial'||w.messages.at(-1)?.isError?'failed':
      outcome==='pending'||plan?'review':'idle';
    const help=w.requests?.find(r=>!r.repairId && (r.phase==='waiting'||r.phase==='interrupted'));
    if (help) attention={type:'request', requestId:help.id};
    else if (plan) attention={type:'plan',roundId:plan.id};
    else if (outcome==='pending' && w.runId) attention={type:'review',roundId:w.runId,head:w.delivery?.comparison?.head};
    else if (outcome==='interrupted') attention={type:'interrupted',roundId:w.runId ?? undefined};
    item={id:w.conversationId!,kind,title:conversationTitle(w),member:agent?agentMeta(agent).shortName:undefined,
      updatedAt:Date.parse(w.messages.at(-1)?.timestamp??'')||0,status};
    for(let i=w.messages.length-1;i>=0&&length<1_000_000;i--){
      const m=w.messages[i];
      add(searchableText(m),m.id);
      if(i && length>=1_000_000) limited=true;
    }
    for(const task of w.liveTasks)add(task.filesChanged?.join(' '));
  }else if(kind==='work'){
    const record=storedWork.parse(JSON.parse(raw));
    const s=record.session, last=s.rounds.at(-1);
    if(record.projectKey!==key||s.id!==expected)throw Error();
    const phase=last?.phase;
    roundId=last?.id;
    item={id:s.id,kind,title:s.title,member:agentMeta(s.member.id).shortName,updatedAt:s.updated,
      status:phase==='pending'?(last?.verification==='failed'?'failed':'review'):phase==='failed'?'failed':
        (phase==='interrupted'||(last&&!last.ended && ['confirming','running','waiting','checking','stopping'].includes(phase!)))?'interrupted':'idle'};
    if (last && phase==='pending' && s.candidateId===last.id && last.head)
      attention={type:last.verification==='failed'?'failed-check':'review',roundId:last.id,head:last.head};
    else if (last && item.status==='interrupted') attention={type:'interrupted',roundId:last.id};
    for(const r of [...s.rounds].reverse()){
      add(r.answer); add(r.prompt); add(r.files.join(' '));
      for(const g of r.guidance??[]) if(g.status==='received')add(g.text);
    }
  }else{
    const record=storedConsultation.parse(JSON.parse(raw));
    const t=record.topic;
    if(record.projectKey!==key||t.id!==expected)throw Error();
    item={id:t.id,kind,title:t.title,member:t.member.name,updatedAt:t.updated,request:t.requestId,
      status:t.phase==='failed'?'failed':t.phase==='interrupted'||t.requestId?'interrupted':'idle'};
    if (item.status==='interrupted') attention={type:'interrupted',roundId:t.messages.at(-1)?.id};
    for(const m of [...t.messages].reverse()){add(m.text);add(m.files?.join(' '));}
  }
  return {item,chunks,length,limited,attention,roundId};
}

async function regular(file:string){
  const s=await lstat(file,{bigint:true});
  if(!s.isFile()||s.nlink!==1n||s.size>BigInt(MAX_FILE))throw Error();
  return s;
}
async function records(dir:string){
  try {
    if(!(await lstat(dir)).isDirectory())throw Error();
    return (await readdir(dir)).filter(name=>idPattern.test(name));
  }catch(e){if(missing(e))return [];throw e;}
}

// A short-lived, bounded in-memory index. File identities and timestamps decide
// which transcripts need reparsing. Concurrent keystrokes share a single scan.
export class WorkspaceIndex {
  private files=new Map<string,Entry>();
  private pending=new Map<string,{key:string; task:Promise<Scan>}>();
  private generation=0;
  private chars=0;
  private recent=new Map<string,{at:number;key:string;docs:Doc[];incomplete:boolean}>();
  constructor(private live:Live=()=>undefined,private projects=()=>listProjects([], 'index')){}
  invalidate(dir:string){
    this.generation++;
    this.recent.delete(dir);
    this.pending.delete(dir);
  }
  private async read(path:string,kind:Kind,key:string,expected?:string){
    const s=await regular(path);
    const stamp=[s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join('/');
    const prev=this.files.get(path);
    if(prev?.stamp===stamp)return prev.doc;
    const h=await open(path,'r');
    try{
      const actual=await h.stat({bigint:true});
      if(actual.ino!==s.ino||actual.dev!==s.dev||actual.ctimeNs!==s.ctimeNs)throw Error();
      const doc=extract(await h.readFile('utf8'),kind,key,expected);
      if((await h.stat({bigint:true})).ctimeNs!==s.ctimeNs)throw Error();
      this.chars+=doc.length-(this.files.get(path)?.doc.length??0);
      this.files.set(path,{stamp,doc});
      while(this.chars>MAX_TEXT||this.files.size>MAX_ENTRIES){
        const first=this.files.keys().next().value!;
        this.chars-=this.files.get(first)!.doc.length;
        this.files.delete(first);
        this.recent.clear();this.generation++;
      }
      return doc;
    }finally{await h.close();}
  }
  private load(p:ProjectEntry){
    const id=p.path;
    const cached=this.recent.get(id);
    const key=p.projectKey!;
    if(cached && Date.now()-cached.at<1200 && cached.key===key)return Promise.resolve(cached);
    const running=this.pending.get(id);
    if(running?.key===key)return running.task;
    const generation=this.generation;
    const task:Promise<Scan>=this.scan(p.path,key).then(result=>{
      if(generation===this.generation && this.pending.get(id)?.task===task){
        if(this.recent.size>=256)this.recent.delete(this.recent.keys().next().value!);
        this.recent.set(id,{...result,key,at:Date.now()});
      }
      return result;
    }).finally(()=>{if(this.pending.get(id)?.task===task)this.pending.delete(id);});
    this.pending.set(id,{key,task});
    return task;
  }
  private async scan(dir:string,key:string):Promise<Scan>{
    let paths;
    const docs:Doc[]=[];
    let length=0;
    let incomplete=false;
    try{
      if(projectKey(dir)!==key)throw Error();
      paths=workspacePaths(dir);
      if(!(await lstat(dirname(paths.current))).isDirectory())throw Error();
    }catch(e){return {docs,incomplete:!missing(e)};}
    try{docs.push(await this.read(paths.current,'lead',key));}catch(e){if(!missing(e))incomplete=true;}
    for(const [folder,kind] of [[paths.workSessions,'work'],[paths.consultations,'consult'],[paths.archive,'lead']] as const){
      if(length>=MAX_TEXT)break;
      try{
        const names=await records(folder);
        const count=Math.min(names.length,MAX_ENTRIES-docs.length);
        if(count<names.length)incomplete=true;
        for(let i=0;i<count;i+=8){
          const batch=await Promise.allSettled(names.slice(i,Math.min(i+8,count)).map(name=>
            this.read(join(folder,name),kind,key,name.slice(0,-5))));
          for(const r of batch)if(r.status==='fulfilled'){length+=r.value.length;docs.push(r.value);}else incomplete=true;
          if(length>=MAX_TEXT){incomplete=true;break;}
        }
      }catch{incomplete=true;}
    }
    return {docs,incomplete};
  }
  // UI filter only. Rank actionable items per project without disclosing any
  // message text. A historical 'pending' entry is not an approval receipt.
  private async attention(dir:string,key:string,data:Scan):Promise<WorkspaceHit|undefined> {
    const ids = new Set<string>();
    const hits: { hit:WorkspaceHit; rank:number }[] = [];
    for (const {item,attention,roundId} of data.docs) {
      const signature = item.kind+item.id;
      if (ids.has(signature)) continue;
      ids.add(signature);
      const live = this.live(dir,item);
      if (live && !['waiting','interrupted','review'].includes(live)) continue;
      const action = live==='waiting' ? {type:'waiting' as const,roundId} : attention;
      if (!action) continue;
      const review = action.type==='review' || action.type==='failed-check';
      const status = live ?? (action.type==='plan' ? 'review' : item.status);
      hits.push({rank:review?2:action.type==='plan'?1:0,
        hit:{dir,projectKey:key,projectName:'',id:item.id,kind:item.kind,member:item.member,
          title:item.title,updatedAt:item.updatedAt,status,attention:action,
          ...(action.type==='plan' && {matchId:action.roundId})}});
    }
    hits.sort((a,b)=>a.rank-b.rank || b.hit.updatedAt-a.hit.updatedAt || a.hit.id.localeCompare(b.hit.id));
    let lookups=0;
    for (const {hit} of hits) {
      const pin=hit.attention!;
      if (pin.type==='review' || pin.type==='failed-check') {
        if (++lookups>64) { data.incomplete=true; break; }
        if (lookups%4===0) await new Promise<void>(ok=>setImmediate(ok));
        try {
          const {cwd,identity,d}=deliveryRecord(pin.roundId!);
          if (cwd!==dir || identity!==key || d.outcome!=='pending' || d.published ||
              (pin.head && d.comparison?.head!==pin.head)) continue;
        } catch { data.incomplete=true; continue; }
      }
      return hit;
    }
  }

  async search(q:WorkspaceQuery):Promise<WorkspaceResults>{
    const needle=q.query.trim().replace(/\s+/g,' ').toLowerCase();
    const rows:WorkspaceHit[]=[],members=new Set<string>();
    let incomplete=false;
    const seen=new Set<string>();
    const accept=(hit:WorkspaceHit)=>{
      if(hit.member)members.add(hit.member);
      if((q.status&&q.status!==hit.status)||(q.member&&q.member!==hit.member)||
        (q.kind&&q.kind!==hit.kind)||(q.since&&hit.updatedAt<q.since))return;
      rows.push(hit);
    };
    const projects=await this.projects();
    for(let offset=0;offset<projects.length;offset+=4){
      // Bound file handles, memory and CPU work per turn. Process results in
      // catalog order so duplicate folder identities never depend on I/O timing.
      const batch=projects.slice(offset,offset+4).filter(p=>{
        const key=p.projectKey;
        if(!key || seen.has(key) || (q.projectKey && q.projectKey!==key))return false;
        seen.add(key);
        return true;
      });
      const loaded=await Promise.all(batch.map(p=>q.kind==='project'?{docs:[],incomplete:false}:this.load(p)));
      for(const [index,p] of batch.entries()){
      const key=p.projectKey!;
      const prefix={projectName:p.name,projectKey:key,dir:p.path};
      const data=loaded[index]!;
      try{if(projectKey(p.path)!==key)throw Error();}catch{incomplete=true;continue;}
      incomplete ||= data.incomplete;
      if (q.attention) {
        const attentionScan={...data};
        const next=await this.attention(p.path,key,attentionScan);
        incomplete ||= attentionScan.incomplete;
        if (next) accept({...next,projectName:p.name});
        continue;
      }
      const projectMatch=p.name.toLowerCase().includes(needle);
      if(projectMatch)accept({...prefix,kind:'project',id:key,title:p.name,updatedAt:Date.parse(p.lastOpenedAt??'')||0,status:'idle'});
      const ids=new Set<string>();
      for(const {item,chunks,limited} of data.docs){
        const identity=item.kind+item.id;
        if(ids.has(identity))continue;
        ids.add(identity);
        incomplete ||= limited;
        const {request,...safe}=item;
        const found=needle?chunks.find(c=>c.normalized.includes(needle)):undefined;
        if(!found&&!projectMatch&&!item.title.toLowerCase().includes(needle)&&!item.member?.toLowerCase().includes(needle))continue;
        const start=found?Math.max(0,found.normalized.indexOf(needle)-24):0;
        const snippet=(found??chunks[0])?.text.slice(start,start+140);
        accept({...prefix,...safe,snippet,matchId:found?.id,status:this.live(p.path,item)??item.status});
      }
      }
      if(offset%32===28 && offset+4<projects.length)await new Promise<void>(resolve=>setImmediate(resolve));
    }
    rows.sort((a,b)=>b.updatedAt-a.updatedAt||a.id.localeCompare(b.id));
    const start=q.offset??0;
    return {rows:rows.slice(start,start+50),total:rows.length,members:[...members].sort(),incomplete};
  }
}
