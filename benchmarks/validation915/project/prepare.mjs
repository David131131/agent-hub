// A clean, one-commit copy of the v0.9.14 tracked tree. Never copies a
// checkout's .git, working files, ignored configuration, or home directory.
import { execFileSync } from 'node:child_process'
import { constants, cpSync, lstatSync, mkdirSync, readFileSync, realpathSync, readlinkSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { devNull } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

export const here=fileURLToPath(new URL('.',import.meta.url))
export const repo=resolve(here,'../../..')
export const source='a248e1f7c5d6c4c113230b0e81abed8ec26354ca'
const tree='c4c99d653b9b071e7ef9abec0d947c5fce03891a'
const base='b1bd2dd5819923fbc9c0a68a30b4d071e0966d32'
export const sha=value=>createHash('sha256').update(value).digest('hex')
const promptHash=sha(readFileSync(join(here,'prompt.txt'),'utf8').trim())
if(promptHash!=='9a47d7dfdc60e03bce01e2fdecc29862ce14a893a4b8fd3adbdb726d19cabd7c')throw Error('题面已改变。')
const env={
  PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,HOME:repo,LC_ALL:'C',
  GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:devNull,GIT_ATTR_NOSYSTEM:'1',GIT_NO_REPLACE_OBJECTS:'1',
  GIT_AUTHOR_DATE:'1798336800 +0000',GIT_COMMITTER_DATE:'1798336800 +0000',GIT_TERMINAL_PROMPT:'0',
}
const git=(cwd,...args)=>execFileSync('git',args,{cwd,env,encoding:'utf8',maxBuffer:4*1024*1024,timeout:30000}).trimEnd()
export const metadata={task:'hub-workspace-order-v1',source,base,promptHash,seedHash:sha('git-tree:'+tree)}

function inTree(path,root) {
  const r=relative(root,path)
  return r===''||(!isAbsolute(r)&&r!=='..'&&!r.startsWith('..'+sep))
}
const ignored=new Set(['.cache','.vite','.vite-temp','.vite-inspect','.DS_Store','.git'])
function copyModules(dir,part) {
  const root=join(repo,part,'node_modules')
  if(!lstatSync(root).isDirectory()||realpathSync(root)!==root)throw Error('Expected local dependency directory')
  cpSync(root,join(dir,part,'node_modules'),{
    mode:constants.COPYFILE_FICLONE,recursive:true,verbatimSymlinks:true,errorOnExist:true,force:false,
    filter(path){
      if(ignored.has(basename(path)))return false
      if(/^(\.env(?:\..*)?|\.npmrc|\.netrc|\.pypirc|id_rsa|credentials(?:\.json)?|.+\.(?:p12|key|pfx))$/i.test(basename(path)))throw Error('Unexpected dependency data')
      const st=lstatSync(path)
      if(st.isSymbolicLink()){
        const link=readlinkSync(path)
        if(isAbsolute(link)||!inTree(resolve(dirname(path),link),root)||!inTree(realpathSync(path),root))
          throw Error('External dependency link')
      }else if(!st.isDirectory()&&!st.isFile())throw Error('Unsupported dependency file')
      return true
    }
  })
}

export function prepare(target,deps=false) {
  const abs=resolve(target)
  const dir=join(realpathSync(dirname(abs)),basename(abs))
  if(inTree(dir,repo))throw Error('请使用独立的新目录，不能放到源码仓库内。')
  if(git(repo,'rev-parse',source+'^{tree}')!==tree)throw Error('需要完整的 v0.9.14 基线提交。')
  const files=git(repo,'ls-tree','-rz',source).split('\0').filter(Boolean)
  if(files.length!==1060 || files.some(f=>!/^100(644|755) blob /.test(f)||
    /(?:\t|\/)(?:\.git|node_modules|\.env(?:\..*)?|\.npmrc|\.netrc|id_rsa|credentials(?:\.json)?|.+\.(?:p12|pem|key|pfx))$/i.test(f)))
    throw Error('Unexpected tracked input')
  const tar=execFileSync('git',['archive','--format=tar',source],{cwd:repo,env,timeout:30000,maxBuffer:32*1024*1024})
  mkdirSync(dir,{mode:0o700})
  execFileSync('tar',['-xf','-','-C',dir],{env,input:tar,timeout:30000})
  git(dir,'init','-q','--template=','--object-format=sha1','--initial-branch=main')
  git(dir,'config','user.name','Workspace Fixture')
  git(dir,'config','user.email','fixture@example.invalid')
  git(dir,'config','core.autocrlf','false')
  git(dir,'add','-f','--','.')
  if(git(dir,'write-tree')!==tree)throw Error('导出的文件与基线不符。请勿使用此副本。')
  git(dir,'commit','-q','-m','Offline Agent Hub v0.9.14 snapshot')
  const id=git(dir,'rev-parse','HEAD')
  if(base&&id!==base)throw Error('初始提交不一致。')
  if(deps)for(const part of ['','desktop'])copyModules(dir,part)
  if(git(dir,'status','--porcelain')||git(dir,'remote'))throw Error('实验副本未通过检查。')
  return {...metadata,base:id,deps}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try {
    if(!process.argv[2]||process.argv[2].startsWith('-')||
        !(process.argv.length===3 || (process.argv.length===4&&process.argv[3]==='--deps')))
      throw Error('node prepare.mjs <全新目录> [--deps]')
    console.log(JSON.stringify(prepare(process.argv[2],process.argv.length===4),null,2))
  }catch(error){console.error(error.message);process.exitCode=1}
}
