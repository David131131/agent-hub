import {afterEach, it, expect, vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import {readFileSync, writeFileSync, symlinkSync, statSync, existsSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {tempDir} from './helpers.js';
import {communityLinks} from '../desktop/src/shared/community.js';
import {saveFeedback,communityURL} from '../desktop/electron/communityActions.js';
import {validateIpc} from '../desktop/electron/ipcValidation.js';

const homes: string[]=[];
function file(name='report.txt') {
  const home=tempDir();
  homes.push(home);
  return join(home,name);
}
afterEach(()=>{for (const dir of homes.splice(0)) rmSync(dir,{force:true,recursive:true});});

it('limits public feedback to five static destinations without diagnostic text',()=>{
  const repo = 'https://github.com/David131131/agent-hub';
  const expected = [repo+'/issues/new?template=bug_report.yml',repo+'/issues/new?template=feature_request.yml',
    repo+'/blob/main/docs/BETA_2.md',repo,repo+'/blob/main/SECURITY.md'];
  expect(communityLinks.map(communityURL)).toEqual(expected);
  for(const link of communityLinks) {
    expect(()=>validateIpc('hub:communityOpen',[link])).not.toThrow();
    expect(()=>validateIpc('hub:communityOpen',[link,'body'])).toThrow();
  }
  for(const link of ['constructor','__proto__','known?body=text','https://example.invalid/']) {
    expect(()=>validateIpc('hub:communityOpen',[link])).toThrow();
    expect(()=>communityURL(link as 'known')).toThrow();
  }
});

it('only accepts an opaque preview or a bounded edited report at IPC',()=>{
  const validate=(name:string,...args:unknown[])=>()=>validateIpc('hub:community'+name,args);
  expect(validate('Info')).not.toThrow();
  expect(validate('Info','raw')).toThrow();
  expect(validate('Storage',{type:'inspect'})).not.toThrow();
  expect(validate('Storage',{type:'clean',token:randomUUID()})).not.toThrow();
  for (const value of [{type:'clean',path:'/tmp'},{type:'clean',token:randomUUID(),dir:'private'},
      {type:'inspect',group:'*'}, {type:'remove'}, {type:'clean',token:'1'}])
    expect(validate('Storage',value)).toThrow();
  expect(validate('Export','反馈\n'+ 'x'.repeat(15997))).not.toThrow();
  for(const value of ['','   ','\0','x'.repeat(16001),{},true]) expect(validate('Export',value)).toThrow();
  expect(validate('Export','report','somewhere.txt')).toThrow();
});

it('requires a current window before and after save approval',async()=>{
  const target=file();
  const pick=vi.fn(async()=>target);
  expect(await saveFeedback('report',pick,()=>false)).toBe(false);
  expect(pick).not.toHaveBeenCalled();
  expect(await saveFeedback('report',async()=>undefined,()=>true)).toBe(false);
  let current=true;
  expect(await saveFeedback('report',async()=>{ current=false;return target; },()=>current)).toBe(false);
  expect(existsSync(target)).toBe(false);
});
it('writes only the edited UTF-8 text, privately, to a new file',async()=>{
  const report='反馈 · 2\nrepro\n';
  const target=file('说明 1.txt');
  expect(await saveFeedback(report,async()=>target,()=>true)).toBe(true);
  expect(readFileSync(target,'utf8')).toBe(report);
  if(process.platform!=='win32') expect(statSync(target).mode & 0o077).toBe(0);
  for(const path of [target,'relative.txt',target+'.sh',target+'.cmd',target+'.txt\0']) {
    const message = await saveFeedback('different',async()=>path,()=>true).catch((e:Error)=>e.message);
    expect(message).toContain('文本文件');
    expect(message).not.toContain(path);
  }
  expect(readFileSync(target,'utf8')).toBe(report);
});
it.runIf(process.platform!=='win32')('refuses a newly linked destination',async()=>{
  const target=file(), link=file();
  writeFileSync(target,'unchanged');
  symlinkSync(target,link);
  await expect(saveFeedback('report',async()=>link,()=>true)).rejects.toThrow('文本文件');
  expect(readFileSync(target,'utf8')).toBe('unchanged');
});
