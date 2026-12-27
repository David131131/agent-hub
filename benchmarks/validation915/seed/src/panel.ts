import type { Bridge, Filter, View } from './contract.ts'

export function createPanel(api: Bridge, paint: (view: View) => void) {
  return {
    async refresh(zone: Filter['zone'], openOnly: boolean): Promise<void> {
      const rows = await api.list()
      paint({kind: 'ready', rows, message: ''})
    }
  }
}
