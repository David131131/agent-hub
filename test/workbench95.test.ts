import { describe, expect, it, vi } from 'vitest';
import { emptyFilters, nextCursor, searchRequest } from '../desktop/src/components/workbench/searchModel.js';
import { teamDesks } from '../desktop/src/components/pixel/teamDesks.js';
import type { HelpCard, HubConfig, LiveTaskRecord, WorkspaceState } from '../desktop/src/shared/types.js';
import type { WorkProgress, WorkSession } from '../desktop/src/shared/workSessions.js';

describe('Workspace search',()=>{
  it('passes the offset and only active filters with local calendar bounds',()=>{
    const now=new Date(2026,2,11,23,59);
    expect(searchRequest('  项目  ',emptyFilters,0,now)).toEqual({query:'项目',offset:0});
    expect(searchRequest('  ',{kind:'work',status:'waiting',member:'Codex · UI',time:'week'},50,now))
      .toEqual({query:'',offset:50,kind:'work',status:'waiting',member:'Codex · UI',since:new Date(2026,2,5).getTime()});
    expect(searchRequest('',{...emptyFilters,time:'today'},0,now).since).toBe(new Date(2026,2,11).getTime());
    expect(searchRequest('',{...emptyFilters,time:'month'},0,now).since).toBe(new Date(2026,1,10).getTime());
  });
  it('keeps the keyboard selection inside the current page',()=>{
    expect(nextCursor(0,'ArrowUp',0)).toBe(0);
    expect(nextCursor(0,'ArrowUp',50)).toBe(49);
    expect(nextCursor(49,'ArrowDown',50)).toBe(0);
    expect(nextCursor(49,'',3)).toBe(2);
  });
});

describe('Team activity destinations',()=>{
  const config:Pick<HubConfig,'enabledAgents'|'lead'|'reviewer'>={enabledAgents:['codex'],lead:'codex',reviewer:'codex'};
  const task=(id:string)=>({agent:'codex',status:'running',task:{id,title:'Task '+id}} as LiveTaskRecord);
  const request:HelpCard={runId:'active',id:'choose',phase:'waiting',created:1,
    query:{kind:'input',question:'Which file?'},participants:[{taskId:'two',agent:'codex',title:'Task two'}]};
  it('retains two destinations on one desk and prioritizes the active request over typing',()=>{
    const locate=vi.fn(),onOpen=vi.fn();
    const workspace={activity:'running',runId:'active',liveTasks:[task('one'),task('two')],
      requests:[{...request,id:'old',runId:'old'},request]} as WorkspaceState;
    const [desk]=teamDesks(config,{workspace,onOpen,locate});
    expect(desk).toMatchObject({seated:false,activeCount:1,status:'queued'});
    expect(desk.activities?.map(a=>[a.title,a.waiting])).toEqual([['Task one',false],['Task two',true]]);
    desk.open();
    desk.activities?.[0].open();
    expect(locate.mock.calls).toEqual([[{runId:'active',taskId:'two',requestId:'choose'}],
      [{runId:'active',taskId:'one',requestId:undefined}]]);
    expect(onOpen).not.toHaveBeenCalled();
  });
  it('deduplicates work progress, excludes historical rounds and routes each live session once',()=>{
    const onOpen=vi.fn();
    const workspace={activity:'idle'} as WorkspaceState;
    const sessions=['running','waiting','published'].map((phase,i)=>({id:'s'+i,member:{id:'codex'},title:'Job '+i,
      rounds:[{phase,id:'r'+i,activity:['phase 1','phase 2']}]})) as WorkSession[];
    const progress={id:'s0',member:'codex',requestId:'r0',title:'Job 0',message:'phase 2'} as WorkProgress;
    const [desk]=teamDesks(config,{workspace,sessions,progress,onOpen});
    expect(desk.activeCount).toBe(1);
    expect(desk.activities?.map(a=>[a.detail,a.waiting])).toEqual([['phase 2',false],['phase 2',true]]);
    desk.activities?.forEach(row=>row.open());
    expect(onOpen.mock.calls).toEqual([[{kind:'work',id:'s0'}],[{kind:'work',id:'s1'}]]);
  });
});
