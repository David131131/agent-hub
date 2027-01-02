import { tr } from '../../i18n/index.js';
import { isProvider, type ProviderId } from '../../shared/types.js';
import type { StarterReply } from '../../shared/gettingStarted.js';

const introKey = 'agent-hub-setup-view';
const sampleKey = 'agent-hub-starter';
export type IntroState = { deferred?:boolean; selection?:ProviderId };
export type SampleState = { projectKey:string; isGit:boolean; gitTimedOut?:true };

function read(key:string):unknown {
  try { return JSON.parse(localStorage.getItem(key) ?? 'null'); }
  catch { return null; }
}

export function initialIntro():IntroState {
  const state = read(introKey) as Partial<IntroState>|null;
  return { deferred:state?.deferred===true,
    selection:typeof state?.selection==='string' && isProvider(state.selection) ? state.selection : undefined };
}

export function rememberIntro(state?:IntroState) {
  try {
    if (state) localStorage.setItem(introKey,JSON.stringify({deferred:!!state.deferred,selection:state.selection}));
    else localStorage.removeItem(introKey);
  } catch { /* A denied preference write cannot count as verification. */ }
}

export function initialSample():SampleState|undefined {
  const saved = read(sampleKey) as Partial<SampleState>|null;
  if (typeof saved?.projectKey!=='string' || !/^[a-f0-9]{64}$/.test(saved.projectKey) || typeof saved.isGit!=='boolean') return;
  return {projectKey:saved.projectKey,isGit:saved.isGit,
    ...(!saved.isGit && saved.gitTimedOut===true && {gitTimedOut:true as const})};
}

export function rememberSample(state?:SampleState) {
  try {
    if (state) localStorage.setItem(sampleKey,JSON.stringify({projectKey:state.projectKey,isGit:state.isGit,
      gitTimedOut:!state.isGit && state.gitTimedOut===true ? true : undefined}));
    else localStorage.removeItem(sampleKey);
  } catch { /* The project can still be used in this window. */ }
}

export class StarterError extends Error {
  name = 'StarterError';
  constructor(code: Exclude<Extract<StarterReply,{ok:false}>['reason'],'cancelled'>) {
    super(code === 'nested' ? tr("请选择现有 Git 仓库之外的文件夹，避免把示例添加到其他项目。") :
      code === 'location' ? tr("请选择可写的本机文件夹，再创建示例。") :
      code === 'register' ? tr("示例已创建，未能自动打开。请从「新建或导入项目」选择刚创建的文件夹。") :
      code === 'busy' ? tr("正在选择文件夹，请先完成当前操作。") :
      tr("未能创建示例，请检查可用空间和文件夹权限。"));
  }
}

// Bound the wait in the guide. The outstanding native read may finish later,
// but cannot replace a subsequent scan or count as a connection test.
export async function setupDeadline<T>(read: Promise<T>, ms=15000): Promise<T> {
  let timer: ReturnType<typeof setTimeout>|undefined;
  try {
    return await Promise.race([read, new Promise<never>((_,reject) => {
      timer=setTimeout(()=>reject(new Error(tr("检测超时，请稍后重试。"))), ms);
    })]);
  } finally { clearTimeout(timer); }
}

export function starterMessage(error:unknown) {
  return error instanceof StarterError ? error.message : tr("无法打开示例项目，请稍后重试。");
}
