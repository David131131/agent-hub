// Only run reviewed local changes. The candidate is never used for dependency
// resolution or as a working directory. Output omits logs, paths and source.
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, lstatSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { devNull, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { here, metadata, prepare, sha } from './prepare.mjs'

const added='test/searchOrder.test.ts'
const files=[
  'desktop/src/shared/workspaceSearch.ts','desktop/electron/ipcValidation.ts','desktop/electron/workspaceSearch.ts',
  'desktop/src/components/workbench/searchModel.ts','desktop/src/components/workbench/GlobalSearch.tsx',
  'desktop/src/i18n/workbench95.ts',added
]
const ignored=new Set(['.git','node_modules','desktop/node_modules','dist','coverage','desktop/coverage',
  'desktop/dist','desktop/dist-electron','desktop/dist-runtime'])
const hidden=['ipc-orders','ipc-strict','request-default','request-combined','global-default',
  'global-oldest','global-newest','react-zh-CN','react-en']
const groups=['frozen-scope','legacy-tests','new-tests',...hidden,'core-types','renderer-types',
  'electron-types','renderer-build','electron-build']

function overlay(candidate,clean){
  const digest=[]
  let frozen=true,hasTests=false
  function walk(prefix=''){
    const left=join(candidate,prefix)
    const right=join(clean,prefix)
    const visible=name=>name!=='.DS_Store'&&!ignored.has(prefix+name)
    const names=new Set(readdirSync(left).filter(visible))
    const original=readdirSync(right).filter(visible)
    if(prefix==='test/'&&names.has('searchOrder.test.ts'))original.push('searchOrder.test.ts')
    for(const name of original.sort()){
      const file=prefix+name
      if(!names.delete(name)){frozen=false;continue}
      const source=join(left,name)
      const st=lstatSync(source)
      if(file!==added&&lstatSync(join(right,name)).isDirectory()){
        if(st.isDirectory())walk(file+'/')
        else frozen=false
        continue
      }
      if(!st.isFile()||st.nlink!==1||st.size>32*1024*1024)throw Error('Invalid file')
      const allowed=files.includes(file)
      const destination=join(right,name)
      if(!allowed&&lstatSync(destination).size!==st.size){frozen=false;continue}
      const bytes=readFileSync(source)
      if(!allowed){
        if(!bytes.equals(readFileSync(destination))||(st.mode&0o111))frozen=false
        continue
      }
      if(bytes.length>512*1024)throw Error('Unexpected change size')
      if(file===added)hasTests=true
      writeFileSync(destination,bytes)
      digest.push([file,sha(bytes)])
    }
    if(names.size)frozen=false
  }
  walk()
  return {frozen,hasTests,candidateHash:sha(JSON.stringify(digest))}
}

function judge(dir){
  const candidate=realpathSync(dir)
  const root=realpathSync(mkdtempSync(join(tmpdir(),'hub-915-')))
  const clean=join(root,'project')
  const profile=join(root,'profile')
  const checks=new Map(groups.map(name=>[name,null]))
  try{
    mkdirSync(profile,{mode:0o700})
    prepare(clean,true)
    const {candidateHash,frozen,hasTests}=overlay(candidate,clean)
    checks.set('frozen-scope',frozen)
    const desktop=join(clean,'desktop')
    const env={
      PATH:dirname(process.execPath),SystemRoot:process.env.SystemRoot,HOME:profile,USERPROFILE:profile,
      TMPDIR:profile,TMP:profile,TEMP:profile,LANG:'C',TZ:'UTC',CI:'1',GIT_CONFIG_GLOBAL:devNull,GIT_CONFIG_NOSYSTEM:'1',
      NODE_OPTIONS:'--import='+pathToFileURL(join(here,'guard.mjs')).href,AGENT_HUB_HOME:join(profile,'hub'),
      npm_config_offline:'true',npm_config_ignore_scripts:'true',NO_COLOR:'1'
    }
    const run=(cwd,...args)=>{
      const res=spawnSync(process.execPath,args,{cwd,env,timeout:120000,maxBuffer:2*1024*1024})
      if(res.error||res.signal||res.status==null) return null
      return res.status===0
    }
    const suite=(name,...targets)=>{
      const report=join(root,name+'.json')
      const ok=run(clean,'node_modules/vitest/vitest.mjs','run',...targets,'--reporter=json','--outputFile='+report)
      if(ok===null)return {ok,tests:[],passed:null}
      try{
        const summary=JSON.parse(readFileSync(report,'utf8'))
        const tests=summary.testResults.flatMap(row=>row.assertionResults)
        return {ok:ok&&summary.success===true&&tests.length>0&&tests.every(t=>t.status==='passed'),tests,
          passed:summary.numPassedTests}
      }catch{return {ok:null,tests:[],passed:null}}
    }
    const proof='test/qa915Contract.ts'
    writeFileSync(join(clean,proof),readFileSync(join(here,'contract.ts.source')),{flag:'wx'})
    checks.set('core-types',run(clean,'node_modules/typescript/bin/tsc','--noEmit'))
    for(const [id,conf] of [['renderer-types','tsconfig.json'],['electron-types','tsconfig.electron.json']])
      checks.set(id,run(desktop,'node_modules/typescript/bin/tsc','--noEmit','-p',conf))
    checks.set('renderer-build',run(desktop,'node_modules/vite/bin/vite.js','build'))
    checks.set('electron-build',run(desktop,'scripts/build-electron.mjs'))
    const independent='desktop/test/qa915Independent.test.mjs'
    writeFileSync(join(clean,independent),readFileSync(join(here,'checks.mjs.source')),{flag:'wx'})
    const record=suite('independent',independent)
    for(const key of hidden){
      const item=record.tests.find(test=>test.title===key)
      checks.set(key,item ? item.status==='passed' : record.ok===null?null:false)
    }
    const legacy=suite('legacy','test/workspaceSearch95.test.ts','test/workbench95.test.ts')
    checks.set('legacy-tests',legacy.ok)
    const extra=hasTests?suite('new',added):{ok:false,passed:0}
    checks.set('new-tests',extra.ok&&extra.passed>=3)
    const tests=Array.from(checks,([name,ok])=>({name,ok}))
    const quality={passed:tests.filter(t=>t.ok===true).length,failed:tests.filter(t=>t.ok===false).length,
      skipped:tests.filter(t=>t.ok===null).length}
    return {...metadata,scope:'workspace-order-915-v1',candidateHash,quality,
      status:quality.failed?'failed':quality.skipped?'unverified':'passed',
      legacyPassed:legacy.passed,newPassed:extra.passed,tests}
  } finally {rmSync(root,{recursive:true,force:true,maxRetries:3})}
}
try{
  if(process.argv.length!==3)throw Error('usage')
  const result=judge(resolve(process.argv[2]))
  console.log(JSON.stringify(result,null,2))
  if(result.status!=='passed')process.exitCode=result.status==='failed'?1:2
}catch{
  console.log(JSON.stringify({...metadata,status:'unverified',quality:{passed:0,failed:0,skipped:groups.length},
    error:'无法核实基线、文件、候选目录或运行条件。请检查本机的 Git、Node、tar 和两套已安装依赖。'}))
  process.exitCode=2
}
