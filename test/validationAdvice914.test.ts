import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { git, makeRepo, MockAdapter, tempDir } from './helpers.js';
import { ConfigSchema, executePlan, normalizePlan } from '../src/core/index.js';
import { saveSkills } from '../src/core/leadSkills/index.js';
import { validationAdvice } from '../src/core/validationAdvice.js';
import { canHostHub, type AgentId } from '../src/core/registry.js';
import { reviewPrompt } from '../src/core/prompts.js';
import { requestsImagePair, requestsOriginal, verifyOriginal, verifyOriginals } from '../desktop/electron/workSessions/assetChecks.js';
import { verificationFeedback } from '../src/core/verification914/feedback.js';
import { problem } from '../desktop/electron/workSessions/autonomy/failure.js';

let home: string;
beforeEach(() => {
  home=tempDir();
  vi.stubEnv('AGENT_HUB_HOME',home);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home,{recursive:true,force:true});
});

it.each([
  ['claude', '合并关联读取'],
  ['codex@studio', '只取失败片段'],
  ['gemini', '避免重读大附件'],
  ['dsh', '避免反复列目录'],
] as const)('keeps %s in its native engine while offering bounded self-check hints', (id,hint) => {
  expect(canHostHub(id)).toBe(false);
  const copy=validationAdvice(id,'开发网站',{checks:true,page:true,image:true});
  expect(copy).toContain(hint);
  expect(copy).toContain('保留用户指定的测试');
  expect(copy).toContain('7 种尺寸');
  expect(copy).toContain('其余关键行为尽量一次批查');
  expect(copy).toContain('项目必测项');
  expect(copy).toContain(id==='dsh'?'仅供复制':'图片 1');
  if (id!=='dsh') expect(copy).toContain('其余附件按用户指定用途');
  expect(copy.length).toBeLessThan(240);
  expect(validationAdvice(id,'整理文案',{checks:true})).toBe('');
  expect(validationAdvice(id,'web',{checks:false,page:true})).toBe('');
  expect(validationAdvice(id,'web',{checks:true})).not.toContain('7 种尺寸');
  expect(validationAdvice(id,'web',{checks:true})).not.toContain('无须重复');
});
it.each(['ollama','lmstudio','compatible'] as AgentId[])('limits %s hints to granted Hub tools',id => {
  expect(canHostHub(id)).toBe(true);
  const text=validationAdvice(id,'verify tests',{checks:true});
  expect(text).toContain('已授权工具');
  expect(text).not.toContain('原生工具');
});
it('keeps Kimi and standalone text reviews evidence-only',()=>{
  expect(validationAdvice('kimi','review website',{checks:true,repair:true})).toBe('');
  const plan={summary:'站点',goal:'网站',tasks:[]};
  for(const reviewer of ['kimi','ollama','compatible'] as AgentId[]) {
    const text=reviewPrompt(plan,[],false,false,reviewer);
    expect(text).toContain('不声称读过项目文件或执行过命令');
  }
  expect(reviewPrompt(plan,[],false,false,'gemini')).toContain('按需只读核对');
});
it('stops a discarded repair at the same host-owned static failure, without switching workers', async()=>{
  const dir=makeRepo();
  try {
    const plan=normalizePlan({tasks:[{id:'site',type:'frontend',title:'site',agent:'codex',instructions:'write a page'}]}).plan!;
    const codex=new MockAdapter('codex',(_,opts)=>{
      writeFileSync(join(opts.cwd,'index.html'),'<img src="missing.png">');
      return {text:'saved'};
    });
    const claude=new MockAdapter('claude',()=>({ok:false,error:'unexpected dispatch'}));
    const result=await executePlan(plan,{cwd:dir,config:ConfigSchema.parse({verification:{maxRepairRounds:2}}),
      adapters:{codex,claude},overrides:{site:'codex'},available:new Set<AgentId>(['codex','claude'])});
    expect(result.delivery?.verification.status,JSON.stringify([result.delivery,result.results])).toBe('failed');
    expect(result.delivery?.verification.repairs.map(r=>r.agent)).toEqual(['codex']);
    expect(claude.calls).toHaveLength(0);
    expect(result.delivery?.published).toBe(false);
  } finally {
    rmSync(dir,{recursive:true,force:true});
  }
},60000);
it('respects disabled hints and still identifies the approved file',()=>{
  saveSkills({disabled:['efficient-validation','targeted-repair'],preference:''});
  const reply=validationAdvice('codex','网站',{checks:true,image:true,repair:true,page:true});
  expect(reply).toContain('图片 1');
  expect(reply).not.toMatch(/7 种尺寸|聚焦失败|工具检查/);
});
it.each([
  ['把生成的新图和附件的方形封面原样复制到开发副本。不要安装依赖。',true],
  ['把两张图都原样保留',true],
  ['请原样复制两张图片',true],
  ['Please copy both images as-is.',true],
  ['Use the two images unchanged.',true],
  ['使用新图做页面。仅原样复制新图，不要复制附件。',false],
  ['两张图做参考，原样复制生成图',false],
  ['附件仅供参考。两张图原样复制',false],
  ['只要求新图原样复制，原附件可以转换。',false],
  ['Do not copy both images as-is.',false],
  ['Never copy both images as-is.',false],
  ['Do not save both images unchanged.',false],
  ['Copy the banner as-is. The other upload is for reference only.',false],
  ['不能把两张图原样复制',false],
  ['无需将新图与封面原样复制',false],
  ['12张图片原样复制',false],
] as const)('limits the paired check to an explicit joint request, %s', (text,want)=>{
  expect(requestsImagePair(text)).toBe(want);
});
it('checks the two distinct blobs against one commit and names only the missing original for repair',async()=>{
  const dir=makeRepo();
  try {
    const a=Buffer.from('banner'), b=Buffer.from('cover');
    const signal=new AbortController().signal;
    writeFileSync(join(dir,'banner.jpg'),a);
    writeFileSync(join(dir,'cover.jpg'),a);
    git(dir,'add','banner.jpg','cover.jpg');
    git(dir,'commit','-m','one original duplicated');
    const head=git(dir,'rev-parse','HEAD');
    writeFileSync(join(dir,'cover.jpg'),b);
    const checks=await verifyOriginals(dir,head,[a,b],signal);
    expect(checks.map(c=>[c.name,c.state])).toEqual([['新图原件','passed'],['随附图片原件','failed']]);
    expect(problem(checks[1])).toBe('缺少原图');
    expect(verificationFeedback(checks)).toContain('失败 随附图片原件');
    expect(verificationFeedback(checks)).not.toContain('失败 新图原件');
    expect((await verifyOriginals(dir,'HEAD',[a,b],signal)).map(c=>c.state)).toEqual(['skipped','skipped']);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
it('applies exact image inclusion only on request and to committed regular files',async()=>{
  expect(requestsOriginal('把本轮 Gemini 新图原样复制到网站并作为主视觉')).toBe(true);
  expect(requestsOriginal('参考这张图做横幅，不用原样复制')).toBe(false);
  expect(requestsOriginal('copy the image as-is')).toBe(true);
  expect(requestsOriginal('use this as inspiration')).toBe(false);
  const dir=makeRepo();
  try {
    const bytes=Buffer.from('only these bytes');
    const signal=new AbortController().signal;
    writeFileSync(join(dir,'cover.png'),bytes);
    const omitted=git(dir,'rev-parse','HEAD');
    git(dir,'add','cover.png');
    git(dir,'commit','-m','include original');
    const included=git(dir,'rev-parse','HEAD');
    writeFileSync(join(dir,'cover.png'),'replaced');
    expect((await verifyOriginal(dir,omitted,bytes,signal)).state).toBe('failed');
    expect((await verifyOriginal(dir,included,bytes,signal)).state).toBe('passed');
    expect((await verifyOriginal(dir,included,Buffer.from('replaced'),signal)).state).toBe('failed');
    expect((await verifyOriginal(dir,'HEAD',bytes,signal)).state).toBe('skipped');
  } finally {
    rmSync(dir,{recursive:true,force:true});
  }
});
