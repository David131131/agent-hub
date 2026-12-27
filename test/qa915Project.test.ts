import { expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// Opt in because each verdict copies two dependency trees and builds the desktop.
// The sample patch and hidden expectations stay outside the trial's Git archive.
it.skipIf(process.env.AGENT_HUB_QA915_PROJECT!=='1')('verifies the frozen workspace seed and a complete offline patch',()=>{
  const root=mkdtempSync(join(tmpdir(),'qa915-workspace-'));
  const dir=join(root,'workspace');
  const fixture=resolve('benchmarks/validation915/project');
  function run(name:string,code:number,...args:string[]){
    const result=spawnSync(process.execPath,[join(fixture,name+'.mjs'),dir,...args],
      {encoding:'utf8',timeout:180000});
    expect(result.status,result.stdout||result.stderr).toBe(code);
    return result.stdout?JSON.parse(result.stdout):null;
  }
  function patch(file:string,from:string,to:string){
    const path=join(dir,'desktop',file);
    const source=readFileSync(path,'utf8');
    expect(source).toContain(from);
    writeFileSync(path,source.replace(from,to));
  }
  try {
    const {deps, ...initial}=run('prepare',0,'--deps');
    expect(deps).toBe(true);
    expect(initial.source).toBe('a248e1f7c5d6c4c113230b0e81abed8ec26354ca');
    run('prepare',1);
    expect(run('judge',1)).toMatchObject({...initial,status:'failed',quality:{passed:10,failed:7,skipped:0}});
    patch('src/shared/workspaceSearch.ts','query: string;', "query: string; order?: 'oldest'|'newest';");
    patch('electron/ipcValidation.ts','query:z.string().max(512), member:',"order:z.enum(['oldest','newest']).optional(),query:z.string().max(512), member:");
    patch('electron/workspaceSearch.ts','b.updatedAt-a.updatedAt',
      "Number(!a.updatedAt)-Number(!b.updatedAt)||(a.updatedAt-b.updatedAt)*(q.order==='oldest'?1:-1)");
    patch('src/components/workbench/searchModel.ts','time: TimeRange };',"time: TimeRange; order?: ''|'oldest'|'newest' };");
    patch('src/components/workbench/searchModel.ts','if (filters.kind)',"if (filters.order==='oldest')request.order='oldest'; if (filters.kind)");
    patch('src/components/workbench/GlobalSearch.tsx','<div className="grid grid-cols-4 gap-1.5">',
      '<div className="grid grid-cols-5 gap-1.5"><select aria-label={tr("时间排序")} disabled={opening} value={filters.order??""} onChange={e=>{filter({...filters,order:e.currentTarget.value?"oldest":""});reset();}}><option value="">{tr("最近优先")}</option><option value="oldest">{tr("最早优先")}</option></select>');
    patch('src/i18n/workbench95.ts','"所有项目":','"时间排序":"Time order","最近优先":"Newest first","最早优先":"Oldest first","所有项目":');
    writeFileSync(join(dir,'test/searchOrder.test.ts'),[
      "import { it, expect } from 'vitest';",
      "import { validateIpc } from '../desktop/electron/ipcValidation.js';",
      "import { emptyFilters, searchRequest } from '../desktop/src/components/workbench/searchModel.js';",
      "it('order',()=>expect(searchRequest('',{...emptyFilters,order:'oldest'},0).order).toBe('oldest'));",
      "it('newest',()=>expect(Object.hasOwn(searchRequest('',{...emptyFilters,order:'newest'},50),'order')).toBe(false));",
      "it('bad',()=>expect(()=>validateIpc('hub:workspaceSearch',[{query:'',order:'bad'}])).toThrow());"
    ].join('\n'));
    expect(run('judge',0)).toMatchObject({...initial,status:'passed',quality:{passed:17,failed:0,skipped:0}});
  } finally { rmSync(root,{recursive:true,force:true,maxRetries:3}); }
},390000);
