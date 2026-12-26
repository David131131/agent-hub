import test from 'node:test'
import assert from 'node:assert/strict'
import { available } from '../stock.mjs'
const lots = Object.freeze([
  {sku:'coffee', expires:4, qty:12},
  {sku:'milk', expires:7, qty:2},
  {sku:'milk', expires:8, qty:4},
])
test('legacy availability counts only one sku', () => assert.equal(available(lots,'milk',0),6))
test('expired at start of day', () => assert.equal(available(lots,'milk',7),4))
test('unknown product', () => assert.equal(available(lots,'flour',5),0))
