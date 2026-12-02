/** Persisted protocol filter shared by the scheduled-broadcast and jump-to-room pickers. */

export type ProtocolFilterProtocol = 'meshtastic' | 'meshcore' | 'reticulum' | 'meshcom';

export type ProtocolFilterValue = 'all' | ProtocolFilterProtocol;

const VALID: ReadonlySet<string> = new Set([
  'all',
  'meshtastic',
  'meshcore',
  'reticulum',
  'meshcom',
]);

function isProtocolFilterValue(value: unknown): value is ProtocolFilterValue {
  return typeof value === 'string' && VALID.has(value);
}

/** Persisted picker filter; unknown/missing values fall back to `all`. */
export function readStoredProtocolFilter(storageKey: string): ProtocolFilterValue {
  try {
    const raw = localStorage.getItem(storageKey);
    return isProtocolFilterValue(raw) ? raw : 'all';
  } catch (e: unknown) {
    console.debug('[protocolFilterStorage] read failed:', e);
    return 'all';
  }
}

export function writeStoredProtocolFilter(storageKey: string, value: ProtocolFilterValue): void {
  try {
    localStorage.setItem(storageKey, value);
  } catch (e: unknown) {
    console.warn('mcL1560 [protocolFilterStorage] persist failed', e);
  }
}
