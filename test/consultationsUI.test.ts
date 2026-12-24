import { describe, expect, it } from 'vitest';
import {
  acceptState, attribution, binding, busy, checkFiles, matches, memberDetail, taskSources, workers,
} from '../desktop/src/components/consultations/model.js';
import type { ConsultationMember, ConsultationState, ConsultationTopic } from '../desktop/src/shared/consultations.js';
import type { WorkspaceState } from '../desktop/src/shared/types.js';

const member: ConsultationMember = {
  id: 'codex@alice', name: 'Alice', model: 'custom', fingerprint: 'one', engine: 'native', continuation: 'native', images: true,
};
const topic: ConsultationTopic = {
  member, id: 't', title: '布局', updated: 1, phase: 'idle', draft: '', calls: 0,
  messages: [{ id: 'm', role: 'assistant', text: '检查最小窗口', at: 42 }],
};
const state: ConsultationState = {projectKey: 'project', revision: 5, members: [member], topics: [topic]};

describe('independent member conversations', () => {
  it('finds topics by exact member identity, title, messages and model', () => {
    for (const q of ['CODEx@Alice', ' Alice ', '布局', '最小窗口', 'CUSTOM']) expect(matches(topic, q)).toBe(true);
    expect(matches(topic, 'private')).toBe(false);
  });

  it('never rebinds older topics to a replacement, namesake or different provider account', () => {
    expect(binding(topic, state).obsolete).toBe(false);
    for (const other of [{...member, id: 'codex@bob' as const}, {...member, fingerprint:'changed'}]) {
      expect(binding(topic, {...state, members:[other]}).obsolete).toBe(true);
    }
    expect(binding(topic, {...state, members: []}).reason).toContain('移除');
    expect(binding(topic, {...state, members:[{...member,blocked:'额度不足'}]}).reason).toBe('额度不足');
  });

  it('does not claim a member was removed when budget or configuration is unavailable', () => {
    const result = binding(topic, {...state, members:[], warning:'预算暂不可用'});
    expect(result.obsolete).toBe(true);
    expect(result.reason).toContain('暂不能确认');
    expect(result.reason).not.toContain('已移除');
    expect(result.badge).toBe('待核对');
  });

  it('does not imply native continuation when a native member only receives recent transcript', () => {
    expect(memberDetail({...member,continuation:'transcript'})).toContain('按历史续接');
    expect(memberDetail({...member,engine:'api',continuation:'transcript'})).not.toContain('原生');
    expect(memberDetail(member)).toContain('原生续接');
  });

  it('counts queueing and stopping as active, but never resumes failure or interrupted automatically', () => {
    for (const phase of ['running','queued','stopping'] as const) expect(busy({...topic,phase})).toBe(true);
    for (const phase of ['failed','interrupted','stopped','idle'] as const) expect(busy({...topic,phase})).toBe(false);
  });

  it('blocks stale responses including same-directory reinitialization', () => {
    expect(acceptState(state,{...state, revision:4},true,false)).toBe(false);
    expect(acceptState(state,state,true,true)).toBe(false);
    expect(acceptState(state,{...state,revision:6},false,true)).toBe(true);
    const next={...state,projectKey:'other',revision:1};
    expect(acceptState(state,next,true,false)).toBe(true);
    expect(acceptState(next,state,false,false)).toBe(false);
    expect(acceptState(next,state,true,true)).toBe(false);
  });

  it('accepts only explicit text or supported images with the shared media constraints', () => {
    const file = (name:string,size=18) => ({name,size});
    expect(() => checkFiles([file('hello.tsx'),file('图.png')],true)).not.toThrow();
    expect(() => checkFiles([file('hello.jpg')],false)).toThrow();
    for (const bad of ['a.wav','a.pdf','../a.ts','a.mp4']) expect(() => checkFiles([file(bad)],true)).toThrow();
    expect(() => checkFiles([file('a.md',49*1024)],true)).toThrow();
    expect(() => checkFiles(Array(5).fill(file('a.txt')),true)).toThrow();
  });

  it('identifies the recorded member and project without disclosing directories or guessing a candidate', () => {
    for (const dir of ['/private/projects/Demo/',String.raw`C:\private\Demo`]) {
      expect(attribution(member,dir)).toBe('【独立咨询 · Alice · custom · 原项目 Demo】');
    }
    expect(attribution({...member,model:undefined},'/Demo')).toContain('模型未记录');
  });

  it('includes only task title, status and run number, separate from worker activity', () => {
    const workspace = {runId:'r1',activity:'running',liveTasks:[
      { task:{id:'t1',title:'检查布局',instructions:'sensitive'}, status:'running', output:'private',control:{phase:'paused',reason:'private'} },
      { task:{id:'t2',title:'校验'},status:'done',output:'private' },
    ]} as unknown as WorkspaceState;
    expect(workers(workspace)).toHaveLength(1);
    expect(workers({...workspace,activity:'idle'})).toEqual([]);
    expect(taskSources(workspace)[0].text).toBe('任务　检查布局\n状态　已暂停\n运行号　r1');
    expect(JSON.stringify(taskSources(workspace))).not.toMatch(/sensitive|private/);
  });
});
