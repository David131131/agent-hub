// Independent checks, copied only to the disposable evaluator directory.
import assert from 'node:assert/strict'
import {handle} from './src/main.ts'
import {createBridge} from './src/bridge.ts'
import {createPanel} from './src/panel.ts'
const entries=[]
const eq=assert.deepEqual
async function check(name,test) {
  try {await test(); entries.push({name,ok:true})}
  catch {entries.push({name,ok:false})}
}
const rows=Object.freeze([
  ['A2','east',true,3],['Q','west',false,5],['A10','east',true,3],
  ['X','east',false,2],['F','west',true,1],['K','west',true,5],
].map(([id,zone,open,priority])=>Object.freeze({id,zone,title:'工单 '+id,open,priority})))
const filter=Object.freeze({zone:'east',openOnly:true})
const query=(f,data=rows)=>handle('desk:list',f,data)
const ids=f=>query(f).map(row=>row.id)
const deny=f=>assert.throws(()=>query(f),/BAD_FILTER/)
const view=(kind,rows=[],message='')=>({kind,rows,message})
const empty=view('empty',[],'暂无工单')
const failure=view('error',[],'加载失败，请重试')
const loading=view('loading')
const ready=rows=>view('ready',rows)
function panel(list) {
  const states=[]
  const ui=createPanel({list},data=>states.push(structuredClone(data)))
  return {refresh:(z='east',o=true)=>ui.refresh(z,o),states}
}
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no});return {promise,resolve,reject}}
await check('legacy',()=>{
  const result=query(undefined)
  eq(result,rows)
  assert.notStrictEqual(result,rows)
  result.forEach((r,i)=>assert.notStrictEqual(r,rows[i]))
})
await check('channel',()=>{
  for(const c of ['desk:delete','desk:list:all','Desk:list',''])assert.throws(()=>handle(c,null,rows),/BAD_CHANNEL/)
})
await check('reject-primitives-arrays',()=>{
  for(const v of [null,1,false,'east',[],[filter]])deny(v)
})
await check('reject-shape',()=>{
  for(const v of [{},{zone:'all'},{openOnly:false},{...filter,extra:1},Object.create(filter)])deny(v)
})
await check('reject-values',()=>{
  for(const zone of ['East','all ','','north',null,0,true])deny({...filter,zone})
  for(const openOnly of [0,1,'false','true',null,undefined])deny({...filter,openOnly})
})
await check('priority-and-id',()=>eq(ids({zone:'all',openOnly:false}),['K','Q','A10','A2','X','F']))
await check('filter-matrix',()=>{
  eq(ids(filter),['A10','A2'])
  eq(ids({zone:'all',openOnly:true}),['K','A10','A2','F'])
  eq(ids({zone:'west',openOnly:false}),['K','Q','F'])
  eq(ids({zone:'west',openOnly:true}),['K','F'])
  eq(query(filter,[]),[])
})
await check('detached-rows',()=>{
  const result=query(filter)
  eq(result,[rows[2],rows[0]])
  result.forEach(row=>assert(!rows.includes(row)))
  const data=structuredClone(rows)
  const snapshot=structuredClone(data)
  query({zone:'all',openOnly:false},data)
  eq(data,snapshot)
})
await check('single-ipc',async()=>{
  const calls=[]
  const api=createBridge(async(c,p)=>{calls.push([c,p]);return query(p)})
  eq((await api.list(filter)).map(r=>r.id),['A10','A2'])
  eq(await api.list(),rows)
  eq(calls,[['desk:list',filter],['desk:list',undefined]])
})
await check('loading-and-ready',async()=>{
  const calls=[]
  const p=panel(async f=>{calls.push(f);return [rows[4],rows[1]]})
  const done=p.refresh('west',false)
  eq(p.states,[loading])
  await done
  eq(calls,[{zone:'west',openOnly:false}])
  eq(p.states,[loading,ready([rows[4],rows[1]])])
})
await check('empty',async()=>{
  const p=panel(async()=>[])
  await p.refresh()
  eq(p.states,[loading,empty])
})
await check('error-and-retry',async()=>{
  let attempt=0
  const p=panel(async()=>{if(attempt++===0)throw Error('do-not-show');return [rows[1]]})
  await p.refresh()
  await p.refresh()
  eq(p.states,[loading,failure,loading,ready([rows[1]])])
})
await check('synchronous-error',async()=>{
  const p=panel(()=>{throw Error('do-not-show')})
  await p.refresh()
  eq(p.states,[loading,failure])
})
for(const late of ['success','failure']) await check('late-'+late,async()=>{
  const old=deferred(),now=deferred()
  const queue=[old,now]
  const p=panel(()=>queue.shift().promise)
  const first=p.refresh()
  const second=p.refresh('west',false)
  now.resolve([rows[5]])
  await second
  if(late==='success')old.resolve([rows[1]])
  else old.reject(Error('old'))
  await first
  eq(p.states,[loading,loading,ready([rows[5]])])
})
await check('same-filter-race',async()=>{
  const old=deferred()
  let n=0
  const p=panel(()=>++n===1?old.promise:Promise.resolve([]))
  const first=p.refresh()
  await p.refresh()
  old.resolve([rows[4]])
  await first
  eq(p.states,[loading,loading,empty])
})
await check('independent-panels',async()=>{
  const outstanding=deferred()
  const p=panel(()=>outstanding.promise),other=panel(async()=>[])
  const first=p.refresh()
  await other.refresh()
  outstanding.resolve([rows[1]])
  await first
  eq(other.states,[loading,empty])
  eq(p.states,[loading,ready([rows[1]])])
})
await check('end-to-end',async()=>{
  const bridge=createBridge(async(c,p)=>structuredClone(handle(c,structuredClone(p),rows)))
  const states=[]
  await createPanel(bridge,v=>states.push(v)).refresh('west',true)
  eq(states,[loading,ready([rows[5],rows[4]])])
})
console.log(JSON.stringify(entries))
