import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { join } from 'node:path';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { ConfigSchema, GeminiAdapter, Hub } from '../src/core/index.js';
import { meterTurn, usageReport } from '../src/core/usageStore.js';
import { withConsultationSlot } from '../src/core/consultationSlots.js';
import { setProviderPolicy, providerPaused } from '../src/core/providerAccess.js';
import { validateIpc } from '../desktop/electron/ipcValidation.js';
import { ConnectionControls } from '../desktop/electron/connectionControls.js';
import { fetchAllQuotas } from '../desktop/electron/quota.js';
import { saveDshKey } from '../desktop/electron/dshAccount.js';
import { fakeBin, MockAdapter, tempDir } from './helpers.js';

let root: string, project: string, dsh: string;
beforeEach(() => {
  root = tempDir();
  project = join(root, 'project');
  mkdirSync(project);
  dsh = join(root, 'dsh');
  vi.stubEnv('AGENT_HUB_HOME', join(root,'hub'));
  vi.stubEnv('DSH_HOME', dsh);
  vi.stubEnv('DEEPSEEK_API_KEY','');
});
afterEach(() => {
  setProviderPolicy();
  vi.unstubAllEnvs();
  rmSync(root,{ recursive:true, force:true });
});
const ready = {id:'codex',name:'Codex',auth:'ok',installed:true,strengths:'',installCommand:'',loginCommandText:'',loginHint:''} as const;
function control(options: Partial<ConstructorParameters<typeof ConnectionControls>[0]> = {}) {
  const controls = new ConnectionControls({
    inspect: async id => ({ ...ready, id }),
    confirm: async () => false,
    guard: () => {},
    changed: () => {},
    setup: async () => ({ ok:true, message:'done' }),
    ...options,
  });
  setProviderPolicy(id => controls.disabled(id));
  return controls;
}
it('retains legacy connections, persists opt-outs across restarts and applies them to all account aliases', async () => {
  const controls = control();
  expect(providerPaused('codex@writer')).toBe(false);
  await controls.action('codex','disable');
  const restarted = control();
  expect(providerPaused('codex@writer')).toBe(true);
  expect((await restarted.action('codex','inspect')).status).toEqual(ready);
  expect(providerPaused('codex')).toBe(true);
  expect(await fetchAllQuotas(undefined,true,['codex'])).toEqual([]);
  expect(await restarted.action('codex','enable')).toMatchObject({ok:true});
  expect(control().disabled('codex')).toBe(false);
});
it('corruption does not silently reactivate a paused account or overwrite preferences',async()=>{
  const file = join(root,'hub','desktop-connections.json');
  await control().action('codex','disable');
  writeFileSync(file,'{"disabled":null}');
  const c = control();
  expect(providerPaused('codex')).toBe(true);
  expect((await c.action('codex','enable')).ok).toBe(false);
  expect(readFileSync(file,'utf8')).toBe('{"disabled":null}');
});
it('explicit tests and passive detection never probe paused providers or aliases', async()=>{
  const c = control();
  const member = new MockAdapter('claude@lead',()=>({}));
  const claude = new MockAdapter('claude',()=>({}));
  const calls = [vi.spyOn(claude,'detect'),vi.spyOn(member,'detect')];
  await c.action('claude','disable');
  for (const ping of [true,false]) {
    const states = await Hub.detect({claude,'claude@lead':member},ping,['claude@lead']);
    expect(states).toHaveLength(2);
    expect(states.every(s=>!s.installed && s.auth==='missing')).toBe(true);
  }
  for(const probe of calls)expect(probe).not.toHaveBeenCalled();
});
it('a paused Lead never forwards the message to a different provider', async()=>{
  const c = control();
  const claude = new MockAdapter('claude',()=>({}));
  const codex = new MockAdapter('codex',()=>({}));
  const hub = await Hub.open(project,{config:ConfigSchema.parse({lead:'claude'}),adapters:{claude,codex}});
  await c.action('claude','disable');
  await expect(hub.chat('keep this private')).rejects.toThrow(/已关闭/);
  expect([...claude.calls,...codex.calls]).toHaveLength(0);
  expect((await usageReport(project)).today).toBe(0);
});
it('does not reserve budget for a worker whose shared account was disabled while queued',async()=>{
  const c=control();
  const run=vi.fn(async()=>new MockAdapter('codex',()=>({})).run('hello',{mode:'readonly',cwd:project}));
  let pending: Promise<unknown>;
  await withConsultationSlot(project,'codex',new AbortController().signal,()=>{},async()=>{
    pending=meterTurn(project,'codex@other',{kind:'lead'},undefined,run);
    await c.action('codex','disable');
  });
  await expect(pending!).rejects.toThrow(/已关闭/);
  expect(run).not.toHaveBeenCalled();
  expect((await usageReport(project)).today).toBe(0);
});
it('disable wins against a late enable and an in-flight login cannot be repeated',async()=>{
  let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done; });
  const inspect=vi.fn(async()=>{await promise;return ready});
  const c=control({inspect});
  const enabling=c.action('codex','enable');
  expect((await c.action('codex','login')).ok).toBe(false);
  await c.action('codex','disable');
  resolve();
  expect((await enabling).ok).toBe(false);
  expect(c.disabled('codex')).toBe(true);
  expect(c.progress('codex')).toBeNull();
});
it('no credentials or raw subprocess errors survive cancellation or a failed attempt',async()=>{
  const c=control({setup:async(_id,_action,signal,progress)=>{
    progress('授权','DEMO-ONLY');
    await new Promise<void>(resolve=>signal.addEventListener('abort',()=>resolve(),{once:true}));
    throw Error('do-not-display-this');
  }});
  const login=c.action('kimi','login');
  expect(c.progress('kimi')?.code).toBe('DEMO-ONLY');
  const cancellation=c.action('kimi','cancel');
  expect(c.progress('kimi')).toBeNull();
  await cancellation;
  expect(await login).toEqual({ok:false,message:'已取消。'});
  expect(c.progress('kimi')).toBeNull();
});
it('never installs or writes a DSH secret without confirmation',async()=>{
  const setup=vi.fn();
  const c=control({setup});
  expect((await c.action('claude','install')).ok).toBe(false);
  expect((await c.action('dsh','dshKey','demo-key')).ok).toBe(false);
  expect(setup).not.toHaveBeenCalled();
  expect(existsSync(dsh)).toBe(false);
});
it('a failed sign-in check leaves the connection off',async()=>{
  const c=control({inspect:async()=>({...ready,auth:'missing'})});
  await c.action('codex','disable');
  expect((await c.action('codex','enable')).ok).toBe(false);
  expect(providerPaused('codex')).toBe(true);
});
it('limits DSH writes to the user file and preserves its other entries and line endings',async()=>{
  const c=control({confirm:async()=>true});
  const file=join(dsh,'.env');
  saveDshKey('key1');
  writeFileSync(file,'# original\r\nOTHER=untouched\r\nDEEPSEEK_API_KEY=key1\r\n');
  const result=await c.action('dsh','dshKey','key2');
  expect(result.ok).toBe(true);
  expect(JSON.stringify(result)).not.toContain('key2');
  expect(readFileSync(file,'utf8')).toBe('# original\r\nOTHER=untouched\r\nDEEPSEEK_API_KEY=key2\r\n');
  if(process.platform!=='win32')expect(statSync(file).mode&0o777).toBe(0o600);
  expect(existsSync(join(project,'.env'))).toBe(false);
});
it('never edits an apparent DSH setting inside another multiline value',()=>{
  mkdirSync(dsh);
  const file=join(dsh,'.env');
  for (const contents of ['OTHER="line one\nDEEPSEEK_API_KEY=old\nlast line"\n',
    'DEEPSEEK_API_KEY=first\nDEEPSEEK_API_KEY=second\n']) {
    writeFileSync(file,contents);
    expect(()=>saveDshKey('new-key')).toThrow();
    expect(readFileSync(file,'utf8')).toBe(contents);
  }
});
it.skipIf(process.platform==='win32')('rejects linked and readonly DSH files without damaging them',()=>{
  mkdirSync(dsh);
  const file=join(dsh,'.env'),other=join(project,'existing');
  writeFileSync(other,'untouched');
  symlinkSync(other,file);
  expect(()=>saveDshKey('abc')).toThrow();
  expect(readFileSync(other,'utf8')).toBe('untouched');
  rmSync(file);
  writeFileSync(file,'keep');
  chmodSync(file,0o400);
  expect(()=>saveDshKey('abc')).toThrow();
  expect(readFileSync(file,'utf8')).toBe('keep');
});
it('accepts only registered providers, fixed actions and a single safe DSH key',()=>{
  for(const args of [['codex','login',undefined],['gemini','install'],['dsh','dshKey','demo-key']])
    expect(()=>validateIpc('hub:connectionAction',args)).not.toThrow();
  for(const args of [['codex@x','login'],['dsh','login','secret'],['dsh','dshKey','a\nB=c'],['dsh','dshKey'],
    ['claude','dshKey','abc'],['gemini','launch','/bin/true'],['unknown','inspect'],['codex','login',null]])
    expect(()=>validateIpc('hub:connectionAction',args)).toThrow();
});
it('checks recent Antigravity sign-in without opening login or reading quota',async()=>{
  const bin = fakeBin(root,'agy',`
const args=process.argv.slice(2);
if(args[0]==='--version'){console.log('1.6.3');process.exit(0)}
process.exit(args.join(' ')==='login --status'?0:2)`);
  const agent=new GeminiAdapter({...ConfigSchema.parse({}).agents.gemini,bin});
  expect(await agent.detect()).toMatchObject({installed:true,auth:'ok'});
});
