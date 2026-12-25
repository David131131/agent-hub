import { lstat, open, readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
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
type Doc = { item:Item; chunks:{id?:string;text:string;normalized:string}[]; length:number; limited:boolean };
type Entry = {stamp:string; doc:Doc};
type Live = (dir:string, item:Item)=>SearchStatus|undefined;
const MAX_TEXT=32_000_000, MAX_FILE=16*1024*1024, MAX_ENTRIES=12_000;
const idPattern=/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}\.json$/;
const order:Record<SearchStatus,number>={waiting:0,interrupted:1,failed:2,review:3,running:4,idle:5};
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
  if(kind==='lead'){
    const w=parseConversation(raw,expected);
    const agent=w.lead?.activeAgent ?? w.lead?.configuredLead;
    const outcome=w.delivery?.outcome;
    const status:SearchStatus=w.requests?.length || outcome==='interrupted'?'interrupted':
      outcome==='failed'||outcome==='partial'||w.messages.at(-1)?.isError?'failed':
      outcome==='pending'||w.messages.some(m=>m.plan && (!m.planDecision||m.planDecision==='pending'))?'review':'idle';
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
    item={id:s.id,kind,title:s.title,member:agentMeta(s.member.id).shortName,updatedAt:s.updated,
      status:phase==='pending'?'review':phase==='failed'?'failed':
        (phase==='interrupted'||(last&&!last.ended && ['confirming','running','waiting','checking','stopping'].includes(phase!)))?'interrupted':'idle'};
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
    for(const m of [...t.messages].reverse()){add(m.text);add(m.files?.join(' '));}
  }
  return {item,chunks,length,limited};
}

async function regular(file:string){
  const s=await lstat(file,{bigint:true});
  if(!s.isFile()||s.nlink!==1n||s.size>BigInt(MAX_FILE))throw Error();
  return s;
}
async function records(dir:string, skipLead:boolean){
  try {
    if(!(await lstat(dir)).isDirectory())throw Error();
    return (await readdir(dir)).filter(name=>idPattern.test(name)&&(!skipLead||!name.startsWith('lead-')));
  }catch(e){if(missing(e))return [];throw e;}
}

// A short-lived, bounded in-memory index. File identities and timestamps decide
// which transcripts need reparsing. Concurrent keystrokes share a single scan.
export class WorkspaceIndex {
  private files=new Map<string,Entry>();
  private pending=new Map<string,Promise<{docs:Doc[];incomplete:boolean}>>();
  private generation=0;
  private chars=0;
  private recent=new Map<string,{at:number;key:string;docs:Doc[];incomplete:boolean}>();
  constructor(private live:Live=()=>undefined,private projects=()=>listProjects([], 'index')){}
  invalidate(dir:string){
    this.generation++;
    for(const id of [dir+'|all',dir+'|recent']){this.recent.delete(id);for(const k of this.pending.keys()) if(k.endsWith(id))this.pending.delete(k);}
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
  private load(p:ProjectEntry,attention:boolean){
    const id=p.path+(attention?'|recent':'|all');
    const cached=this.recent.get(id);
    const key=p.projectKey!;
    if(cached && Date.now()-cached.at<1200 && cached.key===key)return Promise.resolve(cached);
    const request=key+id;
    const running=this.pending.get(request);
    if(running)return running;
    const generation=this.generation;
    const task=this.scan(p.path,key,attention).then(result=>{
      if(generation===this.generation && this.recent.size<256 && !result.incomplete) this.recent.set(id,{...result,key,at:Date.now()});
      return result;
    }).finally(()=>{if(this.pending.get(request)===task)this.pending.delete(request);});
    this.pending.set(request,task);
    return task;
  }
  private async scan(dir:string,key:string,attention:boolean){
    const paths=workspacePaths(dir);
    const docs:Doc[]=[];
    let length=0;
    let incomplete=false;
    try{
      if(!(await lstat(dirname(paths.current))).isDirectory()||projectKey(dir)!==key)throw Error();
    }catch(e){return {docs,incomplete:!missing(e)};}
    try{docs.push(await this.read(paths.current,'lead',key));}catch(e){if(!missing(e))incomplete=true;}
    for(const [folder,kind] of [[paths.workSessions,'work'],[paths.consultations,'consult'],[paths.archive,'lead']] as const){
      if(length>=MAX_TEXT)break;
      if(attention&&kind==='lead')continue;
      try{
        const names=await records(folder,kind==='consult');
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
  async search(q:WorkspaceQuery):Promise<WorkspaceResults>{
    const needle=q.query.trim().replace(/\s+/g,' ').toLowerCase();
    const rows:WorkspaceHit[]=[],members=new Set<string>();
    let incomplete=false;
    const seen=new Set<string>();
    const accept=(hit:WorkspaceHit)=>{
      if(hit.member)members.add(hit.member);
      if((q.attention&&hit.status==='idle')||(q.status&&q.status!==hit.status)||(q.member&&q.member!==hit.member)||
        (q.kind&&q.kind!==hit.kind)||(q.since&&hit.updatedAt<q.since))return;
      rows.push(hit);
    };
    for(const p of await this.projects()){
      const key=p.projectKey;
      if(!key||seen.has(key)||(q.projectKey && q.projectKey!==key))continue;
      seen.add(key);
      const prefix={projectName:p.name,projectKey:key,dir:p.path};
      const data=q.kind==='project'?{docs:[],incomplete:false}:await this.load(p,!!q.attention);
      try{if(projectKey(p.path)!==key)throw Error();}catch{incomplete=true;continue;}
      incomplete ||= data.incomplete;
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
        const snippet=q.attention?undefined:(found??chunks[0])?.text.slice(start,start+140);
        accept({...prefix,...safe,snippet,matchId:found?.id,status:this.live(p.path,item)??item.status});
      }
    }
    rows.sort((a,b)=>(q.attention?order[a.status]-order[b.status]:0)||b.updatedAt-a.updatedAt||a.id.localeCompare(b.id));
    const start=q.offset??0;
    return {rows:rows.slice(start,start+50),total:rows.length,members:[...members].sort(),incomplete};
  }
}

