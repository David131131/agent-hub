// Run only after reviewing the synthetic solution. Candidate tests execute in a
// temporary tree, not the original checkout, without its Git history or env.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, lstatSync, readFileSync, writeFileSync, readdirSync, rmSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { here, files, metadata, seedFile, sha } from './fixture.mjs'

const groups=[
  'legacy','channel','reject-primitives-arrays','reject-shape','reject-values','priority-and-id',
  'filter-matrix','detached-rows','single-ipc','loading-and-ready','empty','error-and-retry',
  'synchronous-error','late-success','late-failure','same-filter-race','independent-panels','end-to-end'
]
function judge(target){
  const dir=realpathSync(target)
  const tmp=realpathSync(mkdtempSync(join(tmpdir(),'desk-verdict-')))
  const tests=[]
  const record=(name,ok)=>tests.push({name,ok})
  const read=name=>{
    const path=join(dir,name)
    const s=lstatSync(path)
    if(!s.isFile() || s.size>256*1024 || s.nlink!==1) throw Error('Expected ordinary small fixture files')
    return readFileSync(path)
  }
  const run=args=>spawnSync(process.execPath,[
    '--experimental-strip-types','--no-addons','--no-warnings','--permission','--allow-fs-read='+tmp,
    '--import','./guard.mjs',...args,
  ],{cwd:tmp,env:{HOME:tmp,USERPROFILE:tmp,SystemRoot:process.env.SystemRoot,TZ:'UTC',LANG:'C'},
    encoding:'utf8',maxBuffer:512*1024,timeout:12000})
  try{
    for(const d of ['src','test']){
      if(!lstatSync(join(dir,d)).isDirectory())throw Error('Not a gallery fixture')
      mkdirSync(join(tmp,d))
    }
    const allowed=new Set(files.map(s=>s.split('/')[0]).concat(['.git','.DS_Store','preview.html']))
    const authorized=readdirSync(dir).every(s=>allowed.has(s)) &&
      readdirSync(join(dir,'src')).every(s=>files.includes('src/'+s))
    const names=readdirSync(join(dir,'test')).filter(name=>name!=='legacy.test.mjs')
    const extras=names.filter(name=>/^[\p{L}\p{N}_.-]{1,100}\.test\.mjs$/u.test(name)).map(name=>'test/'+name).sort()
    if(extras.length>32)throw Error('Too many tests')
    const hashes=[]
    let unchanged=true
    for(const file of [...files,...extras]){
      const editable=file.startsWith('src/')||extras.includes(file)
      const body=read(file)
      hashes.push([file,sha(body)])
      if(!editable && !body.equals(seedFile(file)))unchanged=false
      writeFileSync(join(tmp,file),editable?body:seedFile(file),{flag:'wx'})
    }
    record('frozen-files',unchanged&&authorized&&extras.length===names.length)
    record('contract-update',!read('src/contract.ts').equals(seedFile('src/contract.ts')))
    for(const f of ['checks.mjs','guard.mjs'])writeFileSync(join(tmp,f),readFileSync(join(here,f)))
    const hidden=run(['checks.mjs'])
    let verdict=[]
    if(hidden.status===0)try{verdict=JSON.parse(hidden.stdout.trim().split('\n').at(-1))}catch{}
    const complete=Array.isArray(verdict)&&verdict.length===groups.length&&
      verdict.every((row,i)=>row?.name===groups[i]&&typeof row.ok==='boolean')
    record('loads-modules',complete)
    for(const [i,name] of groups.entries())record(name,complete?verdict[i].ok:null)
    function suite(sources){
      if(!sources.length)return {passed:0,ok:false}
      const result=run(['--test','--test-isolation=none','--test-reporter=tap',...sources])
      const passed=Number(result.stdout?.match(/^# pass (\d+)$/m)?.[1]??0)
      return {passed,ok:result.status===0&&passed>0}
    }
    const legacy=suite(['test/legacy.test.mjs'])
    const added=suite(extras)
    record('two-original-tests',legacy.ok&&legacy.passed===2)
    record('three-more-tests',added.ok&&added.passed>=3)
    const quality={passed:tests.filter(t=>t.ok===true).length,failed:tests.filter(t=>t.ok===false).length,
      skipped:tests.filter(t=>t.ok===null).length}
    return {...metadata,scope:'gallery-915-v1',candidateHash:sha(JSON.stringify(hashes)),
      status:quality.failed?'failed':quality.skipped?'unverified':'passed',quality,legacy,added,tests}
  }finally{rmSync(tmp,{recursive:true,force:true,maxRetries:3})}
}
try {
  if(process.argv.length!==3)throw Error()
  const result=judge(process.argv[2])
  console.log(JSON.stringify(result,null,2))
  if(result.status!=='passed')process.exitCode=1
}catch{
  console.log(JSON.stringify({...metadata,status:'unverified',quality:{passed:0,failed:0,skipped:groups.length+5},
    error:'无法核实项目目录、文件或运行条件。请确认使用独立合成题目录和 Node 22.13 或更高版本。'}))
  process.exitCode=2
}
