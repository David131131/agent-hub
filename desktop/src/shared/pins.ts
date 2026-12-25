// Pinned rows keep their explicit order even when the underlying recency changes.
export function pinnedFirst<T>(rows: T[], pins: readonly string[], key: (row: T) => string): T[] {
  if (!pins.length) return rows;
  const rank = new Map(pins.map((id, i) => [id, i]));
  return [...rows].sort((a, b) => (rank.get(key(a)) ?? pins.length) - (rank.get(key(b)) ?? pins.length));
}

export function togglePin(pins: string[], key: string) {
  return pins.includes(key) ? pins.filter(id => id !== key) : [key, ...pins];
}
