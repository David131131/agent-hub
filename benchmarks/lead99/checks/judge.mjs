import assert from 'node:assert/strict'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {spawnSync} from 'node:child_process'
import {readFileSync} from 'node:fs'
import {performance} from 'node:perf_hooks'
import {isDeepStrictEqual as same} from 'node:util'
const dir=resolve(process.argv[2]), path=f=>resolve(dir,f)
const lib=await import(pathToFileURL(path('stock.mjs')))
const {replay:R}=lib, eq=assert.deepStrictEqual
const out={tests:[],environment:process.version}
function check(name,fn) {
  try { fn();out.tests.push({name,ok:true}) }
  catch(e){out.tests.push({name,ok:false,reason:e.message.slice(0,350)})}
}
const r=(id,lot,qty,expires,sku='tea',day=0)=>({id,op:'receive',day,lot,sku,qty,expires})
const h=(id,order,n=1,day=1)=>({id,op:'hold',day,order,items:typeof n==='number'?[{sku:'tea',qty:n}]:n})
const a=(id,op,order='o',day=1)=>({id,op,order,day})
const t=(day,id='t'+day)=>({id,op:'tick',day})
const lots=[r('a','B',2,9),r('b','A',3,9),r('c','C',4,4)]
const c=e=>R(e).results.map(x=>x.code)
const last=e=>R(e).results.at(-1)
const lot=(lot,free,held,expires,sku='tea')=>({lot,free,held,expires,sku})
const pick=(lot,qty)=>({lot,qty})
const cli=(input,args=['--replay'])=>{
  const x=spawnSync(process.execPath,['cli.mjs',...args],{cwd:dir,input,encoding:'utf8',timeout:5000})
  assert.equal(x.status,0,x.stderr.slice(0,180))
  return JSON.parse(x.stdout)
}
check('legacy API',()=>eq(lib.available(lots,'tea',4),5))
check('legacy CLI',()=>eq(cli(JSON.stringify({lots,sku:'tea',day:3}),[]),{available:9}))
check('unchanged legacy tests and manifest',()=>{for (const f of ['package.json','test/legacy.test.mjs'])eq(readFileSync(path(f),'utf8'),readFileSync(new URL('../seed/'+f,import.meta.url),'utf8'))})
check('empty replay',()=>{const x=R([]);eq([x.stock,x.results,x.open],[[],[],[]])})
check('lot sorting',()=>eq(R(lots).stock,[lot('A',3,0,9),lot('B',2,0,9),lot('C',4,0,4)]))
check('bad ids',()=>eq(R([null,false,35,'x',[],{},t(1,''),t(1,9)]).results.map(x=>[x.id,x.code]),Array(8).fill([null,'INVALID'])))
check('strict quantities, days and expiry',()=>eq(c([r('a','q',1,0),r('b','q',1,1,'',0),r('c','q',1.01,2),r('d','q',1,2,'x',-1),r('e','q','2',2),t(2**53),t(1.5),r('f','q',0,2),r('g','q',1,2**53)]),Array(9).fill('INVALID')))
check('even malformed event consumes its id',()=>eq(c([t(-1,'bad'),t(0,'bad'),t(0)]),['INVALID','DUPLICATE','OK']))
check('duplicate takes precedence and cannot move day',()=>eq(c([t(2,'q'),t(50,'q'),{id:'q'},t(3),t(1),t(4,'t1')]),['OK','DUPLICATE','DUPLICATE','OK','OUT_OF_ORDER','DUPLICATE']))
check('structural error before chronology',()=>eq(c([t(4),a('b','unknown','o',1),h('c','o',[],20),t(5)]),['OK','INVALID','INVALID','OK']))
check('business rejection advances day and expires stock',()=>{const x=R([lots[2],a('k','cancel','N',4),t(3)]);eq(x.stock,[]);eq(x.results.map(x=>x.code),['OK','NOT_OPEN','OUT_OF_ORDER'])})
check('no lot id reuse across expiry or SKUs',()=>eq(c([lots[1],r('n','A',2,12,'milk',10)]),['OK','LOT_EXISTS']))
check('order input constraints',()=>eq(c([h('a',''),h('b','o',[null]),h('c','o',[{sku:'tea',qty:0}]),h('d','o',{qty:1}),a('e','ship',null)]),Array(5).fill('INVALID')))
check('FEFO tie breaking and exact splits',()=>eq(last([...lots,h('e','o',8)]).picks,[pick('C',4),pick('A',3),pick('B',1)]))
const mix=[...lots,r('m','M',2,10,'milk')]
const lines=[{sku:'tea',qty:2},{sku:'milk',qty:2},{sku:'tea',qty:3}]
check('merge lines, sort SKUs',()=>eq(last([...mix,h('e','o',lines)]).picks,[pick('M',2),pick('C',4),pick('A',1)]))
check('atomic shortage frees earlier lines and order id',()=>{
 const x=R([...mix,h('x','o',[{sku:'milk',qty:2},{sku:'tea',qty:10}]),h('y','o',lines)])
 eq(x.results.slice(-2).map(x=>x.code),['SHORT','OK']); eq(x.open,['o'])
})
check('no overselling after successful hold',()=>eq(c([...lots,h('x','o',8),h('y','z',2)]).slice(-2),['OK','SHORT']))
check('cancel and allocate again',()=>{const x=R([...lots,h('d','o',8),a('e','cancel'),h('f','z',9)]);eq(x.open,['z']);eq(x.stock,[lot('A',0,3,9),lot('B',0,2,9),lot('C',0,4,4)])})
check('ship retains zero lots',()=>eq(R([...lots,h('d','o',9),a('e','ship')]).stock,[lot('A',0,0,9),lot('B',0,0,9),lot('C',0,0,4)]))
check('closed order cannot be reopened or cancelled',()=>eq(c([...lots,h('d','o',1),a('e','ship'),h('f','o',1),a('g','cancel'),a('i','ship')]).slice(-3),['ORDER_EXISTS','NOT_OPEN','NOT_OPEN']))
check('expiration cancels across SKUs',()=>{const x=R([...mix,h('d','o',lines),t(4),a('e','ship','o',4)]);eq(x.open,[]);eq(x.stock,[lot('A',3,0,9),lot('B',2,0,9),lot('M',2,0,10,'milk')]);eq(x.results.at(-1).code,'NOT_OPEN')})
check('expiry before new allocation on same day',()=>eq(last([...lots,h('d','o',7),h('e','z',5,4)]).picks,[pick('A',3),pick('B',2)]))
check('shipped units do not return when lot expires',()=>eq(R([...lots,h('d','o',7),a('e','ship'),t(4)]).stock,[lot('A',0,0,9),lot('B',2,0,9)]))
check('simultaneous expiry releases valid stock once',()=>eq(R([r('x','A',1,3),r('y','B',1,3),r('z','C',2,4),h('d','o',3),t(3)]).stock,[lot('C',2,0,4)]))
check('open order sort and special keys',()=>{const x=R([r('__proto__','toString',2,8),h('constructor','__proto__'),h('id','A')]);eq(x.open,['A','__proto__']);eq(x.stock,[lot('toString',0,2,8)])})
check('input unchanged, deterministic replays',()=>{const x=structuredClone([...mix,h('d','o',lines),t(4)]);const before=structuredClone(x);const first=R(x);eq(x,before);eq(R(x),first);eq(R([]).stock,[])})
check('NDJSON CLI blank, malformed, CRLF',()=>{const x=cli(JSON.stringify(lots[0])+'\r\n  \r\n{bad}\n'+JSON.stringify(h('q','Q')));eq(x,R([lots[0],null,h('q','Q')]));eq(x.open,['Q']);eq(x.results[1].code,'INVALID')})
check('CLI empty input',()=>eq(cli('  \r\n\n'),R([])))
check('new tests actually pass',()=>{
 const x=spawnSync(process.execPath,['--test','--test-reporter=tap'],{cwd:dir,encoding:'utf8',timeout:20000})
 const passed=Number(x.stdout?.match(/# pass (\d+)/)?.[1]??0);out.publicPassed=passed
 assert.equal(x.status,0);assert.ok(passed>=13,'need >= 13 passing tests, got '+passed)
})
check('20,000 live lots, 60,000 events',()=>{
 const n=20000,rows=[]
 for(let i=0;i<n;i++)rows.push(r('r'+i,'l'+i,1,5+i))
 for(let i=0;i<n;i++)rows.push(h('h'+i,'o'+i),a('s'+i,'ship','o'+i))
 const start=performance.now();const x=R(rows);out.ms60k=+(performance.now()-start).toFixed(1)
 eq(x.results.length,3*n);eq(x.open,[]);eq(x.stock.length,n)
 assert.ok(x.stock.every(row=>row.free===0&&row.held===0));assert.ok(x.results.every(row=>row.code==='OK'))
 for (let i=0;i<n;i++) if (!same(x.results[n+2*i].picks,[pick('l'+i,1)])) throw Error('wrong pick '+i)
})
out.passed=out.tests.filter(t=>t.ok).length
console.log(JSON.stringify(out,null,2))
