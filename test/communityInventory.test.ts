import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, linkSync, rmSync, renameSync, promises as fs, symlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { canonicalPath } from '../src/core/windowsPaths.js';
import { inventory } from '../desktop/electron/communityInventory.js';
import { createTrialDirectory, trialResidue } from '../desktop/electron/trialResidue.js';
import type { CommunityStorage } from '../desktop/src/shared/community.js';

const paths: string[] = [];
let base: string;
beforeEach(() => {
  base = mkdtempSync(join(canonicalPath(tmpdir()), 'ah-b2-fixture-'));
  paths.push(base);
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const path of paths.splice(0)) rmSync(path, {recursive: true, force: true, maxRetries: 2});
});
function put(path: string, text = 'PRIVATE') {
  mkdirSync(dirname(path), {recursive:true});
  writeFileSync(path, text);
  return path;
}
const k = '1'.repeat(64);
const id = '20261222-080045-1aaf';
describe('private storage totals', () => {
  it('returns sizes only for known layouts, without parsing or trimming records', async () => {
    const home = join(base, 'hub');
    put(join(base,'Cache','Cache_Data','PRIVATE'));
    put(join(base,'Code Cache','js','PRIVATE'));
    put(join(base,'desktop-health.json'));
    put(join(home,'runs',id,'PRIVATE.log'));
    put(join(home,'runs',id,'checkpoint.json'));
    put(join(home,'runs','other','x.log'));
    put(join(home,'workspaces',k+'.chats','secret.json'));
    put(join(home,'workspaces',k+'.json'));
    put(join(home,'workspaces',k+'.work-sessions','secret.json'));
    put(join(home,'workspaces',k+'.consultations','secret.json'));
    put(join(home,'workspaces',k+'.media','cid','image'));
    put(join(home,'artifacts',k,'out'));
    put(join(home,'worktrees','project-12345678',id,'file'));
    put(join(home,'worktrees','project','file'));
    put(join(home,'workspaces','PRIVATE.json'));
    put(join(home,'connections.json'));
    const copied = await inventory(base, home);
    expect(copied.incomplete).toBe(false);
    expect(copied.groups).toHaveLength(5);
    for (const [group, count] of Object.entries({logs:2,media:2,history:4,cache:2,workspaces:1})) {
      expect(copied.groups.find(x=>x.group===group)).toEqual({group, count, bytes: count*7});
    }
    expect(JSON.stringify(copied)).not.toMatch(/PRIVATE|secret|token|removable|\.log/);
    expect((await inventory(base, home, () => false)).incomplete).toBe(true);
  });
  it('excludes ambiguous links and has a traversal depth limit', async () => {
    const target = put(join(base, 'outside', 'history'));
    const cache=join(base, 'GPUCache');
    mkdirSync(cache);
    symlinkSync(dirname(target), join(cache, 'elsewhere'), process.platform==='win32'?'junction':'dir');
    linkSync(target, join(cache,'alias'));
    put(join(cache,'x/'.repeat(26),'extra'));
    expect(await inventory(base, join(base, 'missing'))).toEqual({incomplete:true, groups:[]});
    expect(existsSync(target)).toBe(true);
  });
});

async function receipt(options: {disable?:boolean}={}) {
  const active = { busy: false, projects: [] as string[] };
  const trash = vi.fn(async (_path: string) => {});
  const cleanup = trialResidue({busy:()=>active.busy, projects:()=>active.projects, trash});
  const remove = vi.fn(async () => { throw Error('PRIVATE lock'); });
  const copy = await createTrialDirectory(cleanup.remember, remove);
  const folder = dirname(copy.target);
  paths.push(folder);
  const data = put(join(copy.target,'PRIVATE.txt'));
  async function inspect() {
    const report:CommunityStorage = {busy:false, incomplete:false, groups:[]};
    await cleanup.inspect(report);
    return report;
  }
  expect((await inspect()).groups).toEqual([]);
  if (!options.disable) {
    await expect(copy.release()).rejects.toThrow();
    expect(remove).toHaveBeenCalledOnce();
  }
  const group=(await inspect()).groups[0];
  return {active, cleanup, data, trash, folder, inspect, token:group?.token ?? '', group, copy, remove};
}
describe('ended preview receipts', () => {
  it('neither scans tmpdir nor accepts names from clients, one confirmation per receipt', async () => {
    const unrelated=mkdtempSync(join(canonicalPath(tmpdir()), 'agent-hub-trial-'));
    paths.push(unrelated);
    put(join(unrelated, 'project', 'PRIVATE.txt'));
    const {cleanup, trash, folder, inspect, token, group}=await receipt();
    expect(group).toEqual({group:'trials',token: expect.any(String),count:1,bytes:7,removableBytes:7, removableCount:1});
    const accept=vi.fn(async (_bytes:number,_count:number)=>true);
    await expect(cleanup.clean(unrelated, accept)).rejects.toThrow();
    expect(await cleanup.clean(token, async()=>false)).toBeUndefined();
    expect(trash).not.toHaveBeenCalled();
    await expect(cleanup.clean(token, accept)).rejects.toThrow();
    const next=(await inspect()).groups[0].token!;
    expect(await cleanup.clean(next, accept)).toEqual({group:'trials',removed:1,skipped:0,bytes:7});
    expect(accept.mock.calls).toEqual([[7,1]]);
    expect(trash.mock.calls).toEqual([[folder]]);
    expect((await inspect()).groups).toEqual([]);
    expect(existsSync(unrelated)).toBe(true);
  });
  it.each(['changed','replaced','busy','project','late','git','locked','reloaded'])('skips %s during confirmation', async scenario=>{
    const {cleanup, folder, trash, active, data, token, inspect}=await receipt();
    const result = await cleanup.clean(token, async()=>{
      if(scenario==='changed') writeFileSync(data,'UPDATED');
      if(scenario==='replaced') { renameSync(folder,join(base,'old')); put(data); }
      if(scenario==='busy') active.busy=true;
      if(scenario==='project') active.projects.push(dirname(data));
      if(scenario==='late') vi.spyOn(Date,'now').mockReturnValue(Date.now()+121000);
      if(scenario==='git') put(join(dirname(data),'.git','config'));
      if(scenario==='locked') trash.mockRejectedValueOnce(Error('PRIVATE'));
      if(scenario==='reloaded') await inspect();
      return true;
    });
    expect(result).toEqual({group:'trials',removed:0,skipped:1,bytes:0});
    if (scenario!=='locked') expect(trash).not.toHaveBeenCalled();
    expect(existsSync(data)).toBe(true);
    await expect(cleanup.clean(token, async()=>true)).rejects.toThrow();
  });
  it('checks the bytes even when the filesystem reports the same size and file times', async () => {
    const {cleanup, data, token, trash} = await receipt();
    // Simulate a write hidden by coarse filesystem timestamps. The path, file
    // size and stat results stay identical, but the handle reads new bytes.
    const original = await fs.lstat(data, {bigint:true});
    const other = await fs.open(put(join(base, 'other'), 'UPDATED'), 'r');
    try {
      vi.spyOn(other, 'stat').mockResolvedValue(original);
      vi.spyOn(fs, 'open').mockResolvedValueOnce(other);
      const result = await cleanup.clean(token, async () => true);
      expect(result).toEqual({group:'trials',removed:0,skipped:1,bytes:0});
      expect(trash).not.toHaveBeenCalled();
    } finally {
      await other.close();
    }
  });
  it('keeps the copy if the final read fails', async () => {
    const {cleanup, data, token, trash} = await receipt();
    vi.spyOn(fs, 'open').mockRejectedValueOnce(Error('file locked'));
    expect(await cleanup.clean(token, async () => true))
      .toEqual({group:'trials',removed:0,skipped:1,bytes:0});
    expect(trash).not.toHaveBeenCalled();
    expect(existsSync(data)).toBe(true);
  });
  it('leaves a replacement alone even at ordinary teardown', async()=>{
    const {folder,data,copy,remove,inspect}=await receipt({disable:true});
    renameSync(folder,join(base,'original'));
    put(data);
    await expect(copy.release()).rejects.toThrow();
    expect(remove).not.toHaveBeenCalled();
    expect((await inspect()).groups).toEqual([]);
    expect(existsSync(data)).toBe(true);
  });
});
