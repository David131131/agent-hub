import { createHash } from 'node:crypto'
import { lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const here = fileURLToPath(new URL('.', import.meta.url))
export const task = 'gallery-desk-v1'
export const files = [
  '.gitignore','README.md','package.json','preview.mjs',
  'src/bridge.ts','src/contract.ts','src/main.ts','src/panel.ts','test/legacy.test.mjs'
]
export const sha = data => createHash('sha256').update(data).digest('hex')
export function seedFile(name) {
  if (!files.includes(name)) throw Error('Unknown fixture file')
  const path = join(here,'seed',name.endsWith('.test.mjs')?name+'.source':name)
  if (!lstatSync(path).isFile()) throw Error('Unexpected fixture file type')
  return readFileSync(path)
}
export const promptHash = sha(readFileSync(join(here,'prompt.txt'),'utf8').trim())
export const seedHash = sha(JSON.stringify(files.map(name => [name,sha(seedFile(name))])))
export const base = 'bb06abcc5b31ad3309b4094284499b9c81087fef'
if (seedHash!=='bb167678be62dfe2078f5dfb423b236dcb952b4ca3150b12954e362b257e1c29' ||
    promptHash!=='79781a75134b8eecf59fc13a9ced61e14d1c244cf60307b2903ec75ede5c74e1')
  throw Error('题面或合成基线已改变，请重新定版后开展实验。')
export const metadata = {task, base, promptHash, seedHash}
