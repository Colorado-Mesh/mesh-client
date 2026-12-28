const activeProfileScans = new Map<string, AbortController>();
const exclusiveRadioWrites = new Map<string, number>();
let ownershipVersion = 0;
const listeners = new Set<() => void>();

function notify(): void {
  ownershipVersion += 1;
  for (const listener of listeners) listener();
}

function ownerProtocolPrefix(ownerKey: string): string {
  const index = ownerKey.indexOf(':');
  return index >= 0 ? ownerKey.slice(0, index + 1) : ownerKey;
}

export function isProfileScanOwned(ownerKey: string): boolean {
  return activeProfileScans.has(ownerKey);
}

export function hasActiveProfileScan(prefix: string): boolean {
  for (const key of activeProfileScans.keys()) {
    if (key.startsWith(prefix)) return true;
  }
  return false;
}

export function isRadioWriteExclusive(prefix: string): boolean {
  return (exclusiveRadioWrites.get(prefix) ?? 0) > 0;
}

export function getProfileScanOwnershipVersion(): number {
  return ownershipVersion;
}

export function subscribeProfileScanOwnership(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function tryAcquireProfileScan(ownerKey: string, abort: AbortController): boolean {
  if (activeProfileScans.has(ownerKey)) return false;
  if (isRadioWriteExclusive(ownerProtocolPrefix(ownerKey))) return false;
  activeProfileScans.set(ownerKey, abort);
  notify();
  return true;
}

export function releaseProfileScan(ownerKey: string, abort: AbortController): void {
  if (activeProfileScans.get(ownerKey) !== abort) return;
  activeProfileScans.delete(ownerKey);
  notify();
}

function cancelProfileScansWithPrefix(prefix: string): void {
  for (const [key, abort] of activeProfileScans) {
    if (key.startsWith(prefix)) abort.abort();
  }
}

function waitForProfileScansReleased(prefix: string): Promise<void> {
  const hasActive = (): boolean => {
    for (const key of activeProfileScans.keys()) {
      if (key.startsWith(prefix)) return true;
    }
    return false;
  };
  if (!hasActive()) return Promise.resolve();
  return new Promise((resolve) => {
    const listener = (): void => {
      if (!hasActive()) {
        listeners.delete(listener);
        resolve();
      }
    };
    listeners.add(listener);
  });
}

/**
 * Cancel active scans for a protocol and wait for their restore/release before an
 * operator write proceeds. Scans started while the write is active are refused.
 */
export async function runExclusiveRadioWrite<T>(prefix: string, fn: () => Promise<T>): Promise<T> {
  exclusiveRadioWrites.set(prefix, (exclusiveRadioWrites.get(prefix) ?? 0) + 1);
  notify();
  try {
    cancelProfileScansWithPrefix(prefix);
    await waitForProfileScansReleased(prefix);
    return await fn();
  } finally {
    const next = (exclusiveRadioWrites.get(prefix) ?? 1) - 1;
    if (next <= 0) exclusiveRadioWrites.delete(prefix);
    else exclusiveRadioWrites.set(prefix, next);
    notify();
  }
}
