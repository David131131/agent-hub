import { readFileSync } from 'node:fs'
import { available } from './stock.mjs'
const { lots, sku, day } = JSON.parse(readFileSync(0, 'utf8'))
console.log(JSON.stringify({ available: available(lots, sku, day) }))
