// Store just edited settings. A visual save must not copy private global commands
// into a repository or erase restricted fields hidden from the active configuration.
type Obj = Record<string, unknown>;
const record = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
export function projectOverrides(raw: Obj | null, baseline: object, draft: object): Obj {
  const output = { ...raw };
  for (const [key, value] of Object.entries(draft)) {
    const before = (baseline as Obj)[key];
    if (JSON.stringify(before) === JSON.stringify(value)) continue;
    const old = output[key];
    output[key] = record(before) && record(value) ? projectOverrides(record(old) ? old : null, before, value) : value;
  }
  return output;
}
