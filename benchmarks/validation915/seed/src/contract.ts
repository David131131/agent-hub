export type Zone = 'east' | 'west'
export type Ticket = { id: string; zone: Zone; title: string; open: boolean; priority: number }
export type Filter = { zone: Zone | 'all'; openOnly: boolean }
export type View = { kind: 'ready' | 'loading' | 'empty' | 'error'; rows: Ticket[]; message: string }
export type Invoke = (channel: 'desk:list', payload?: unknown) => Promise<Ticket[]>
export type Bridge = { list(): Promise<Ticket[]> }
