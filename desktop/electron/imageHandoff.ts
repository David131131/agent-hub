import { createHash, randomUUID } from 'node:crypto';
import { checkFiles, imageFormat } from '../../src/core/attachments.js';
import { loadConfig } from '../../src/core/config.js';
import { leadRecipient } from '../../src/core/leadRecipient.js';
import { normalizePlan } from '../../src/core/plan.js';
import { validateSelection, type Upload } from '../../src/core/mediaTypes.js';
import { completeNativeImage } from '../../src/core/media.js';
import { leadIntent } from '../../src/core/leadIntent.js';
import { isAgentId, providerId, supportsRole, type AgentId } from '../../src/core/registry.js';
import { tr } from '../src/i18n/index.js';
import type { ReferencePin } from '../src/shared/references.js';
import type { ChatMessage, PendingImagePlan, Plan, WorkspaceState, CreativeReceipt } from '../src/shared/types.js';
import { resolveSealedChatFiles, sealChatFiles } from './referenceLibrary/index.js';
import { storeAsset } from './workspaces.js';

type Flow = NonNullable<CreativeReceipt['flow']>;
export type ImageDecision = 'cancel' | 'image' | 'develop';
export type ImageOffer = {
  dir: string; cid: string; userId: string; demandId: string; plan: Plan; references: ReferencePin[];
  artist: AgentId; prompt: string; input: string[]; signal: AbortSignal;
};
export type ImageApproval = {
  decision: ImageDecision;
  /** A single in-process capability. Never serialized or exposed to the renderer. */
  start?: (message: ChatMessage) => Promise<void>;
  authorizedAt?: number;
};
export type ProposeHandoff = (request: ImageOffer) => Promise<ImageApproval | undefined>;

export function imageFlow(plan: Plan, state: Flow['state']): Flow {
  return { state, tasks: plan.tasks.length,
    recipients: [...new Set(plan.tasks.flatMap(task => task.agent ? [task.agent] : []))] };
}

// A final response can contain only an image call. Retain the actual user
// instructions if they explicitly chose a single, unambiguous downstream
// developer. This never invents a second recipient, or a development task
// for a standalone art request.
export function followUpPlan(text: string, available: readonly AgentId[]): Plan | null {
  if (leadIntent(text) !== 'normal' || text.length > 14500 ||
      /[?？]|不用|不需要|不要(?:让|安排|再|开发|实现)|不(?:让|安排|开发|实现)|禁止|不必|无需(?:让|安排|再|开发|实现)|\b(?:no coding|don.t|do not|never|without (?:coding|developing))\b/iu.test(text)) return null;
  const plain = text.replace(/\x60\x60\x60[\s\S]*?(?:\x60\x60\x60|$)|\x60[^\x60\n]*\x60|^\s*>.*$|“[^”\n]*”|「[^」\n]*」|"[^"\n]*"/gm, ' ');
  // Only an affirmative, adjacent recipient + verb counts. Mentions in a
  // later sentence, read-only requests and countermanded tasks are not work.
  const next = plain.split(/然后|接着|之后|再让|再由|\b(?:then|afterwards|next)\b/iu).slice(1).join(' ').trim();
  if (!next || /(?:先别|暂缓|先不|暂不|暂时不|不准|只读|勿让|别让|别由|不要由|不得(?:让|安排|开发|实现)|稍后再议|等我(?:确认|通知)|(?:只|仅)(?:作|做|进行)?(?:评审|审查|评估|讨论|分析|规划)|\b(?:review only|only review|read.only|not yet|wait for|hold off)\b)/iu.test(next)) return null;
  const owner = /^[,，：:\s]*(?:只|仅)?(?:请|交给|交由|安排|让|由|请让|have|ask|assign(?: it)? to|let)?\s*@?(claude|codex|gemini|dsh|kimi)(?![a-z0-9_@.-])\s*(?:(?:负责|来|帮我|直接|继续|一个|一项|单独|独立|to|will)\s*){0,3}(?:开发(?!团队|人员)|实现|接入|集成|搭建|制作网页|制作网站|写代码|做网站|做网页|implement\b|develop\b|build\b|code\b|integrate\b)/iu.exec(next);
  if (!owner) return null;
  const rest=next.slice(owner[0].length).replace(/(?:本轮|刚才|刚刚|上述|这次)\s*(?:gemini|codex)\s*(?:生成的?|提供的?)?\s*(?:新图|原图|图片|插画|图像|海报|素材|封面)/giu,' ');
  if (/(?:^|[^a-z])@?(?:claude|codex|gemini|dsh|kimi)(?=$|[^a-z])/iu.test(rest)) return null;
  const candidates = available.filter(id => providerId(id) === owner[1].toLowerCase() && supportsRole(id, 'worker'));
  if (candidates.length !== 1) return null;
  const title = tr('使用新图完成后续开发');
  return { goal:title, summary:title, tasks:[{
    title, id:'develop', agent:candidates[0], type:'general', dependsOn:[],
    instructions:text, acceptance:tr('使用本轮新图，核对原始要求。不重复生成图片。'),
  }] };
}

const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const invalid = () => Error(tr('原需求、成员或项目已变化，无法恢复这份计划。'));
export function makeImageCheckpoint(state: WorkspaceState, projectKey: string, user: ChatMessage, artist: AgentId,
  plan: Plan, references: ReferencePin[], lead?: AgentId): ChatMessage {
  const clean = normalizePlan(plan).plan;
  if (!clean || user.role !== 'user' || !user.demandId || !state.messages.includes(user)) throw invalid();
  const pending: PendingImagePlan = { projectKey, conversationId:state.conversationId,
    userId:user.id, plan:clean, references, binding:'' };
  const message: ChatMessage = {
    id:randomUUID(), role:'lead', agent:lead, demandId:user.demandId, timestamp:new Date().toISOString(),
    content:tr('生图未完成，尚未派发后续开发任务。'),
    imageJob:{ agent:artist, status:'failed', flow:imageFlow(clean, 'waiting'),
      reason:'未收到可核验的图片。可以选择本次原图恢复已保存的开发计划。' },
    pendingImage:pending,
  };
  pending.binding = recoveryDigest(state, user, message);
  return message;
}

function recoveryDigest(state: WorkspaceState, user: ChatMessage, message: ChatMessage) {
  const { projectKey, conversationId, userId, plan, references } = message.pendingImage!;
  const artist = message.imageJob!.agent;
  const config = loadConfig(state.path);
  const members = [...new Set([artist, message.agent, ...plan.tasks.map(task=>task.agent)])]
    .filter((id): id is AgentId => id !== undefined);
  if (members.some(id => !isAgentId(id) || !config.enabledAgents.includes(id))) throw invalid();
  return digest([projectKey,conversationId,userId,message.id,user.demandId,user.content,user.files,artist,message.agent,
    plan,references,members.map(id => [id,leadRecipient(config,id).recipient.fingerprint])]);
}

/** Recovery is deliberately an import only. There is no retained permission,
 * model call, implicit retry or direct renderer access to paths or commands. */
export async function importForPlan(get:()=>WorkspaceState, identity:string, mid:string, file:Upload) {
  const original = get();
  const message = original.messages.find(m => m.id === mid);
  const pending = message?.pendingImage;
  if (!message || !pending || !message.imageJob || message.imageJob.status !== 'failed' ||
      message.imageJob.flow?.state !== 'waiting' || !message.demandId || message.role !== 'lead' ||
      message.plan || message.planDecision || message.coordinationId || pending.projectKey !== identity ||
      pending.conversationId !== original.conversationId) throw invalid();
  const { plan } = normalizePlan(pending.plan);
  const user = original.messages.slice(0, original.messages.indexOf(message)).reverse().find(m=>m.role==='user');
  if (!plan || !user || user.id !== pending.userId || user.demandId !== message.demandId ||
      pending.references.some(p=>!user.files?.some(f=>f.id===p.id && f.name===p.name && f.kind===p.kind && f.size===p.size))) throw invalid();
  const verify = () => {
    const now = get();
    if (now.conversationId !== original.conversationId || now.activity !== 'idle' ||
        !now.messages.includes(message) || !now.messages.includes(user) ||
        now.messages.some(m=>m!==message && m.role==='lead' && m.demandId===message.demandId && (m.plan || m.coordinationId)) ||
        recoveryDigest(now,user,message) !== pending.binding) throw invalid();
  };
  verify();
  checkFiles([file], 'chat');
  const bytes = Buffer.from(file.bytes);
  const ext = imageFormat(bytes);
  if (!ext || !completeNativeImage(bytes)) throw Error(tr('没有收到有效的 PNG、JPEG 或 WebP 图片。'));
  if (pending.references.length) {
    await resolveSealedChatFiles(original.path,identity,original.conversationId,pending.references);
    verify();
  }
  const name = 'selected-' + randomUUID().slice(0,8) + '.' + ext;
  const selected = {name,size:bytes.length};
  validateSelection([selected], 'chat');
  let references=pending.references;
  let content=tr('已用你选择的图片恢复开发计划。请核对分工后再执行。');
  try {
    validateSelection([selected,...references], 'chat');
  } catch {
    references=[];
    content+='\n\n'+tr('本次素材超过转交上限，仅附新生成的图片。其他原件可在素材库选择。');
  }
  const artifact = storeAsset(original,bytes,name,'image');
  const [pin] = await sealChatFiles(original.path, identity,original.conversationId,[artifact]);
  verify();
  const restored: ChatMessage = {
    ...message, pendingImage:undefined, artifact, plan, planDecision:'pending',
    content,
    imageJob:{...message.imageJob, reason:undefined, flow:{...imageFlow(plan,'recovered'), verifiedAt:Date.now()}},
    references:[pin,...references],
  };
  return { original:message, restored };
}
