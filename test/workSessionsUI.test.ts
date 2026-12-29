import { describe, expect, it } from 'vitest';
import type { WorkRound, WorkSession, WorkState } from '../desktop/src/shared/workSessions.js';
import { active, blockReason, currentCandidate, elapsedLabel, findWork, matching, modelLabel, runCommand, sameTarget, usage } from '../desktop/src/components/workSessions/model.js';

const session: WorkSession = {
  id:'work', member:{id:'codex@left',label:'Codex · Left',engine:'native',resume:'native',fingerprint:'left-1'},
  title:'活跃项目',draft:'',rounds:[],updated:1,
};
const state: WorkState = {projectKey:'P',revision:1,sessions:[session],members:[session.member],remaining:2};
const round: WorkRound = {id:'run-1',taskId:'task-1',prompt:'添加项目筛选',phase:'pending',message:'',
  started:1,head:'abcdef012345',activity:[],files:[],checks:[],canReview:true};
const later: WorkSession = {...session,candidateId:round.id,rounds:[round,{...round,id:'run-2',phase:'failed',head:undefined}]};

describe('work sessions UI', () => {
  it('shows elapsed time without negative values when the clock moves backwards', () => {
    expect(elapsedLabel(2000, 1000)).toBe('0 秒');
    expect(elapsedLabel(2000, 61999)).toBe('59 秒');
    expect(elapsedLabel(2000, 75000)).toBe('1 分 13 秒');
  });
  it('uses only the approved command fields on a first run', () => {
    expect(runCommand(state,session,'修改')).toEqual({type:'run',id:'work',projectKey:'P',text:'修改',fingerprint:'left-1'});
    expect(() => runCommand(state,session,'  ')).toThrow();
    expect(() => runCommand(state,session,'字'.repeat(16001))).toThrow();
  });

  it('continues the earlier preserved candidate after a failed round and binds the most recent attempt', () => {
    expect(currentCandidate(later)).toBe(round);
    expect(runCommand({...state,sessions:[later]},later,'继续')).toMatchObject({lastId:'run-2',candidateId:'run-1'});
    expect(runCommand(state,{...later,candidateId:undefined},'再改')).not.toHaveProperty('candidateId');
  });

  it('keeps notes local when a retained candidate closes, including before a shortcut dispatch', () => {
    for (const phase of ['published','discarded','reverted'] as const) {
      const closed = {...later, rounds:[{...round, phase}, later.rounds[1]]};
      expect(sameTarget(later, closed)).toBe(false);
      expect(blockReason(state, closed)).toBeTruthy();
      expect(() => runCommand(state, closed, 'local note')).toThrow();
    }
    const changed = {...later, rounds:[{...round,head:'another-head'}, later.rounds[1]]};
    expect(sameTarget(later,changed)).toBe(false);
  });

  it('rejects stale member, version, request and session even when their labels match', () => {
    for (const changed of [
      {...later,id:'replacement'}, {...later,candidateId:'other'}, {...later,rounds:[round]},
      {...later,member:{...later.member,fingerprint:'new'}},
      {...later,member:{...later.member,id:'codex@right' as const}},
    ]) expect(sameTarget(later,changed)).toBe(false);
    expect(sameTarget(later,{...later,draft:'草稿'})).toBe(true);
  });

  it('never runs another turn while confirmation, execution, waiting, checks or stopping are active', () => {
    for (const phase of ['confirming','running','waiting','checking','stopping'] as const) {
      const item={...round,phase};
      expect(active(item)).toBe(true);
      expect(() => runCommand(state,{...session,rounds:[item]},'下一轮')).toThrow();
    }
    for (const phase of ['pending','failed','discarded','reverted','published','interrupted','stopped'] as const)
      expect(active({...round,phase})).toBe(false);
  });

  it('honors blocking decisions and remaining budget without reassigning work', () => {
    for (const patch of [{remaining:0},{busy:'正在审阅'},{members:[]},{members:[{...session.member,blocked:'无法写入'}]},
      {members:[{...session.member,fingerprint:'changed'}]}])
      expect(() => runCommand({...state,...patch},session,'修改')).toThrow();
    expect(blockReason({...state,warning:'预算',members:[]},session)).toContain('暂时无法确认');
    expect(blockReason(state,{...session,blocked:'已过期'})).toBe('已过期');
    expect(blockReason({...state,remaining:undefined},session)).toBeUndefined();
  });

  it('locates the exact session and searches task, description and member', () => {
    expect(findWork([later],'work')).toBe(later);
    expect(findWork([later],'run-1')).toBe(later);
    expect(findWork([later],'gone')).toBeUndefined();
    for (const q of ['codex','项目','task-1','筛选','RUN-2']) expect(matching(later,q)).toBe(true);
  });

  it('distinguishes provider capabilities and never estimates actual usage', () => {
    expect(modelLabel(session.member)).toContain('原生 CLI');
    expect(modelLabel({...session.member,engine:'hub',resume:'history'})).toBe('Hub 工具 · 按历史继续');
    expect(usage(round)).toBe('调用次数未记录 · Token 未上报');
    expect(usage({...round,phase:'running'})).toContain('结束后汇总');
    expect(usage({...round,phase:'waiting',calls:1})).toBe('1 次调用 · 等待 Token 回报');
    expect(usage({...round,phase:'checking',tokens:0})).toBe('0 Token');
    expect(usage({...round,phase:'failed'})).toBe('调用次数未记录 · Token 未上报');
    expect(usage({...round,calls:1,tokens:0})).toBe('1 次调用 · 0 Token');
  });
});
