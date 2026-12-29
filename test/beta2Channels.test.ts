import { afterEach, expect, it, vi } from 'vitest';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { tempDir } from './helpers.js';
import { DesktopStore } from '../desktop/electron/desktopStore.js';
import { AppUpdates } from '../desktop/electron/updates.js';
import { latestRelease, newer, parseRelease, releases, selectRelease } from '../desktop/electron/release.js';
import { validateIpc } from '../desktop/electron/ipcValidation.js';
import * as mac from '../desktop/electron/macUpdate.js';

const bytes = 'offline-fixture';
const digest = 'sha256:' + createHash('sha256').update(bytes).digest('hex');
function tag(version: string, arch = 'arm64', platform = 'mac') {
  const name = 'Agent-Hub-' + version + '-' + platform + '-' + arch + '.zip';
  return {tag_name:'v'+version, draft:false, prerelease:version.includes('-'), body:'notes',
    assets:[{name, size:bytes.length, digest, state:'uploaded',browser_download_url: releases + '/download/v'+version+'/'+name}]};
}
const beta = '1.0.0-beta.2';
const rc = '1.0.0-rc.1';
const current = '1.0.0';
const ordered = ['0.9.19','1.0.0-beta.1',beta,'1.0.0-beta.10',rc,'1.0.0-rc.7',current,'1.0.1-beta.2','2.0.0'];
afterEach(()=>{ vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('orders every beta, RC and final transition numerically in both directions', () => {
  for(const [i,v] of ordered.entries()) for (const [j,w] of ordered.entries())
    expect(newer(v,w,'beta')).toBe(i > j);
  expect(newer(current,rc)).toBe(true);
  expect(()=>newer(beta,'0.9.19')).toThrow();
  expect(()=>newer('1.0.0-rc.2',rc,'stable')).toThrow();
});

it.each(['1.0.0-beta.0','1.0.0-rc.01','1.0.0-rc.1.1','1.0.0-alpha.1','1.0.0-RC.2',
 '1.0.0-beta.2+dev','1.00.0','1.0.0-beta.3456789012','1.0.0\n','1.0.0-rc.2/../foo'])(
  'rejects noncanonical versions (%s)', version => {
    expect(()=>newer(version,current,'beta')).toThrow();
    expect(()=>parseRelease(tag(version),'arm64','darwin','beta')).toThrow();
  });

it('ignores drafts and mismatches, requiring an exact digest and a unique release', () => {
  const list = [tag(beta), {...tag('9.0.0'),draft:true}, tag(rc), null,
    {...tag('9.1.1'),prerelease:true}, {...tag('1.1.0-beta.91'),prerelease:false}];
  expect(selectRelease(list,'arm64','darwin')).toMatchObject({version:rc,asset:{sha256:digest.slice(7)}});
  expect(selectRelease([...list,tag(current)],'arm64','darwin').version).toBe(current);
  expect(selectRelease(list.reverse(),'arm64','darwin').version).toBe(rc);
  expect(selectRelease(list,'arm64','win32').asset).toBeUndefined();
  expect(selectRelease([tag(rc,'x64','win')],'x64','win32').asset?.url).toContain('win-x64.zip');
  expect(selectRelease([...list,tag(rc)],'arm64','darwin').asset).toBeUndefined();
  const altered = tag(current);
  altered.assets[0]!.digest='';
  const latest = selectRelease([...list,altered],'arm64','darwin');
  expect(latest.version).toBe(current);
  expect(latest.asset).toBeUndefined();
  expect(()=>selectRelease(Array(31).fill(tag(rc)),'arm64')).toThrow();
  expect(()=>selectRelease([{},true],'arm64')).toThrow();
});

it('only consults the fixed public feed after opt-in and limits the response', async () => {
  const get = vi.fn(async () => Response.json([tag(beta)]));
  await latestRelease('arm64',new AbortController().signal,get,'beta');
  expect(get).toHaveBeenCalledWith('https://api.github.com/repos/David131131/agent-hub/releases?per_page=30',
    expect.objectContaining({credentials:'omit', redirect:'manual'}));
  await expect(latestRelease('arm64',new AbortController().signal,
    async()=>new Response('x'.repeat(4*1024*1024+1)),'beta')).rejects.toThrow('大小');
});

it('pins preview labels, numeric Mac builds and final releases independently',()=>{
  const plist = {CFBundleShortVersionString:current, CFBundleVersion:'0.98.2',AgentHubVersion:beta};
  expect(mac.matchesMacVersion(plist,beta)).toBe(true);
  for (const v of [rc,current,'1.0.0-beta.1','1.0.0-beta.20']) expect(mac.matchesMacVersion(plist,v)).toBe(false);
  expect(mac.matchesMacVersion({...plist,AgentHubVersion:rc,CFBundleVersion:'0.99.1'},rc)).toBe(true);
  expect(mac.matchesMacVersion({...plist,CFBundleVersion:current},current)).toBe(false);
  expect(mac.matchesMacVersion({...plist,AgentHubVersion:undefined,CFBundleVersion:current},current)).toBe(true);
});

function harness(dir:string) {
  const store = new DesktopStore(dir);
  const publish = vi.fn();
  const quit = vi.fn();
  const saveChannel = vi.fn(store.setChannel.bind(store));
  const app = new AppUpdates({version:beta,packaged:true,rollback:false,assertIdle:()=>{},
    confirm:()=>true,publish,quit,readChannel:()=>store.channel,saveChannel});
  return {store,app,publish,quit,saveChannel};
}
it('defaults to stable even on beta, saves the preference and forgets stale offers on switching', async()=>{
  const dir=tempDir();
  writeFileSync(join(dir,'desktop-settings.json'),JSON.stringify({updateChannel:'nightly',language:'zh-CN'}));
  const {app,store}=harness(dir);
  const get=vi.fn().mockResolvedValueOnce(Response.json(tag('0.9.19')))
    .mockResolvedValueOnce(Response.json([tag(rc)])).mockResolvedValueOnce(Response.json(tag(current)));
  vi.stubGlobal('fetch',get);
  expect(await app.run('status')).toMatchObject({channel:'stable',phase:'idle'});
  expect(await app.run('check')).toMatchObject({phase:'current',latest:'0.9.19'});
  await app.run('useBeta');
  expect(await app.run('check')).toMatchObject({phase:'available',latest:rc,channel:'beta'});
  store.close();
  const restarted=harness(dir);
  expect(restarted.app.channel).toBe('beta');
  expect(restarted.store.language).toBe('zh-CN');
  expect(await app.run('useStable')).toMatchObject({channel:'stable',phase:'idle',latest:undefined});
  expect((await app.run('download')).phase).toBe('idle');
  expect(await app.run('check')).toMatchObject({phase:'available',latest:current,channel:'stable'});
  expect(get).toHaveBeenCalledTimes(3);
  expect(JSON.parse(readFileSync(join(dir,'desktop-settings.json'),'utf8')).updateChannel).toBe('stable');
  for(const payload of [['useBeta','url'],['switch'],[{channel:'beta'}],['beta']])
    expect(()=>validateIpc('hub:appUpdate',payload)).toThrow();
});
it('cannot publish a late response or clear a new channel operation',async()=>{
  let old!: (r:Response)=>void, next!: (r:Response)=>void;
  const {app}=harness(tempDir());
  const get=vi.fn().mockImplementationOnce(()=>new Promise<Response>(resolve=>{old=resolve;}))
    .mockImplementationOnce(()=>new Promise<Response>(resolve=>{next=resolve;}));
  vi.stubGlobal('fetch',get);
  const previous = app.run('check');
  await app.run('useBeta');
  const active = app.run('check');
  old(Response.json(tag('9.0.0')));
  expect((await previous).phase).toBe('checking');
  expect((await app.run('check')).phase).toBe('checking');
  next(Response.json([tag(rc)]));
  expect(await active).toMatchObject({phase:'available',latest:rc,channel:'beta'});
  expect(get).toHaveBeenCalledTimes(2);
});
it('keeps the previous channel if its replacement cannot be saved',async()=>{
  const {app,saveChannel}=harness(tempDir());
  saveChannel.mockImplementationOnce(()=>{throw Error('read only');});
  await expect(app.run('useBeta')).rejects.toThrow();
  expect(app.channel).toBe('stable');
});
it.runIf(process.platform==='darwin')('removes a staged RC and never installs it after opting out',async()=>{
  const stage=tempDir();
  vi.spyOn(mac,'manualReason').mockReturnValue(undefined);
  vi.spyOn(mac,'createStage').mockResolvedValue(stage);
  vi.spyOn(mac,'unpackUpdate').mockResolvedValue(undefined);
  vi.stubGlobal('fetch',vi.fn().mockResolvedValueOnce(Response.json([tag(rc,process.arch)]))
    .mockResolvedValueOnce(new Response(bytes)));
  const {app,quit}=harness(tempDir());
  await app.run('useBeta');
  await app.run('check');
  expect((await app.run('download')).phase).toBe('ready');
  expect(existsSync(stage)).toBe(true);
  await app.run('useStable');
  expect(existsSync(stage)).toBe(false);
  await app.run('install');
  expect(quit).not.toHaveBeenCalled();
});
