import { errLikeToLogString } from './errLikeToLogString';

/**
 * Cheap, count-only gauges for retained renderer collections. Each provider returns a flat
 * `name → count` record; the memory sampler snapshots them beside JS heap / DOM counts so a
 * growing heap can be attributed to a specific store without a heap snapshot.
 *
 * Providers must be O(collection) at worst, allocation-light, and must never return content
 * (counts only — samples are persisted and exported).
 */
export type MemoryGaugeProvider = () => Record<string, number>;

/** Hard ceiling so a buggy provider cannot bloat persisted samples. */
export const MAX_MEMORY_GAUGES = 64;
const MAX_GAUGE_KEY_LENGTH = 64;

const providers = new Map<string, MemoryGaugeProvider>();

/** Register (or replace) a provider under a stable id. Returns an unregister function. */
export function registerMemoryGaugeProvider(id: string, provider: MemoryGaugeProvider): () => void {
  providers.set(id, provider);
  return () => {
    if (providers.get(id) === provider) providers.delete(id);
  };
}

/** Snapshot every provider; failing providers are skipped (logged at debug). */
export function collectMemoryGauges(): Record<string, number> {
  const out: Record<string, number> = {};
  let count = 0;
  for (const [id, provider] of providers) {
    let values: Record<string, number>;
    try {
      values = provider();
    } catch (err) {
      console.debug(`[memoryGaugeRegistry] provider ${id} failed ${errLikeToLogString(err)}`);
      continue;
    }
    for (const [key, value] of Object.entries(values)) {
      if (count >= MAX_MEMORY_GAUGES) return out;
      if (!Number.isFinite(value) || value < 0) continue;
      out[key.slice(0, MAX_GAUGE_KEY_LENGTH)] = Math.trunc(value);
      count += 1;
    }
  }
  return out;
}

/** Sum of `.size` / `.length` across iterable collections — shared by gauge providers. */
export function sumLengths(collections: Iterable<{ length: number }>): number {
  let total = 0;
  for (const c of collections) total += c.length;
  return total;
}

/** Test helper. */
export function resetMemoryGaugeProvidersForTests(): void {
  providers.clear();
}
