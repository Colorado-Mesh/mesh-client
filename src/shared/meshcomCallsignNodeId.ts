/**
 * Stable uint32 hash of a MeshCom callsign (store key; callsign remains source of truth).
 * Matches renderer `callsignToNodeId` after normalize (uppercase, SSID zero-strip).
 * Avoids 0 (often used as unset / broadcast sentinel).
 */
export function meshcomCallsignToNodeId(callsign: string): number {
  const key = callsign.trim().toUpperCase();
  if (!key) return 0;
  let hash = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash === 0 ? 1 : hash;
}
