import { expect, it, vi } from 'vitest';
import { checkExcerpt, verifyDraftVersion } from '../desktop/src/components/inspection/draftVersion.js';
import { filesForVersion, matchesPatch, type Inspection } from '../desktop/src/components/inspection/model.js';
import { sameArtifact, sameDelivery, scopedArtifacts } from '../desktop/src/components/deliverables/highlights.js';
import type { Delivery } from '../desktop/src/shared/types.js';
import type { Artifact, ArtifactCollection } from '../desktop/src/shared/artifacts.js';

const dir='/example';
const head='1'.repeat(40),base='0'.repeat(40);
const runId='20260101-110022-abcd';
const projectKey='3'.repeat(64);
const target:Inspection={dir,kind:'work',id:'work',candidateId:runId,runId,head};
const item:Artifact={id:'r1',source:'candidate',dir,runId,name:'index.html',type:'web',
  revision:'revision',availability:'available'};
function setup() {
  const delivery = {outcome:'pending',published:false,comparison:{base,head},
    verification:{status:'failed',files:[item.name],checks:[{name:'lint',state:'failed',detail:'lint detail'}]}} as Delivery;
  const detail={meta:{cwd:dir,runId},result:{delivery:structuredClone(delivery)}};
  const data:ArtifactCollection={items:[{...item}],delivery:structuredClone(delivery),warnings:[]};
  const member={id:'codex',fingerprint:'exact-member'};
  const session={id:target.id,candidateId:runId,member:{...member},
    rounds:[{id:runId,phase:'pending',canReview:true,ended:1,head}]};
  const state = {projectKey,members:[member],sessions:[session]};
  const client={getRunDetail:vi.fn(async()=>detail),workSessions:vi.fn(async()=>state),
    listArtifacts:vi.fn(async()=>data)} as unknown as Parameters<typeof verifyDraftVersion>[0];
  const check=()=>verifyDraftVersion(client,target,delivery,projectKey,item);
  return {client,detail,delivery,data,state,session,member,check};
}
it('pins an available candidate by folder identity, recipient session, run and head at transfer time',async()=>{
  const {client,check}=setup();
  await check();
  expect(client.workSessions).toHaveBeenCalledWith(dir,{type:'pinReview',id:target.id,projectKey,candidateId:runId,head});
  expect(client.workSessions).toHaveBeenCalledTimes(1);
});
const changes: [string,(s:ReturnType<typeof setup>)=>unknown][]=[
  ['project', ({state})=>state.projectKey='changed'],
  ['member', ({member})=>member.fingerprint='another'],
  ['session', ({session})=>session.id='another'],
  ['most recent work', ({session})=>session.rounds.push({...session.rounds[0],id:'later'})],
  ['review right', ({session})=>session.rounds[0].canReview=false],
  ['version', ({detail})=>detail.result.delivery.comparison!.head=base],
  ['check detail', ({detail})=>detail.result.delivery.verification.checks[0].detail='different'],
  ['file', ({data})=>data.items[0].revision='changed'],
  ['missing snapshot', ({data})=>data.items[0].availability='missing'],
];
it.each(changes)('rejects a change to %s before appending',async(_,change)=>{
  const s=setup();
  change(s);
  await expect(s.check()).rejects.toThrow(/已变更/);
});
it('does not pin an ordinary Lead draft as an active review',async()=>{
  const {client,delivery}=setup();
  await verifyDraftVersion(client,{dir,id:'lead',runId,kind:'lead'},delivery);
  await verifyDraftVersion(client,{dir,id:'lead',kind:'lead'});
  expect(client.workSessions).not.toHaveBeenCalled();
});
it('does not transfer an excerpt if even its truncated tail has sensitive content',()=>{
  expect(checkExcerpt('a'.repeat(1700)+'\npassword=not-a-real-secret')).toBeUndefined();
  expect(checkExcerpt('   ')).toBeUndefined();
  expect(checkExcerpt('a'.repeat(1599)+'🌱'+'z')).toMatch(/^a{1599}\n（仅附开头部分）$/);
  expect(checkExcerpt('  original  ')).toBe('  original  ');
});
it('keeps only the matching historical versions and never substitutes current files for a missing snapshot',()=>{
  const {data,delivery}=setup();
  const gone={...item,availability:'missing' as const};
  data.items=[gone,{...item,source:'current',runId:undefined},{...item,runId:'other'},{...item,dir:'/other'},
    {...item,source:'snapshot'},{...item,source:'before'}];
  expect(scopedArtifacts(data,{dir,runId}).map(a=>a.source)).toEqual(['candidate','before']);
  expect(filesForVersion(target,delivery,data)).toEqual([]);
  data.delivery!.comparison!.base=head;
  expect(filesForVersion(target,delivery,data)).toBeUndefined();
  expect(sameDelivery(data,delivery)).toBe(false);
});
it('validates generated assets against the destination and historical ones against the recorded source chat',()=>{
  const {data}=setup();
  const generated:Artifact={...item,source:'generated',assetId:'original',runId:undefined,conversationId:'current'};
  data.conversationId='recorded';
  data.items=[generated,{...generated,conversationId:'elsewhere'},{...item,conversationId:'recorded'},
    {...item,conversationId:'current'}];
  expect(scopedArtifacts(data,{dir,conversationId:'current'})).toEqual([generated]);
  expect(scopedArtifacts(data,{dir,runId,conversationId:'current'})).toEqual([{...item,conversationId:'recorded'}]);
  expect(sameArtifact(generated,{...generated,assetId:'new'})).toBe(false);
});
it('checks both ends of a patch while preserving old unversioned responses',()=>{
  const patch={text:'diff',truncated:false};
  expect(matchesPatch({base,head},patch)).toBe(true);
  expect(matchesPatch({base,head},{...patch,base,head})).toBe(true);
  expect(matchesPatch({base,head},{...patch,base:head,head})).toBe(false);
  expect(matchesPatch({base,head},{...patch,head})).toBe(false);
});
