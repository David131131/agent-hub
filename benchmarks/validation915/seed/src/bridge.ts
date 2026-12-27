import type { Bridge, Invoke } from './contract.ts'

export function createBridge(invoke: Invoke): Bridge {
  return { list: () => invoke('desk:list', undefined) }
}
