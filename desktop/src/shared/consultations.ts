import type { AgentId, WorkspaceState, AgentSnapshot } from './types.js';
import type { Upload } from '../../../src/core/mediaTypes.js';

export interface ConsultationMember {
  id: AgentId;
  name: string;
  model?: string;
  service?: string;
  fingerprint: string;
  engine: 'native' | 'local' | 'api';
  continuation: 'native' | 'transcript';
  images: boolean;
  blocked?: string;
}
export interface ConsultationMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  at: number;
  tokens?: number;
  files?: string[];
}
// Kept locally with the discussion. Never part of the member's prompt or session.
export interface ReviewSource {
  projectKey: string;
  sessionId: string;
  member: AgentId;
  fingerprint: string;
  candidateId: string;
  head: string;
}
export interface ConsultationTopic {
  reviewSource?: ReviewSource;
  id: string;
  title: string;
  member: ConsultationMember;
  messages: ConsultationMessage[];
  draft: string;
  updated: number;
  phase: 'idle' | 'queued' | 'running' | 'stopping' | 'stopped' | 'failed' | 'interrupted';
  requestId?: string;
  note?: string;
  calls: number;
  tokens?: number;
}
export interface ConsultationState {
  projectKey: string;
  revision: number;
  members: ConsultationMember[];
  topics: ConsultationTopic[];
  warning?: string;
}
export type ConsultationCommand =
  | {type:'list'}
  | ({ projectKey: string } & (
    | {type:'create'; member:AgentId; fingerprint:string; reviewSource?:ReviewSource}
    | {type:'verifyReviewQuote'; id:string; messageId:string; text:string}
    | {type:'rename'; id:string; title:string}
    | {type:'delete'; id:string}
    | {type:'draft'; id:string; text:string}
    | {type:'send'; id:string; fingerprint:string; text:string; files?:Upload[]}
    | {type:'stop'; id:string; requestId:string}
  ));
export interface ConsultationClient {
  consultations(dir:string, command:ConsultationCommand): Promise<ConsultationState>;
  onConsultations(fn:(dir:string)=>void):()=>void;
}
export interface ConsultationProps {
  sessionDock?: HTMLElement | null;
  focus?: {id:string; nonce:number};
  dir:string;
  client:ConsultationClient;
  workspace:WorkspaceState;
  statuses:AgentSnapshot[];
  onBringBack:(text:string)=>void;
  onBoard:()=>void;
  children: import('react').ReactNode;
}
