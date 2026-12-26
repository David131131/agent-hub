import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { projectKey } from '../src/core/projectIdentity.js';
import { ProjectStatus, readProjectStatus } from '../desktop/electron/projectStatus.js';

describe('project status for the active workspace', () => {
  let dir: string;
  let key: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'hub-status-'));
    key = projectKey(dir);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args:string[]) => execFileSync('git', args, {cwd:dir});
  it('distinguishes an ordinary folder from an empty Git repository', async () => {
    expect(await readProjectStatus(dir,key)).toEqual({kind:'folder'});
    git('init','-q');
    expect(await readProjectStatus(dir,key)).toEqual({kind:'repository',clean:true,files:[],limited:false});
  });
  it('shares only concurrent checks for one identity and refreshes after completion', async () => {
    git('init','-q');
    const probes = new ProjectStatus();
    const [first, second] = await Promise.all([probes.read(dir,key), probes.read(dir,key)]);
    expect(first).toMatchObject({kind:'repository',clean:true});
    expect(second).toBe(first);
    writeFileSync(join(dir,'after.txt'),'new');
    expect(await probes.read(dir,key)).toMatchObject({kind:'repository',clean:false,files:[{name:'after.txt'}]});
    probes.dispose();
  });
  it('shows names and change types, without reading file contents into the result', async () => {
    git('init','-q');
    writeFileSync(join(dir,'中文 a.md'),'this content stays private');
    git('add','中文 a.md');
    writeFileSync(join(dir,'other.txt'),'untracked');
    const value = await readProjectStatus(dir,key);
    expect(value).toMatchObject({kind:'repository',clean:false,limited:false});
    expect(value.kind==='repository' && value.files).toEqual(expect.arrayContaining([
      {name:'中文 a.md',status:'A'}, {name:'other.txt',status:'??'},
    ]));
    expect(JSON.stringify(value)).not.toContain('private');
  });
  it('bounds long lists and does not misreport a truncated result as clean', async () => {
    git('init','-q');
    for(let i=0;i<105;i++) writeFileSync(join(dir,'file-'+i),'');
    const status=await readProjectStatus(dir,key);
    expect(status).toMatchObject({kind:'repository',clean:false,limited:true});
    expect(status.kind==='repository' && status.files).toHaveLength(100);
  });
  it('does not show repository-relative names in a nested project', async () => {
    git('init','-q');
    const sub=join(dir,'sub');
    mkdirSync(sub);
    writeFileSync(join(sub,'item'),'');
    writeFileSync(join(dir,'outside'),'');
    expect(await readProjectStatus(sub,projectKey(sub))).toEqual({kind:'repository',clean:false,limited:true,files:[]});
  });
  it('discards the results of a replaced folder and shuts down outstanding checks', async () => {
    const folder=join(dir,'folder');
    mkdirSync(folder);
    const late=readProjectStatus(folder,projectKey(folder));
    renameSync(folder,join(dir,'other'));
    mkdirSync(folder);
    expect(await late).toEqual({kind:'unavailable'});
    const probes=new ProjectStatus();
    const pending=probes.read(dir,key);
    probes.dispose();
    expect(await pending).toEqual({kind:'unavailable'});
  });
  it('rejects a new folder at the same location before starting Git', async () => {
    const folder=join(dir,'project');
    mkdirSync(folder);
    const before=projectKey(folder);
    renameSync(folder,join(dir,'moved'));
    mkdirSync(folder);
    await expect(readProjectStatus(folder,before)).rejects.toThrow('项目目录已改变');
  });
});
