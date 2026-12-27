import { createHash } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { runCommand } from '../../../src/core/exec.js';
import { objectId } from '../../../src/core/review.js';
import type { Check } from '../../../src/core/verification.js';
import type { Binding } from './coordination.js';
import { providerId, type AgentId } from '../../../src/core/registry.js';
import type { Upload } from '../../../src/core/mediaTypes.js';
import { assertProject, projectKey } from '../../../src/core/projectIdentity.js';

export interface ApprovedImageFile {
  copyFor?:AgentId;
  name:string;
  /** The file may be used for inspiration or transformed unless exact copying was requested. */
  exact:boolean;
  bytes:()=>Promise<Uint8Array>;
  /** Only the one original already approved for this same recipient. */
  companion?:()=>Promise<Uint8Array>;
}

// A renderer-supplied allowResources flag never authorizes a coordinator.
export function approvedCopy(binding:Binding | undefined, member:AgentId, files:Upload[]) {
  const pin=binding?.primaryImage;
  return !!pin && member===pin.copyFor && providerId(member)==='dsh' && files.length===1 && files[0].name===pin.name;
}

const declineCopy = /(?:无需|不要|不用|不必|不能|不应|不需要|禁止|不可|不再|别把|别将)[^，,。！？\n]{0,14}(?:原样|原图|原件|复制|拷贝)|\b(?:don't|don’t|do not|avoid|never|not to|without) (?:\w+ ){0,2}(?:copy|use|save|copying|using|saving)\b/iu;
export function requestsOriginal(text:string) {
  return !declineCopy.test(text) &&
    /(?:原样|按原字节|原封不动|字节一致).{0,8}(?:复制|使用|保存|放入|放到|保留|拷贝)|(?:复制|保留|拷贝).{0,8}(?:原图|原字节)|\b(?:byte[- ]for[- ]byte|unchanged original|(?:copy|use|save).{0,35}(?:unchanged|unmodified|as[- ]is))\b/iu.test(text);
}

// Only a joint, explicit instruction can extend a byte check to the reference.
// Reference sharing alone never makes it part of the deliverable.
export function requestsImagePair(text:string) {
  const referenceOnly=/(?:仅|只)(?:用于|用作|做|作|供)?参考|\b(?:reference only|only (?:as |for )?(?:a )?reference)\b/iu;
  if (!requestsOriginal(text) || referenceOnly.test(text)) return false;
  const pair=/(?<!\d)(?:两|2)(?:张|份|幅)(?:图片|图像|原图|原件|图|素材)|(?:新图|新横幅|主视觉|生成图)(?:与|和|及|、)(?:附件|随附|上传|参考图|原图|封面)(?:中|的|方形|专辑|图片|封面|原图|文件){0,6}/u;
  const exact=/(?:原样|按原字节|原封不动|字节一致)(?:分别|地)?(?:复制|使用|保存|放入|保留|拷贝)/u;
  return text.split(/[，,。！？；;!\n]/).some(part=>{
    const cn=pair.exec(part), action=exact.exec(part);
    if (cn && action) {
      const between=cn.index<action.index ? part.slice(cn.index+cn[0].length,action.index)
        : part.slice(action.index+action[0].length,cn.index);
      if (/^(?:都|均|一并|分别|同时|全部|一起|这|上述|这次|所选|\s){0,5}$/u.test(between)) return true;
    }
    return /\b(?:copy|save|use) (?:both|the two) (?:original )?images (?:unchanged|unmodified|as[- ]is|byte[- ]for[- ]byte)\b/i.test(part);
  });
}

// Compare the immutable tree rather than following paths in the running app.
// A blob match attests only to inclusion, not whether the image looks right.
export async function verifyOriginal(root:string,head:string,bytes:Uint8Array,signal:AbortSignal):Promise<Check> {
  return (await verifyOriginals(root,head,[bytes],signal))[0];
}

export async function verifyOriginals(root:string,head:string,images:Uint8Array[],signal:AbortSignal):Promise<Check[]> {
  const skipped=images.map((_,i):Check=>({name:i?'随附图片原件':'新图原件',state:'skipped',detail:'无法核对候选中的图片原件'}));
  if (!objectId.test(head) || images.some(b=>!b.length)) return skipped;
  const limit=2*1024*1024;
  const tree=await runCommand('git',['--no-replace-objects','ls-tree','-rz','--full-tree',head],{
    cwd:root, maxOutputChars:limit,timeoutMs:8000,signal,
  });
  signal.throwIfAborted();
  if(tree.exitCode!==0 || tree.timedOut || tree.stdout.length>=limit || !tree.stdout.endsWith('\0'))return skipped;
  const blobs=new Set<string>();
  for(const row of tree.stdout.split('\0')){
    const match=/^100(?:644|755) blob ([a-f0-9]+)\t(.+)$/iu.exec(row);
    if(match && /\.(?:png|jpe?g|webp)$/i.test(match[2])) blobs.add(match[1]);
  }
  return images.map((bytes,i):Check=>{
    const name=skipped[i].name;
    const blob=createHash(head.length===64?'sha256':'sha1')
      .update('blob '+bytes.byteLength+'\0').update(bytes).digest('hex');
    return blobs.has(blob)
      ? {name,state:'passed',detail:'候选中包含与本轮图片字节一致的原件，显示效果需另行核对'}
      : {name,state:'failed',detail:'未在候选文件中找到本次要求的原图'};
  });
}

export async function checkAssets(binding:Binding,root:string,head:string,checks:Check[],
  signal:AbortSignal,progress:(s:string)=>void, browser:boolean) {
  const key=projectKey(root);
  if (binding.primaryImage?.exact) {
    const images=[await binding.primaryImage.bytes()];
    signal.throwIfAborted();
    if (binding.primaryImage.companion) images.push(await binding.primaryImage.companion());
    signal.throwIfAborted();
    assertProject(root,key);
    checks.push(...await verifyOriginals(root,head,images,signal));
  }
  if(!browser || !binding.batchPage || !lstatSync(join(root,'index.html'),{throwIfNoEntry:false})?.isFile() ||
     lstatSync(join(root,'package.json'),{throwIfNoEntry:false}))return;
  progress('批量检查静态页面');
  try {
    signal.throwIfAborted();
    assertProject(root,key);
    const results=await binding.batchPage({root,signal,progress,...(binding.extendedPage === true ? {extended:true} : {})});
    if(!results.length) throw Error();
    checks.push(...results);
  } catch {
    signal.throwIfAborted();
    checks.push({name:'页面验收 · 布局',state:'skipped',detail:'页面检查未完成，需手动核对'});
  }
  assertProject(root,key);
}
