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
}

// A renderer-supplied allowResources flag never authorizes a coordinator.
export function approvedCopy(binding:Binding | undefined, member:AgentId, files:Upload[]) {
  const pin=binding?.primaryImage;
  return !!pin && member===pin.copyFor && providerId(member)==='dsh' && files.length===1 && files[0].name===pin.name;
}

export function requestsOriginal(text:string) {
  return !/(?:无需|不要|不用|不必|禁止).{0,6}(?:原样|原图|原件|复制)|\b(?:don't|do not|avoid) (?:copy|use)/iu.test(text) &&
    /(?:原样|按原字节|原封不动|字节一致).{0,8}(?:复制|使用|保存|放入|放到|保留|拷贝)|(?:复制|保留|拷贝).{0,8}(?:原图|原字节)|\b(?:byte[- ]for[- ]byte|unchanged original|(?:copy|use|save).{0,35}(?:unchanged|unmodified|as[- ]is))\b/iu.test(text);
}

// Compare the immutable tree rather than following paths in the running app.
// A blob match attests only to inclusion, not whether the image looks right.
export async function verifyOriginal(root:string,head:string,bytes:Uint8Array,signal:AbortSignal):Promise<Check> {
  const name='新图原件';
  const skipped:Check={name,state:'skipped',detail:'无法核对候选中的图片原件'};
  if (!objectId.test(head) || !bytes.length) return skipped;
  const blob=createHash(head.length===64?'sha256':'sha1')
    .update('blob '+bytes.byteLength+'\0').update(bytes).digest('hex');
  const limit=2*1024*1024;
  const tree=await runCommand('git',['--no-replace-objects','ls-tree','-rz','--full-tree',head],{
    cwd:root, maxOutputChars:limit,timeoutMs:8000,signal,
  });
  signal.throwIfAborted();
  if(tree.exitCode!==0 || tree.timedOut || tree.stdout.length>=limit || !tree.stdout.endsWith('\0'))return skipped;
  for(const row of tree.stdout.split('\0')){
    const match=/^100(?:644|755) blob ([a-f0-9]+)\t(.+)$/iu.exec(row);
    if(match?.[1]===blob && /\.(?:png|jpe?g|webp)$/i.test(match[2]))
      return {name,state:'passed',detail:'候选中包含与本轮图片字节一致的原件，显示效果需另行核对'};
  }
  return {name,state:'failed',detail:'未在候选文件中找到本次要求的原图'};
}

export async function checkAssets(binding:Binding,root:string,head:string,checks:Check[],
  signal:AbortSignal,progress:(s:string)=>void, browser:boolean) {
  const key=projectKey(root);
  if (binding.primaryImage?.exact) {
    const bytes=await binding.primaryImage.bytes();
    signal.throwIfAborted();
    assertProject(root,key);
    checks.push(await verifyOriginal(root,head,bytes,signal));
  }
  if(!browser || !binding.batchPage || !lstatSync(join(root,'index.html'),{throwIfNoEntry:false})?.isFile() ||
     lstatSync(join(root,'package.json'),{throwIfNoEntry:false}))return;
  progress('批量检查静态页面');
  try {
    signal.throwIfAborted();
    assertProject(root,key);
    const results=await binding.batchPage({root,signal,progress});
    if(!results.length) throw Error();
    checks.push(...results);
  } catch {
    signal.throwIfAborted();
    checks.push({name:'页面验收 · 布局',state:'skipped',detail:'页面检查未完成，需手动核对'});
  }
  assertProject(root,key);
}
