/** Count-only renderer collection gauges persisted beside memory samples. */
export type MemoryGauges = Record<string, number>;

export const MAX_MEMORY_GAUGE_ENTRIES = 160;
export const MAX_MEMORY_GAUGE_KEY_LENGTH = 64;

/**
 * Validate untrusted gauges (IPC input or persisted JSON): plain object, bounded entry count and
 * key length, finite non-negative numbers truncated to integers. Returns null when nothing valid.
 */
export function sanitizeMemoryGauges(value: unknown): MemoryGauges | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const out: MemoryGauges = {};
  let count = 0;
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (count >= MAX_MEMORY_GAUGE_ENTRIES) break;
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) continue;
    if (key.length === 0 || key.length > MAX_MEMORY_GAUGE_KEY_LENGTH) continue;
    out[key] = Math.trunc(raw);
    count += 1;
  }
  return count > 0 ? out : null;
}

/** Parse a persisted `gauges_json` column; malformed JSON yields null. */
export function parseMemoryGaugesJson(json: string | null | undefined): MemoryGauges | null {
  if (!json) return null;
  try {
    return sanitizeMemoryGauges(JSON.parse(json));
  } catch {
    // catch-no-log-ok persisted diagnostics column; corrupt JSON just means "no gauges"
    return null;
  }
}
