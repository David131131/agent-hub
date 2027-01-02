import { describe, it, expect, vi, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, delimiter } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { git } from './helpers.js';
import { validateIpc } from '../desktop/electron/ipcValidation.js';
import { createStarter } from '../desktop/electron/starter/index.js';
import { checkGit, fromDiskImage, gitHelpURL, gitProgram, gitVersion, passiveGit, setupInspector } from '../desktop/electron/setupCheck.js';
import { prepareNode } from '../desktop/electron/nodeRuntime.js';
import { initialIntro, initialSample, rememberIntro, rememberSample, setupDeadline, starterMessage, StarterError } from '../desktop/src/components/gettingStarted/state.js';
import { needsSetup } from '../desktop/src/shared/setup.js';
import * as setup from '../desktop/src/shared/gettingStarted.js';
import * as commands from '../src/core/exec.js';

const folders:string[]=[];
const windows = process.platform === 'win32';
const compiler = join(process.env.SystemRoot ?? 'C:\\Windows','Microsoft.NET','Framework64','v4.0.30319','csc.exe');
function temp() {
  const folder=realpathSync(mkdtempSync(join(tmpdir(),'环境 hub 919-')));
  folders.push(folder);
  return folder;
}

afterEach(()=>{
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  for(const path of folders.splice(0))rmSync(path,{recursive:true,force:true});
});

describe('onboarding IPC',()=>{
  it.each(['setupCheck','gitInstructions','createStarter'])('%s is a zero-argument request',name=>{
    expect(()=>validateIpc('hub:'+name,[])).not.toThrow();
    for(const extra of [null,undefined,false,'/tmp/demo','https://example.invalid',{ dir:'project',exec:'anything',lead:'codex'}])
      expect(()=>validateIpc('hub:'+name,[extra])).toThrow();
  });
  it('routes help only to the expected installation pages',()=>{
    expect(gitHelpURL('darwin')).toBe('https://git-scm.com/install/mac');
    expect(gitHelpURL('win32')).toBe('https://git-scm.com/install/windows');
    expect(gitHelpURL('linux')).toBe('https://git-scm.com/install/linux');
  });
  it('distinguishes installed copies from mounted and translocated apps',()=>{
    for(const path of ['/Volumes/Agent Hub/Agent Hub.app','/private/var/abc/AppTranslocation/A/d/Agent Hub.app']){
      expect(fromDiskImage('darwin',true,path)).toBe(true);
      expect(fromDiskImage('darwin',false,path)).toBe(false);
      expect(fromDiskImage('win32',true,path)).toBe(false);
    }
    expect(fromDiskImage('darwin',true,'/Applications/Agent Hub.app/Contents/MacOS/Agent Hub')).toBe(false);
  });
});

describe('local readiness',()=>{
  it('allows a cold Windows Git launch to finish before the guide times out',()=>{
    const win = setup.setupTimeouts(true);
    expect(win.versionMs).toBeGreaterThan(4100);
    expect(win.environmentMs).toBeGreaterThan(win.versionMs);
    expect(win.starterStepMs).toBeGreaterThan(6700);
    expect(win.starterStepMs).toBeLessThanOrEqual(15000);
    const other = setup.setupTimeouts(false);
    expect(other.environmentMs).toBeGreaterThan(other.versionMs * 2);
    expect(other).toMatchObject({versionMs:3200,starterStepMs:5000});
  });
  it.skipIf(windows && !existsSync(compiler))('finishes a delayed version probe and first commit with the Windows limits', async()=>{
    const tools = temp();
    const parent = temp();
    const exe = await gitProgram(process.env.PATH ?? '');
    if (!exe) throw Error('Git missing on test host');
    if (windows) {
      // Use the same .NET compiler as the desktop packager. The probe only accepts git.exe.
      writeFileSync(join(tools,'git.path'),exe);
      execFileSync(compiler, ['/nologo','/target:exe','/out:'+join(tools,'git.exe'),
        fileURLToPath(new URL('./fixtures/slowGit.cs',import.meta.url))]);
    } else {
      // Keep the host platform and config isolation. Only use the Windows time budgets.
      const limits = setup.setupTimeouts(true);
      vi.spyOn(setup,'setupTimeouts').mockReturnValue(limits);
      writeFileSync(join(tools,'git'), `#!/bin/sh
case " $* " in
  *" --version "*) /bin/sleep 4.3 ;;
  *" commit "*) /bin/sleep 6.9 ;;
esac
exec '${exe.replaceAll("'", "'\\''")}' "$@"
`, {mode:0o700});
    }
    vi.stubEnv('PATH',tools);
    const start=performance.now();
    expect((await checkGit()).state).toBe('ready');
    expect(performance.now()-start).toBeGreaterThan(4100);
    const sampleStart=performance.now();
    const sample = await createStarter(parent,'en');
    vi.unstubAllEnvs();
    expect(sample.isGit).toBe(true);
    expect(performance.now()-sampleStart).toBeGreaterThan(6700);
    expect(git(sample.dir,'rev-list','--count','HEAD')).toBe('1');
    expect(git(sample.dir,'status','--porcelain')).toBe('');
  });
  it.skipIf(process.platform==='win32')('reports a timeout separately and probes again after a slow start', async()=>{
    const tools = temp();
    const check = setupInspector();
    const program = join(tools,'git');
    writeFileSync(program, '#!/bin/sh\nexec /bin/sleep 2\n',{mode:0o700});
    vi.stubEnv('PATH',tools);
    const limits = setup.setupTimeouts(false);
    vi.spyOn(setup,'setupTimeouts').mockReturnValueOnce({...limits,versionMs:100});
    expect((await check(false,tools)).git).toEqual({state:'timeout'});
    writeFileSync(program, '#!/bin/sh\necho "git version 2.53.0.windows.1"\n');
    expect((await check(false,tools)).git).toEqual({state:'ready',version:'2.53.0'});
  });
  it.each(['init','add','commit'])('keeps the offline files and never repeats a timed out %s',async step=>{
    const original=commands.runCommand;
    const run=vi.spyOn(commands,'runCommand').mockImplementation(async (exe,args,opts)=>
      args.includes(step) ? {exitCode:0,timedOut:true,aborted:false,stdout:'',stderr:'',durationMs:15000}
        : original(exe,args,opts));
    const result=await createStarter(temp(),'en');
    expect(result).toMatchObject({isGit:false,gitTimedOut:true});
    const calls=run.mock.calls.filter(([exe])=>!exe.endsWith('xcode-select'));
    expect(calls.filter(([,args])=>args.includes(step))).toHaveLength(1);
    expect(calls.at(-1)?.[1]).toContain(step);
    for (const [,,opts] of calls) expect(opts?.timeoutMs).toBe(setup.setupTimeouts(process.platform==='win32').starterStepMs);
    expect(readdirSync(result.dir).sort()).toEqual(['README.md','app.js','index.html','styles.css']);
  });
  // Exercise both paths independently with the runner's Git, including Git for Windows.
  function brokenGlobalConfig(parent:string) {
    const config=join(parent,'broken.gitconfig');
    writeFileSync(config,'[invalid section\n');
    vi.stubEnv('GIT_CONFIG_GLOBAL',config);
  }
  it('detects installed Git even when the inherited global configuration is invalid',async()=>{
    brokenGlobalConfig(temp());
    expect(await checkGit()).toMatchObject({state:'ready'});
  });
  it('creates a clean first commit for the offline sample independently of the probe',async()=>{
    const parent=temp();
    brokenGlobalConfig(parent);
    const sample=await createStarter(parent,'en');
    vi.unstubAllEnvs();
    expect(sample.isGit).toBe(true);
    expect(git(sample.dir,'rev-list','--count','HEAD')).toBe('1');
    expect(git(sample.dir,'status','--porcelain')).toBe('');
  });
  it.each([
    ['git version 2.52.0.windows.1','2.52.0'],
    ['git version 2.50.1 (Apple Git-155)','2.50.1'],
    ['git version 2.43.0\n','2.43.0'],
  ])('accepts %s and omits identifying output',(line,version)=>{
    expect(gitVersion(line)).toEqual({state:'ready',version});
  });
  it('does not return paths, diagnostics or arbitrary strings from a program',()=>{
    for(const line of ['git version 2.1.4\nSECRET', 'git version 99999.9.9', 'not git', '/home/a/private','.windows.3'])
      expect(gitVersion(line)).toEqual({state:'failed'});
  });
  it('has no implicit PATH and can retry when Git appears',async()=>{
    vi.stubEnv('PATH','');
    const available=passiveGit();
    expect(await available()).toBe(false);
    expect(await checkGit()).toEqual({state:'missing'});
    vi.unstubAllEnvs();
    expect(await available()).toBe(true);
  });
  it('does not create a missing data folder or include its path in the status',async()=>{
    const root=temp();
    const check=setupInspector();
    const future=join(root,'new','state');
    const a=check(false,future), b=check(false,future);
    expect(a).toBe(b);
    const result=await a;
    expect(result.storage).toBe('ready');
    expect(existsSync(future)).toBe(false);
    expect(JSON.stringify(result)).not.toContain(root);
    writeFileSync(join(root,'new'),'occupied');
    expect((await check(false,future)).storage).toBe('restricted');
  });
  it.skipIf(process.platform==='win32')('skips project-local tools, relative entries and indirect .bin aliases',async()=>{
    const root=temp();
    const bin=join(root,'node_modules','.bin');
    mkdirSync(bin,{recursive:true});
    const local=join(root,'local');
    mkdirSync(local);
    const alias=join(root,'alias');
    symlinkSync(bin,alias);
    for(const folder of [bin,local])writeFileSync(join(folder,'git'),'#!/bin/sh\nexit 1\n',{mode:0o700});
    expect(await gitProgram(['.','',bin,alias].join(delimiter))).toBeUndefined();
    expect(await gitProgram(local,root)).toBeUndefined();
    expect(await gitProgram([alias,local].join(delimiter))).toBe(join(local,'git'));
  });
  it.skipIf(process.platform==='win32')('probes only the version and never forwards credentials or user configuration',async()=>{
    const folder=temp();
    vi.stubEnv('TEST_CREDENTIAL','SECRET');
    writeFileSync(join(folder,'git'), '#!/bin/sh\n[ "$#" = 1 ] && [ "$1" = --version ] && [ "$PWD" = / ] && [ -z "$TEST_CREDENTIAL" ] && [ "$GIT_CONFIG_NOSYSTEM" = 1 ] && [ "$GIT_TERMINAL_PROMPT" = 0 ] || exit 2\necho "git version 2.52.1"\n', {mode:0o700});
    expect(await checkGit(folder)).toEqual({state:'ready',version:'2.52.1'});
    writeFileSync(join(folder,'git'),'#!/bin/sh\necho PRIVATE\nexit 1\n');
    expect(await checkGit(folder)).toEqual({state:'failed'});
  });
  it('explains a missing or damaged package without downloading a replacement',async()=>{
    const userData=temp();
    const base={path:join(userData,'empty'),userData,arch:process.arch};
    expect((await prepareNode(base)).info).toMatchObject({source:'unavailable',issue:'development'});
    const archive=join(userData,'node.tar.gz');
    expect((await prepareNode({...base,archive})).info).toMatchObject({source:'unavailable',issue:'archive'});
    writeFileSync(archive,'invalid');
    expect((await prepareNode({...base,archive})).info).toMatchObject({source:'unavailable',issue:'archive'});
    expect(existsSync(join(userData,'runtime'))).toBe(false);
  });
});

describe('first-run preferences',()=>{
  it('remembers a provider selection and only one sample identity without bypassing the test',()=>{
    const state=new Map<string,string>();
    vi.stubGlobal('localStorage',{
      getItem:(key:string)=>state.get(key),setItem:(key:string,value:string)=>state.set(key,value),
      removeItem:(key:string)=>state.delete(key),
    });
    const projectKey='a'.repeat(64);
    rememberIntro({selection:'codex',deferred:true});
    rememberSample({projectKey,isGit:false});
    expect(initialIntro()).toEqual({selection:'codex',deferred:true});
    expect(initialSample()).toEqual({projectKey,isGit:false});
    rememberSample({projectKey,isGit:false,gitTimedOut:true});
    expect(initialSample()).toEqual({projectKey,isGit:false,gitTimedOut:true});
    rememberSample({projectKey,isGit:true,gitTimedOut:true});
    expect(initialSample()).toEqual({projectKey,isGit:true});
    expect(state.has('agent-hub-setup')).toBe(false);
    expect(needsSetup('pending',true)).toBe(true);
    expect(needsSetup(null,true)).toBe(false);
    state.set('agent-hub-setup-view','{"selection":"custom:codex","deferred":"yes","verified":true}');
    state.set('agent-hub-starter','{"projectKey":"../other","isGit":true}');
    expect(initialIntro()).toEqual({selection:undefined,deferred:false});
    expect(initialSample()).toBeUndefined();
    rememberIntro();rememberSample();
    expect(state.size).toBe(0);
  });
  it('handles a denied preference store without marking a connection ready',()=>{
    vi.stubGlobal('localStorage',undefined);
    expect(()=>{rememberIntro({selection:'codex'});rememberSample();}).not.toThrow();
    expect(initialIntro().selection).toBeUndefined();
    expect(initialSample()).toBeUndefined();
  });
  it('only translates known errors and never prints a rejected command or path',()=>{
    const secret='SECRET';
    expect(starterMessage(Error(secret))).not.toContain(secret);
    expect(starterMessage(new StarterError('register'))).not.toBe(starterMessage(Error(secret)));
    expect(starterMessage(new StarterError('nested'))).not.toBe(starterMessage(new StarterError('create')));
  });
  it('expires an unresponsive scan, ignores a late reply and allows a new scan',async()=>{
    vi.useFakeTimers();
    let release!:(result:string)=>void;
    const pending=setupDeadline(new Promise<string>(resolve=>{release=resolve;}),20);
    const expired=expect(pending).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(20);
    await expired;
    expect(await setupDeadline(Promise.resolve('new'))).toBe('new');
    release('late');
    expect(vi.getTimerCount()).toBe(0);
  });
});
