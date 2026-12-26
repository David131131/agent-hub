// Independent reference for generated, structurally valid chronological events.
// Deliberately brute-force. No heap, availability cache or reverse index.
import {isDeepStrictEqual as same} from 'node:util'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
const {replay}=await import(pathToFileURL(resolve(process.argv[2],'stock.mjs')))
const cmp=(a,b)=>a===b?0:a<b?-1:1
function reference(rows){
 const lots=new Map(), used=new Set(), open=new Map(), results=[]
 const close=(name,release)=>{
   for(const pick of open.get(name)){
     const lot=lots.get(pick.lot)
     lot.held-=pick.qty
     if(release)lot.free+=pick.qty
   }
   open.delete(name)
 }
 for(const e of rows){
   const {id,day,order}=e
   for(const [name,items] of open) if(items.some(p=>lots.get(p.lot).expires<=day))close(name,true)
   for(const [key,l] of lots)if(l.expires<=day)lots.delete(key)
   const r={id,code:'OK'}
   results.push(r)
   if(e.op==='receive'){
     lots.set(e.lot,{lot:e.lot,sku:e.sku,expires:e.expires,free:e.qty,held:0})
   } else if(e.op==='hold'){
     if(used.has(order)){r.code='ORDER_EXISTS';continue}
     const need=new Map()
     for(const i of e.items)need.set(i.sku,(need.get(i.sku)||0)+i.qty)
     const picks=[]
     for(const sku of [...need.keys()].sort()){
       let n=need.get(sku)
       for(const l of [...lots.values()].filter(x=>x.sku===sku && x.free>0).sort((a,b)=>a.expires-b.expires||cmp(a.lot,b.lot))){
         const qty=Math.min(l.free,n)
         picks.push({lot:l.lot,qty})
         if(!(n-=qty))break
       }
       if(n){r.code='SHORT';break}
     }
     if(r.code==='OK'){
       for(const p of picks){const l=lots.get(p.lot);l.free-=p.qty;l.held+=p.qty}
       open.set(order,picks);used.add(order);r.picks=picks
     }
   } else if(e.op==='ship'||e.op==='cancel'){
     if(open.has(order))close(order,e.op==='cancel')
     else r.code='NOT_OPEN'
   }
 }
 return {results,stock:[...lots.values()].sort((a,b)=>cmp(a.lot,b.lot)),open:[...open.keys()].sort()}
}
let seed=20261226
const int=n=>{seed=(Math.imul(1664525,seed)+1013904223)>>>0;return Math.floor((seed/4294967296)*n)}
const sk=()=>['A','B','__proto__','茶'][int(4)]
function generate(){
 const rows=[];let day=0
 for(let i=0;i<300;i++){
   if(int(18)===0)day++
   const k=int(100),id='e'+i,order='o'+int(55)
   if(k<42)rows.push({id,day,op:'receive',sku:sk(),lot:'L'+i,expires:day+1+int(6),qty:1+int(14)})
   else if(k<72)rows.push({id,day,op:'hold',order,items:Array.from({length:1+int(4)},()=>({sku:sk(),qty:1+int(8)}))})
   else rows.push({id,day,op:k<85?'ship':k<98?'cancel':'tick',order})
 }
 return rows
}
const count=500
let passed=0,first
for(let i=0;i<count;i++){
 const rows=generate()
 const expected=reference(rows)
 try{
  const {stock,results,open}=replay(structuredClone(rows))
  if(same({stock,results,open},expected)){passed++;continue}
  const j=expected.results.findIndex((r,t)=>!same(r,results[t]))
  first??={sample:i,firstMismatch:j>=0?j:'end state',expected:expected.results[j],actual:results[j]}
 }catch(e){first??={sample:i,message:String(e).slice(0,100)}}
}
console.log(JSON.stringify({seed:20261226,count,passed,first},null,2))
