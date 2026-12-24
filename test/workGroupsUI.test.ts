import { describe,expect,it } from 'vitest';
import type { WorkGroup, WorkRound, WorkSession, WorkState } from '../desktop/src/shared/workSessions.js';
import { blockReason,runCommand } from '../desktop/src/components/workSessions/model.js';
import {
  badge,draftWith,evidenceIssue,readEvidence,groupOf,groupStamp,groupTarget,otherId,outdated,stamp,transferReason,unavailable,versions,
} from '../desktop/src/components/workSessions/groups.js';

const make=(id:string):WorkSession=>({
  id,title:'筛选',member:{id:'codex',label:'Codex',fingerprint:'same',engine:'native',resume:'native'},
  rounds:[],updated:1,draft:'',
});
const final=(id:string):WorkRound=>({
  id:'run'+id,head:'sha'+id,taskId:'task'+id,phase:'pending',started:1,activity:[],files:[],checks:[],prompt:'修改',message:'',
});
const a={...make('a'),candidateId:'runa',rounds:[final('a')]};
const b={...make('b'),candidateId:'runb',rounds:[final('b')]};
const c=make('c');
const group:WorkGroup={id:'team',ids:['a','b'],tasks:['逻辑','测试'],starting:['runa',null],afterFirst:false,
  combination:{id:'combined',inputs:['runa','runb'],heads:['shaa','shab'],phase:'pending',files:[],checks:[],message:'',overlaps:[]}};
const state:WorkState={projectKey:'project',revision:1,members:[a.member],sessions:[b,c,a],groups:[group]};
describe('paired work sessions',()=>{
  it('addresses two sessions with identical names and provider independently of list order',()=>{
    expect(groupOf(state,'a')).toBe(group);
    expect(groupOf(state,'c')).toBeUndefined();
    expect(otherId(group,'b')).toBe('a');
    expect(badge(group,'b')).toBe('B');
    expect(groupTarget(state,group,'b')).toEqual({projectKey:'project',id:'b',groupId:'team',versions:['runa','runb']});
    expect(versions(state,['c','a'])).toEqual([null,'runa']);
    expect(()=>groupTarget(state,group,'c')).toThrow();
    expect(()=>versions(state,['a','gone'])).toThrow();
    expect(()=>versions(state,['a','a'])).toThrow();
  });
  it('attaches a group ID only to a group member run and preserves exact last round and candidate',()=>{
    expect(runCommand(state,b,'写测试')).toMatchObject({type:'run',groupId:'team',fingerprint:'same',id:'b',lastId:'runb',candidateId:'runb'});
    expect(runCommand(state,c,'单独处理')).not.toHaveProperty('groupId');
  });
  it('separates global and session blocks from combination-only restrictions',()=>{
    expect(blockReason({...state,groups:[{...group,blocked:'冲突'}]},a)).toBeUndefined();
    expect(blockReason({...state,busy:'正在采纳'},a)).toBe('正在采纳');
    expect(blockReason(state,{...b,blocked:'等待 A'})).toBe('等待 A');
    expect(unavailable(state,{...a,member:{...a.member,fingerprint:'new'}})).toContain('配置');
  });
  it('rejects changes in either session or input version and labels old evidence as historical',()=>{
    expect(outdated(state,group)).toBe(false);
    expect(outdated({...state,sessions:[a]},group)).toBe(true);
    expect(outdated({...state,sessions:[a,{...b,candidateId:'replacement'}]},group)).toBe(true);
    expect(outdated({...state,sessions:[{...a,rounds:[{...final('a'),head:'different'}]},b]},group)).toBe(true);
    expect(outdated(state,{...group,combination:{...group.combination!,stale:true}})).toBe(true);
  });
  it('checks handoff authority and does not replace existing work',()=>{
    expect(transferReason(group,a,b)).toContain('已有候选');
    expect(transferReason(group,c,a)).toContain('有候选');
    expect(transferReason(group,a,make('b'))).toBeUndefined();
    expect(transferReason(group,{...a,rounds:[{...final('a'),phase:'waiting'}]},make('b'))).toContain('结束');
  });
  it('detects changes to recipient, project or pending transfer without invalidating on typing',()=>{
    expect(stamp({...a,draft:'typing'})).toBe(stamp(a));
    expect(groupStamp({...state,projectKey:'new'},group)).not.toBe(groupStamp(state,group));
    expect(groupStamp(state,{...group,transfer:{from:'a',candidateId:'runa',accepted:false,text:'t'}})).not.toBe(groupStamp(state,group));
  });
  it('keeps the original draft and refuses truncation',()=>{
    expect(draftWith('旧草稿','新分工')).toBe('旧草稿\n\n新分工');
    expect(()=>draftWith('长'.repeat(15999),'新')).toThrow();
  });
});

describe('screenshot delivery',()=>{
  const groupWithHead={...group,combination:{...group.combination!,head:'sha'}};
  const ready={...state,members:[{...a.member,images:true}],groups:[groupWithHead]};
  const file={size:30,type:'image/png',name:'trace.png'} as File;
  const evidence={id:'a',projectKey:'project',runId:'combined',head:'sha',file};
  it('allows only the exact session, project, candidate and matching image-capable member',()=>{
    expect(evidenceIssue(ready,a,evidence)).toBeUndefined();
    expect(evidenceIssue(ready,b,evidence)).toBeTruthy();
    expect(evidenceIssue({...ready,members:state.members},a,evidence)).toBeTruthy();
    for(const mismatch of [{projectKey:'other'},{head:'old'},{runId:'new'},{file:{...file,size:8388609} as File},{file:{...file,type:'image/webp'} as File}]){
      expect(evidenceIssue(ready,a,{...evidence,...mismatch})).toBeTruthy();
    }
    expect(evidenceIssue({...ready,groups:[{...groupWithHead,combination:{...groupWithHead.combination,stale:true}}]},a,evidence)).toBeTruthy();
  });
  it('allows a failed check only with the exact live combination head',()=>{
    const failed={...groupWithHead.combination,phase:'failed' as const};
    const snapshot={...ready,groups:[{...groupWithHead,combination:failed}]};
    expect(evidenceIssue(snapshot,a,evidence)).toBeUndefined();
    expect(evidenceIssue({...snapshot,groups:[{...groupWithHead,combination:{...failed,head:''}}]},a,{...evidence,head:''})).toBeTruthy();
    expect(evidenceIssue({...snapshot,groups:[{...groupWithHead,combination:{...failed,phase:'published'}}]},a,evidence)).toBeTruthy();
  });
  it('checks PNG bytes and sends no local file name or project metadata',async()=>{
    const blob=new File([new Uint8Array([137,80,78,71,13,10,26,10])],'private.png',{type:'image/png'});
    const result=await readEvidence({...evidence,file:blob});
    expect(Object.keys(result).sort()).toEqual(['bytes','head','runId']);
    await expect(readEvidence({...evidence,file:new File(['text'],'x.png')})).rejects.toThrow('PNG');
  });
});
