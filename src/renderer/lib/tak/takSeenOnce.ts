function pruneExpiredSeen(seen: Map<string, number>, nowMs: number, ttlMs: number): void {
  for (const [k, at] of seen) {
    if (nowMs - at < ttlMs) break;
    seen.delete(k);
  }
}

/**
 * True when `key` was already seen within `ttlMs`, without recording it. `seen` keeps insertion
 * order, so its oldest entry comes first: expired entries go before the lookup.
 */
export function hasSeen(
  seen: Map<string, number>,
  key: string,
  nowMs: number,
  ttlMs: number,
): boolean {
  pruneExpiredSeen(seen, nowMs, ttlMs);
  return seen.has(key);
}

/** Record `key` at `nowMs` within `ttlMs`, evicting expired and oldest entries as needed. */
export function rememberSeen(
  seen: Map<string, number>,
  key: string,
  nowMs: number,
  ttlMs: number,
  max: number,
): void {
  pruneExpiredSeen(seen, nowMs, ttlMs);
  if (seen.has(key)) return;
  while (seen.size >= max) {
    const oldest = seen.keys().next().value;
    if (oldest === undefined) break;
    seen.delete(oldest);
  }
  seen.set(key, nowMs);
}

/**
 * True the first time `key` is seen within `ttlMs`, and records it. `seen` keeps insertion
 * order, so its oldest entry comes first: expired entries go before the lookup, and the oldest
 * goes only to make room for a new key, never before a repeat is checked.
 */
export function isFirstSeen(
  seen: Map<string, number>,
  key: string,
  nowMs: number,
  ttlMs: number,
  max: number,
): boolean {
  if (hasSeen(seen, key, nowMs, ttlMs)) return false;
  rememberSeen(seen, key, nowMs, ttlMs, max);
  return true;
}
