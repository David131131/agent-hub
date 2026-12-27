import { existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CodexAdapter, ConfigSchema, GeminiAdapter } from '../src/core/index.js';
import { completeNativeImage, generateMedia, NativeImageError, type ImageVerified } from '../src/core/media.js';
import { meteredAdapters, usageReport } from '../src/core/usageStore.js';
import { fakeBin, tempDir } from './helpers.js';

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
const nonce = agy ? get('-p').match(/ImageName [^\\n]+?(hub[a-f0-9]{32})/)[1] : '';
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
function run(artist: Artist, body: string, verified?: ImageVerified, signal?: AbortSignal) {
  const bin = fakeBin(dir, artist, cli + body);
  const adapter = artist === 'gemini' ? new GeminiAdapter({ ...config.gemini, bin })
    : new CodexAdapter({ ...config.codex, bin });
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
