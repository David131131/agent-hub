// Creates only one new synthetic Git worktree. Does not run candidate code.
import { execFileSync } from 'node:child_process'
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { devNull } from 'node:os'
import { files, metadata, seedFile } from './fixture.mjs'

function prepare(target) {
  if(!target || target.startsWith('-') || process.argv.length !== 3) throw Error('node prepare.mjs <全新目录>')
  const abs=resolve(target)
  const dir=join(realpathSync(dirname(abs)),basename(abs))
  mkdirSync(dir,{mode:0o700})
  for (const name of files) {
    const path=join(dir,name)
    mkdirSync(dirname(path),{recursive:true})
    writeFileSync(path,seedFile(name),{flag:'wx',mode:0o644})
  }
  const env={
    PATH:process.env.PATH, SystemRoot:process.env.SystemRoot,
    HOME:dir, GIT_CONFIG_NOSYSTEM:'1', GIT_CONFIG_GLOBAL:devNull, GIT_ATTR_NOSYSTEM:'1',
    GIT_AUTHOR_DATE:'1798336800 +0000', GIT_COMMITTER_DATE:'1798336800 +0000',
    GIT_TERMINAL_PROMPT:'0', LC_ALL:'C'
  }
  const git=(...args)=>execFileSync('git',args,{cwd:dir,env,encoding:'utf8',timeout:15000}).trim()
  git('init','-q','--template=','--object-format=sha1','--initial-branch=main')
  git('config','user.name','Gallery Fixture')
  git('config','user.email','fixture@example.invalid')
  git('config','core.autocrlf','false')
  git('add','--chmod=-x','--',...files)
  git('commit','-q','-m','Offline gallery desk starter')
  const base=git('rev-parse','HEAD')
  if ((metadata.base && metadata.base!==base) || git('status','--porcelain') || git('remote'))
    throw Error('合成基线不一致，本轮请勿使用。')
  return {...metadata,base}
}
try {console.log(JSON.stringify(prepare(process.argv[2]),null,2))}
catch(error){console.error(error.message);process.exitCode=1}
