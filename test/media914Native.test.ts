import { existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CodexAdapter, ConfigSchema, GeminiAdapter } from '../src/core/index.js';
import { completeNativeImage, generateMedia, NativeImageError, type ImageVerified } from '../src/core/media.js';
import { meteredAdapters, usageReport } from '../src/core/usageStore.js';
import { fakeBin, tempDir, MockAdapter } from './helpers.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
// One grayscale block. DQT, SOF, two single-symbol Huffman tables, SOS and entropy.
const jpg = Buffer.from([
  255,216,255,219,0,67,0,...Array(64).fill(1),255,192,0,11,8,0,1,0,1,1,1,17,0,
  255,196,0,20,0,1,...Array(16).fill(0),255,196,0,20,16,1,...Array(16).fill(0),
  255,218,0,8,1,1,0,0,63,0,63,255,217,
]);
const config = ConfigSchema.parse({}).agents;
let dir: string;
beforeEach(() => {
  dir = realpathSync(tempDir('native-914-'));
  vi.stubEnv('HOME', dir);
  vi.stubEnv('USERPROFILE', dir);
  vi.stubEnv('CODEX_HOME', join(dir, '.codex'));
  vi.stubEnv('AGENT_HUB_HOME', join(dir, 'hub'));
  vi.stubGlobal('fetch', vi.fn(() => { throw Error('never dispatch another service'); }));
  writeFileSync(join(dir, 'image.jpg'), jpg);
});
afterEach(() => {
  expect(fetch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

const cli = String.raw`
const fs = require('node:fs');
const {join} = require('node:path');
const {randomUUID,createHash} = require('node:crypto');
const assert = require('node:assert/strict');
const root = process.env.HOME;
const args = process.argv.slice(2);
const get = key => args[args.indexOf(key)+1];
const id = randomUUID();
const image = fs.readFileSync(join(root,'image.jpg'));
const send = v => console.log(JSON.stringify(v));
const usage = {input_tokens: 14,output_tokens: 6};
const leak = '/private/secret-personal-path';
const hash = createHash('sha256').update(image).digest('hex').slice(0,32);
fs.appendFileSync(join(root,'calls'),process.cwd()+'\n');
assert(args.includes('--sandbox'));
assert(!args.includes('--add-dir'));
assert(!args.includes('--dangerously-skip-permissions'));
assert(!args.includes('resume'));
assert(!args.includes('--conversation'));
const agy = args.includes('-p');
if(agy) {
  assert.equal(get('--mode'),'accept-edits');
  assert(!args.includes('--no-server'));
  assert.equal(get('--output-format'),'stream-json');
  assert(args.includes('--disable-slash-commands'));
} else {
  assert.equal(args[0],'exec');
  assert(args.includes('--json'));
  assert.equal(get('--sandbox'),'workspace-write');
}
fs.writeFileSync(join(root,'sandbox'),'ok');
const session = agy ? join(root,'.gemini','antigravity-cli','brain',id) : join(root,'.codex','generated_images',id);
const store = join(session,'.tempmediaStorage');
const nonce = agy ? get('-p').match(/ImageName [^\n]+?(hub[a-f0-9]{32})/)[1] : '';
const origin = join(session, agy ? nonce+'_'+Date.now()+'.jpg' : 'ig_abc123.jpg');
const mirror = join(store,'media_'+hash+'.jpg');
const save = () => {
  fs.mkdirSync(store,{recursive:true});
  fs.writeFileSync(origin,image);
  if(agy) fs.writeFileSync(mirror,image);
};
const init = () => {
  if(agy) send({type:'system',subtype:'init',session_id:id});
  else {
    send({type:'thread.started',thread_id:id});
    send({type:'turn.started'});
  }
};
const receipt = (overrides={}) => send({type:'item.completed',item:{type:'image_generation',id:'ig_abc123',status:'completed',saved_path:origin,...overrides}});
const finish = () => {
  if(agy) send({type:'result',conversation_id:id,status:'SUCCESS',response:'ok',usage});
  else {
    send({type:'item.completed',item:{type:'agent_message',text:'ok'}});
    send({type:'turn.completed',usage});
  }
};
const fail = (message='HTTP 503 No capacity '+leak) => {
  if(agy) send({type:'result',conversation_id:id,status:'ERROR',error:message,usage});
  else send({type:'turn.failed',error:{message},usage});
  process.exitCode=1;
};
`;
type Artist = 'codex' | 'gemini';
function run(artist: Artist, body: string, verified?: ImageVerified, signal?: AbortSignal, timeoutMs?: number) {
  const bin = fakeBin(dir, artist, cli + body);
  const adapter = artist === 'gemini' ? new GeminiAdapter({ ...config.gemini, bin })
    : new CodexAdapter({ ...config.codex, bin });
  if (timeoutMs) {
    const invoke = adapter.run.bind(adapter);
    adapter.run = (p,o) => invoke(p,{...o,timeoutMs});
  }
  return generateMedia('test', { mode: artist === 'gemini' ? 'gemini-image' : 'codex-image',
    files: [{ name: 'design.png', bytes: png }] }, meteredAdapters(dir, { [artist]: adapter }), signal, verified);
}
async function once() {
  expect(readFileSync(join(dir,'sandbox'),'utf8')).toBe('ok');
  const calls = readFileSync(join(dir,'calls'),'utf8').trim().split('\n');
  expect(calls).toHaveLength(1);
  expect(existsSync(calls[0])).toBe(false);
  const report = await usageReport(dir);
  expect(report.today).toBe(1);
  return report;
}

it.each(['codex','gemini'] as const)('receives a %s original even after a late 503, exactly once', async artist => {
  const verified = vi.fn();
  const image = await run(artist,'init();save();if(!agy)receipt();fail();',verified);
  expect(image).toMatchObject({bytes:jpg,ext:'jpg',native:{evidence:'tool',finish:'late-failure'}});
  expect(verified.mock.calls).toEqual([['tool']]);
  expect((await once()).records).toMatchObject([{tokens:20,result:'failed'}]);
});

it.each(['codex','gemini'] as const)('closes only the producing %s process early, after stable output', async artist => {
  const controller = new AbortController();
  const verified = vi.fn();
  const start = performance.now();
  const image = await run(artist,`
    init();save();if(!agy)receipt();
    process.once('SIGINT',()=>{ fs.writeFileSync(join(root,'interrupted'),'true'); process.exit(0); });
    setTimeout(()=>process.exit(1),18000);
  `,verified,controller.signal);
  expect(image).toMatchObject({bytes:jpg,ext:'jpg',native:{evidence:'tool',finish:'early'}});
  expect(verified.mock.calls).toEqual([['tool']]);
  expect(controller.signal.aborted).toBe(false);
  expect(performance.now()-start).toBeLessThan(15000);
  if(process.platform!=='win32') expect(existsSync(join(dir,'interrupted'))).toBe(true);
  await once();
},21000);

it.each(['codex','gemini'] as const)('keeps the isolated %s result contract', async artist => {
  const result = await run(artist,"fs.writeFileSync('result.png',image); finish();");
  expect(result).toMatchObject({bytes:jpg,ext:'jpg',native:{evidence:'workspace',finish:'completed'}});
  await once();
});

it('does not recover an empty job from a capacity error or private model text', async () => {
  const result = run('gemini', 'init();fail();');
  await expect(result).rejects.toBeInstanceOf(NativeImageError);
  await expect(result).rejects.toMatchObject({code:'capacity'});
  await expect(result).rejects.not.toThrow('private');
  await once();
});
it('checks full image containers and PNG checksums',()=>{
  for (const image of [png,jpg,readFileSync('desktop/build/icon.png')]) {
    expect(completeNativeImage(image)).toBe(true);
    expect(completeNativeImage(image.subarray(0,-1))).toBe(false);
    expect(completeNativeImage(Buffer.concat([image,Buffer.alloc(4)]))).toBe(false);
  }
  const broken=Buffer.from(png);
  broken[41]^=1;
  expect(completeNativeImage(broken)).toBe(false);
});

it.each([
  ['wrong nonce', "save();fs.renameSync(origin,join(session,'other_'+Date.now()+'.jpg'))"],
  ['stale timestamp', "save();fs.renameSync(origin,join(session,nonce+'_1000000000000.jpg'))"],
  ['multiple outputs', "save();fs.copyFileSync(origin,join(session,'second.jpg'))"],
  ['incorrect digest', "save();fs.renameSync(mirror,join(store,'media_wrong.jpg'))"],
  ['missing mirror', "save();fs.unlinkSync(mirror)"],
  ['changed mirror', "save();fs.writeFileSync(mirror,Buffer.from('not my picture'))"],
  ['shared inode', "save();fs.linkSync(origin,join(root,'linked-output'))"],
  ['symlink output', "save();fs.renameSync(origin,join(root,'sensitive'));fs.symlinkSync(join(root,'sensitive'),origin)"],
  ['symlink session', "save();fs.renameSync(session,join(root,'elsewhere'));fs.symlinkSync(join(root,'elsewhere'),session,'dir')"],
  ['symlink mirror', "save();fs.renameSync(store,join(root,'elsewhere'));fs.symlinkSync(join(root,'elsewhere'),store,'dir')"],
  ['impostor', "save();send({type:'result',conversation_id:randomUUID(),status:'SUCCESS',response:'ok'})"],
  ['unrelated session', "save();fs.renameSync(session,join(session,'..',randomUUID()))"],
  ['truncated image', "save();fs.truncateSync(origin,image.length-1)"],
  ['different direct output', "save();fs.copyFileSync('input-1.png','result.png')"],
  ['original submitted again', "fs.copyFileSync('input-1.png','result.png')"],
  ['oversized output', "save();fs.truncateSync(origin,32*1024*1024+1)"],
  ['hardlinked workspace', "fs.writeFileSync('result.png',image);fs.linkSync('result.png','linked.jpg')"],
  ['invalid signal', "save();send({type:'result',conversation_id:id,denied_actions:['generate_image'],response:'ok'})"],
])('rejects Gemini %s even on exit zero', async (label, body) => {
  if (label.startsWith('symlink') && process.platform === 'win32') return;
  const verified = vi.fn();
  const result = run('gemini','init();' + body + ';finish();',verified);
  await expect(result).rejects.toBeInstanceOf(NativeImageError);
  expect(verified).not.toHaveBeenCalled();
  await once();
});

it.each([
  ['plain model answer','save();send({response:origin,status:"SUCCESS"});'],
  ['nested result','save();send({type:"assistant",message:{type:"result",session_id:id}});'],
  ['stderr only','save();console.error(JSON.stringify({type:"init",session_id:id}));'],
  ['pasted JSON','save();send({response:JSON.stringify({type:"init",session_id:id}),status:"SUCCESS"});'],
])('ignores a %s without a native session envelope', async (_label,body) => {
  await expect(run('gemini',body)).rejects.toMatchObject({code:'missing'});
  await once();
});

it.each([
  ['missing tool receipt','init();save();'],
  ['pasted reply', "init();save();send({type:'item.completed',item:{type:'agent_message',text:origin}});"],
  ['failed tool', "init();save();receipt({status:'failed'});"],
  ['identity conflict', "init();save();receipt();send({type:'thread.started',thread_id:randomUUID()});"],
  ['wrong output path', "init();save();receipt({saved_path:join(root,'image.jpg')});"],
  ['wrong output ID', "init();save();receipt({id:'ig_other'});"],
  ['tool receipt after turn', 'init();save();finish();receipt();'],
  ['session mismatch', "init();save();receipt({thread_id:randomUUID()});"],
  ['ambiguous result', "init();save();receipt();fs.copyFileSync(origin,join(session,'ig_other.jpg'));"],
])('rejects Codex %s', async (_label, body) => {
  await expect(run('codex',body+'finish();')).rejects.toBeInstanceOf(NativeImageError);
  await once();
});

it.each(['codex','gemini'] as const)('gives caller cancellation priority over a verified %s output',async artist=>{
  const abort = new AbortController();
  const verified = vi.fn(() => abort.abort());
  const pending = run(artist,'init();save();if(!agy)receipt();setTimeout(finish,15000);',verified,abort.signal);
  await expect(pending).rejects.toMatchObject({name:'AbortError'});
  expect(verified).toHaveBeenCalledTimes(1);
  expect((await once()).records).toMatchObject([{result:'cancelled'}]);
},20000);

it('does not publish a late replacement after notifying the user', async () => {
  const verified=vi.fn();
  const result=run('gemini',`
    init();save();
    process.once('SIGINT',()=>{
      fs.writeFileSync(origin,image);
      finish();
      process.exit(0);
    });
    setTimeout(finish,15000);
  `,verified);
  if(process.platform === 'win32') await result;
  else await expect(result).rejects.toMatchObject({code:'invalid'});
  expect(verified).toHaveBeenCalledTimes(1);
  await once();
},20000);

it.each([['HTTP 429','capacity'],['HTTP 403','denied'],['401 unauthorized','auth'],['deadline exceeded','timeout'],['unknown','missing']])(
  'reports a bounded %s failure without returning private output',async(message,code)=>{
    const result=run('gemini','init();fail('+JSON.stringify(message)+'+" "+leak);');
    await expect(result).rejects.toMatchObject({code});
    await expect(result).rejects.not.toThrow(/secret-personal-path/);
    await once();
  },
);

it('does not let a model error escape when the file is invalid',async()=>{
  const result=run('codex',"init();fs.writeFileSync('result.png','broken');fail();");
  await expect(result).rejects.toMatchObject({code:'invalid'});
  await expect(result).rejects.not.toThrow(/secret-personal-path/);
  await once();
});

it('never announces an unverified legacy file', async()=>{
  const gemini=new MockAdapter('gemini',(_p,o)=>{
    writeFileSync(join(o.cwd,'result.png'),png.subarray(0,-10));
    return {text:'ok'};
  });
  const verified=vi.fn();
  await expect(generateMedia('test',{mode:'gemini-image',files:[]},{gemini},undefined,verified)).rejects.toThrow();
  expect(verified).not.toHaveBeenCalled();
});

it.each(['codex','gemini'] as const)('salvages the verified %s output after a real process deadline',async artist=>{
  const verified=vi.fn();
  const result=await run(artist,`
    init();save();if(!agy)receipt();
    process.once('SIGINT',()=>{finish();process.exit(0);});
    setTimeout(finish,15000);
  `,verified,undefined,2250);
  expect(result).toMatchObject({bytes:jpg,native:{evidence:'tool',finish:'timeout'}});
  expect(verified).toHaveBeenCalledTimes(1);
  const report=await once();
  expect(report.records[0].result).toBe('failed');
},20000);

it('accepts an identical delayed tool copy only once, preserving the initially verified file',async()=>{
  const verified=vi.fn();
  const result=await run('gemini',`
    init();fs.writeFileSync('result.png',image);
    setTimeout(()=>{save();finish();},1800);
  `,verified);
  expect(result.bytes).toEqual(jpg);
  expect(result.native).toEqual({evidence:'workspace',finish:'completed'});
  expect(verified.mock.calls).toEqual([['workspace']]);
  await once();
},10000);

it('leaves an unrelated sibling untouched and never chooses it by recency',async()=>{
  const result=await run('gemini',`
    init();save();
    const other=join(session,'..',randomUUID());
    fs.mkdirSync(other);
    fs.writeFileSync(join(other,'newer.jpg'),'unrelated');
    fs.writeFileSync(join(root,'other'),join(other,'newer.jpg'));
    finish();
  `);
  expect(result.bytes).toEqual(jpg);
  expect(readFileSync(readFileSync(join(dir,'other'),'utf8'),'utf8')).toBe('unrelated');
  await once();
});

const agyStream=String.raw`
const url=require('node:url').pathToFileURL(process.cwd()).href;
const childId=randomUUID();
const dir=join(session,'.system_generated','subagents');
const file=join(dir,childId+'.json');
const child=join(session,'..',childId);
const record={conversationId:childId,subagentDescriptor:{typeName:'image-generator',role:'Native Image Generator'},state:'SUBAGENT_STATE_ALIVE',spawnStepIndex:4,workspaceUris:[url]};
const link=(fields={})=>{fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(file,JSON.stringify({...record,...fields}))};
const create=()=>{
  link();
  fs.mkdirSync(join(child,'.tempmediaStorage'),{recursive:true});
  fs.writeFileSync(join(child,nonce+'_'+Date.now()+'.jpg'),image);
  fs.writeFileSync(join(child,'.tempmediaStorage','media_'+hash+'.jpg'),image);
};
const start=()=>send({event:'init',conversation_id:id,init:{model:'test',cwd:process.cwd(),permission_mode:'accept-edits'}});
const done=(overrides={})=>send({event:'result',result:{conversation_id:id,status:'SUCCESS',response:'ok',usage:{...usage,thinking_tokens:2,cache_read_tokens:21,total_tokens:20},...overrides}});
const update=()=>send({event:'step_update',step_update:{conversation_id:id,usage:{input_tokens:500,output_tokens:100},text_delta:JSON.stringify({event:'result',result:{conversation_id:childId}})}});
`;
it.each(['save();','create();'])('receives the actual agy event protocol without counting intermediate usage (%s)',async body=>{
  const image=await run('gemini',agyStream+'start();update();'+body+'done();');
  expect(image).toMatchObject({bytes:jpg,ext:'jpg',native:{evidence:'tool',finish:'completed'}});
  expect((await once()).records).toMatchObject([{tokens:20,tokenUsage:{input:14,output:6,reasoning:2,cacheRead:21},result:'ok'}]);
});
it('retains a verified child image when the agy stream reports a later service error',async()=>{
  const image=await run('gemini',agyStream+"start();create();done({status:'ERROR',error:'HTTP 503'});");
  expect(image).toMatchObject({bytes:jpg,native:{evidence:'tool',finish:'late-failure'}});
  expect((await once()).records).toMatchObject([{tokens:20,result:'failed'}]);
});
it('preserves terminal agy counts without an image and never interprets assistant prose as delivery',async()=>{
  await expect(run('gemini',agyStream+"start();update();done({response:'HTTP 503 No capacity available for model. Saved to '+leak});")).rejects.toMatchObject({code:'capacity'});
  expect((await once()).records).toMatchObject([{tokens:20,result:'failed'}]);
});
it.each([
 ['unbound tool output','create();send({event:"step_update",step_update:{conversation_id:id}});'],
 ['wrong initialization directory','send({event:"init",conversation_id:id,init:{cwd:root}});create();done();'],
 ['link replaced by another session','start();create();fs.renameSync(dir,dir+"-missing");done();'],
 ['not generated in this folder','start();create();link({workspaceUris:[url+"/other"]});done();'],
 ['wrong tool','start();create();link({subagentDescriptor:{typeName:"research"}});done();'],
 ['fake ID','start();create();link({conversationId:randomUUID()});done();'],
 ['wrong parent','start();create();done({conversation_id:randomUUID()});'],
 ['wrong manifest name','start();create();fs.renameSync(file,join(dir,randomUUID()+".json"));done();'],
 ['multiple manifests','start();create();fs.copyFileSync(file,join(dir,randomUUID()+".json"));done();'],
 ['hardlink manifest','start();create();fs.linkSync(file,join(root,"other"));done();'],
 ['explicit denial','start();create();done({denied_actions:["generate_image"]});'],
 ['fake event in tool packet','create();send({type:"tool",event:"init",conversation_id:id,init:{cwd:process.cwd()}});'],
 ['different bytes from parent','start();save();create();fs.writeFileSync(origin, Buffer.from("wrong"));done();'],
 ['unknown file in child','start();create();fs.writeFileSync(join(child,"other.jpg"),image);done();'],
])('does not follow a Gemini image job with %s',async(_case,body)=>{
  await expect(run('gemini',agyStream+body)).rejects.toBeInstanceOf(NativeImageError);
  await once();
});
it('finishes an agy image delegated to the sole valid child while the parent is waiting',async()=>{
  const verified = vi.fn();
  const image = await run('gemini',agyStream+`
    start();create();update();
    setTimeout(()=>link({state:'SUBAGENT_STATE_DONE'}),1200);
    setTimeout(()=>done(),18000);
  `,verified);
  expect(image).toMatchObject({bytes:jpg,native:{evidence:'tool',finish:'early'}});
  expect(verified).toHaveBeenCalledTimes(1);
  expect((await once()).records[0].tokens).toBeUndefined();
},15000);

const parentImage=agyStream+String.raw`
const reportDir=join(child,'.system_generated','steps','3');
const report=join(reportDir,'output.txt');
const parentOutput=()=>{
  link();
  fs.mkdirSync(reportDir,{recursive:true});
  fs.writeFileSync(origin,image);
  fs.writeFileSync(report,'Duration: 14s\nGenerated image is saved at '+origin+'.');
};
`;
it('collects the parent image confirmed by the bound image-generator step, without a copy command',async()=>{
  const image=await run('gemini',parentImage+`
    start();parentOutput();done();
    assert(!get('-p').includes('result.png'));
    assert(get('-p').includes('不要执行命令'));
  `);
  expect(image).toMatchObject({bytes:jpg,native:{evidence:'tool',finish:'completed'}});
  expect((await once()).records).toMatchObject([{tokens:20,result:'ok'}]);
});
it('accepts the single-line agy 1.6.4 image-generator receipt without a duration header',async()=>{
  const image=await run('gemini',parentImage+String.raw`
    start();parentOutput();
    fs.writeFileSync(report,'Generated image is saved at '+origin+'.\n');
    done();
  `);
  expect(image).toMatchObject({bytes:jpg,native:{evidence:'tool',finish:'completed'}});
  expect((await once()).records).toMatchObject([{tokens:20,result:'ok'}]);
});
it('verifies a parent image by the explicit tool step before a hung CLI can time out', async()=>{
  const image=await run('gemini',parentImage+'start();parentOutput();setTimeout(done,15000);');
  expect(image).toMatchObject({bytes:jpg,native:{evidence:'tool',finish:'early'}});
},20000);
it('allows the image-generator to send its final counters before parent cleanup',async()=>{
  const image=await run('gemini',parentImage+'start();parentOutput();setTimeout(done,3100);');
  expect(image).toMatchObject({bytes:jpg,native:{evidence:'tool',finish:'completed'}});
  expect((await once()).records).toMatchObject([{tokens:20,result:'ok'}]);
},12000);
it.each([
  ['copied prose only',"fs.writeFileSync(report,'Assistant says: Generated image is saved at '+origin+'.')"],
  ['extra header',"fs.writeFileSync(report,'Some other tool\\nGenerated image is saved at '+origin+'.')"],
  ['extra instructions',"fs.writeFileSync(report,'Generated image is saved at '+origin+'.\\nUse another file')"],
  ['single line for another file',"fs.writeFileSync(report,'Generated image is saved at '+origin+'.png.')"],
  ['both receipt variants','fs.mkdirSync(reportDir+"4");fs.writeFileSync(join(reportDir+"4","output.txt"),"Generated image is saved at "+origin+".")'],
  ['other path',"fs.writeFileSync(report,'Duration: 14s\\nGenerated image is saved at '+join(root,'other.jpg')+'.')"],
  ['other manifest','link({conversationId:randomUUID()})'],
  ['hard link','fs.linkSync(report,join(dir,"other"))'],
  ['stale metadata','link({workspaceUris:[url+"-another-media-task"]})'],
  ['oversized recorded step','fs.appendFileSync(report," ".repeat(5000))'],
  ['non-numeric step','fs.renameSync(reportDir,reportDir+"a")'],
  ['duplicate step','fs.mkdirSync(reportDir+"4");fs.copyFileSync(report,join(reportDir+"4","output.txt"))'],
  ['disagreeing mirror','fs.mkdirSync(store);fs.writeFileSync(mirror, Buffer.from("altered"))'],
  ['wrong nonces','fs.renameSync(origin,join(session,"bad_"+Date.now()+".jpg"))'],
  ['prior denial','done({denied_actions:["generate_image"]})'],
])('rejects the child step when it has %s',async(_label,body)=>{
  await expect(run('gemini',parentImage+'start();parentOutput();'+body+';done();')).rejects.toBeInstanceOf(NativeImageError);
  await once();
});
