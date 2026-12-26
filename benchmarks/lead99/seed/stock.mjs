// Original warehouse API. Existing integrations depend on this synchronous call.
export function available(lots, sku, day) {
  return lots.filter(row => row.sku === sku && row.expires > day)
             .reduce((total, row) => total + row.qty, 0)
}
