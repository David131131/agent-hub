// Vite compares DNS lookup results for localhost even when it does not
// listen. Answer that one query in memory. Leave socket creation blocked.
import '../guard.mjs'
import dns from 'node:dns'
import { syncBuiltinESMExports } from 'node:module'
function answer(host,options){
  if(host!=='localhost')throw Error('offline validation')
  const result={address:'127.0.0.1',family:4}
  return options?.all?[result]:result
}
dns.promises.lookup=async(host,options)=>answer(host,options)
dns.lookup=(host,options,callback)=>{
  const result=answer(host,options)
  queueMicrotask(()=> (callback??options)(null,...(Array.isArray(result)?[result]:[result.address,result.family])))
}
syncBuiltinESMExports()
