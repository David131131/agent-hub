import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { removable, report, textLimit } from '../desktop/src/components/community/model.js';
import type { CommunityInfo, CommunityStorage } from '../desktop/src/shared/community.js';
import { communityBeta } from '../desktop/src/i18n/communityBeta.js';

const info:CommunityInfo={
  version:'1.0.0-beta.2',language:'en',platform:'darwin',arch:'arm64',channel:'beta',diagnostics:[],
};
const group:CommunityStorage['groups'][number]={
  group:'index',bytes:1800,count:3,token:'opaque',removableCount:1,removableBytes:200,
};
function preview(changes:Partial<typeof group>,data:Partial<CommunityStorage>={}) {
  const row={...group,...changes};
  return removable({groups:[row],busy:false,incomplete:false,...data},row);
}
describe('Community feedback',()=>{
  it('only prints recognized fields, never an expanded host response',()=>{
    const entry={issue:'main',active:12,code:31,at:1699999999999,phase:'thinking',raw:'PRIVATE',uptimeMinutes:5555555} as const;
    const payload={...info,diagnostics:[entry,entry],email:'PRIVATE',key:'PRIVATE',path:'/PRIVATE/home',body:'PRIVATE'};
    const text=report(payload);
    expect(text).toContain(info.version);
    expect(text).toContain('macOS · arm64');
    expect(text.match(/31/g)).toHaveLength(1);
    expect(text).not.toMatch(/PRIVATE|1699999999999|5555555/);
    expect(text.length).toBeLessThan(textLimit);
  });

  it('drops stray strings even in known fields',()=>{
    const payload={...info,version:'1.0.0 PRIVATE',platform:'PRIVATE',arch:'PRIVATE',language:'PRIVATE',
      diagnostics:[{issue:'PRIVATE',phase:'PRIVATE',code:'PRIVATE'},{issue:'renderer',phase:'PRIVATE'}]};
    expect(report(payload as unknown as CommunityInfo)).not.toContain('PRIVATE');
  });

  it('keeps translations and template parameters aligned',()=>{
    const slots=(s:string)=>s.match(/\{\d+\}/g)?.sort() ?? [];
    for(const [zh,en] of Object.entries(communityBeta)) {
      expect(slots(en)).toEqual(slots(zh));
      expect(en).not.toMatch(/[一-龥]/);
    }
  });
});

describe('Cleanup scope',()=>{
  it('previews only the eligible subset, including a verified group in a partial result',()=>{
    expect(preview({})).toEqual({count:1,bytes:200,token:'opaque'});
    expect(preview({group:'trials'},{incomplete:true})).toEqual({count:1,bytes:200,token:'opaque'});
  });
  it.each(['history','recovery','media','cache','logs','workspaces'] as const)('always protects %s',name=>{
    expect(preview({group:name})).toBeUndefined();
  });
  it('invalidates a stale group even when its display values look identical',()=>{
    expect(preview({},{groups:[{...group}]})).toBeUndefined();
    expect(preview({},{busy:true})).toBeUndefined();
    for (const changes of [{token:undefined},{token:' '},{removableBytes:undefined},{removableBytes:1801},
        {removableCount:0},{removableCount:4},{removableCount:2.2},{removableBytes:-1},{count:Infinity}]) {
      expect(preview(changes)).toBeUndefined();
    }
  });
});

describe('Community files',()=>{
  it('keeps both issue forms bilingual and the installer link independent of beta versions',()=>{
    for(const path of ['README.md','README.zh-CN.md']) {
      const doc=readFileSync(path,'utf8');
      expect(doc).toContain('/releases/latest');
      expect(doc).not.toContain('/download/v0.');
      for(const file of ['bug_report.yml','feature_request.yml']) {
        expect(doc).toContain('?template='+file);
        const form=readFileSync('.github/ISSUE_TEMPLATE/'+file,'utf8');
        expect(form).toContain('SECURITY.md');
        expect(form).toMatch(/[一-龥]/);
      }
    }
  });
});
