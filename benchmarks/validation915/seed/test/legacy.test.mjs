import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createBridge } from '../src/bridge.ts'
import { handle } from '../src/main.ts'

const records = [
  { id:'T2', title:'展品盘点', zone:'east', open:true, priority:1 },
  { id:'T1', title:'闭馆复核', zone:'west', open:false, priority:2 },
]

test('旧接口不传条件，保持原序且不共享原对象', async()=>{
  const api = createBridge(async(channel,payload)=>{
    assert.equal(channel,'desk:list')
    assert.equal(payload,undefined)
    return handle(channel,payload,records)
  })
  const result = await api.list()
  assert.deepEqual(result,records)
  assert.notStrictEqual(result[0],records[0])
})

test('主进程拒绝其他通道',()=>{
  assert.throws(()=>handle('desk:delete',undefined,records),/BAD_CHANNEL/)
})
