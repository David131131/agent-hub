import { createHash } from 'node:crypto';
import { providerId } from '../../src/core/registry.js';
import { supportsConsultationResume } from '../../src/core/consultations/index.js';
import { validCodexTotals, type CodexTotals, type CodexMeter } from '../../src/core/workSessions/native/codexUsage.js';
import { uuid } from '../../src/core/workSessions/native/codex.js';
import type { AgentStatus } from '../../src/core/types.js';
import type { ConsultationCommand, ConsultationTopic } from '../src/shared/consultations.js';
import type { NativeBaseline, StoredTopic } from './consultationStore.js';

type Send = Extract<ConsultationCommand, { type:'send' }>;
export type Selection = Pick<Send,'context'> & { version?:string };
export function clientVersion(statuses:AgentStatus[], agent: AgentStatus['id']) {
  const base=providerId(agent);
  const status=statuses.find(s=>s.id===agent) ?? statuses.find(s=>s.id===base);
  return base==='codex' && status?.installed && status.auth!=='missing' &&
    supportsConsultationResume(agent,status.version) ? status.version : undefined;
}

// This is a consistency check on locally stored data, not a credential.
// Include the counters so a stale total cannot be moved to a different thread.
export function bindConsultation(key:string, topic:ConsultationTopic, version:string, thread:string, total?: CodexTotals):NativeBaseline {
  const counters=total && [total.tokens,total.input,total.output,total.cacheRead,total.reasoning];
  const {id, fingerprint}=topic.member;
  const binding=createHash('sha256').update(JSON.stringify(
    ['consultation','readonly',key,topic.id,id,fingerprint,version,thread,counters]
  )).digest('hex');
  return {version, binding, total};
}
export function matchesThread(entry:StoredTopic, version?:string) {
  const {codex,topic,projectKey,resumeId}=entry;
  return !!(version && codex && version===codex.version && resumeId && uuid(resumeId) &&
    (!codex.total || validCodexTotals(codex.total)) &&
    bindConsultation(projectKey,topic,version,resumeId,codex.total).binding===codex.binding);
}
export function selectContext(entry:StoredTopic, version:string|undefined, context:Send['context']) {
  const codex=providerId(entry.topic.member.id)==='codex';
  const prior=entry.resumeId;
  if (context==='resume' || context==='native') {
    if (!codex || !version || !supportsConsultationResume(entry.topic.member.id, version) ||
        (context==='resume' ? !matchesThread(entry,version) : !!prior))
      throw Error('无法核对原生会话，请刷新后重新选择上下文。');
    const meter:CodexMeter={version,thread:prior,total:prior ? entry.codex?.total : undefined};
    return {meter,resumeId:prior};
  }
  // Other official clients retain their existing native behavior. A renderer
  // cannot redirect an active conversation to another transport.
  if ((context && entry.topic.member.continuation==='native' && !codex) || (!context && codex && prior))
    throw Error('话题状态已变化，请核对后再发送。');
  return {meter:undefined,resumeId:codex ? undefined : prior};
}
