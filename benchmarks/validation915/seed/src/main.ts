import type { Ticket } from './contract.ts'

export function handle(channel: string, payload: unknown, rows: readonly Ticket[]): Ticket[] {
  if (channel !== 'desk:list') throw new Error('BAD_CHANNEL')
  if (payload !== undefined) throw new Error('BAD_FILTER')
  return rows.map(row => ({ ...row }))
}
