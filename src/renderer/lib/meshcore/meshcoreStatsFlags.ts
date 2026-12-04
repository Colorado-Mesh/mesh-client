/**
 * MeshCore repeater/room status `err_events` bits.
 *
 * Bits 0–2 are the shared dispatcher errors; v1.19 adds `ERR_EVENT_DIAG1` (1<<8) which the
 * server roles use for rejected peer text (invalid UTF-8 or control characters).
 * @see meshcore-dev/MeshCore src/Dispatcher.h ERR_EVENT_*
 */
export interface MeshcoreStatsErrorFlag {
  bit: number;
  /** i18n key for the human label. */
  key: string;
}

export const MESHCORE_STATS_ERROR_FLAGS: readonly MeshcoreStatsErrorFlag[] = [
  { bit: 1 << 0, key: 'nodeDetailModal.statsErrorFlags.full' },
  { bit: 1 << 1, key: 'nodeDetailModal.statsErrorFlags.cadTimeout' },
  { bit: 1 << 2, key: 'nodeDetailModal.statsErrorFlags.startRxTimeout' },
  { bit: 1 << 8, key: 'nodeDetailModal.statsErrorFlags.invalidText' },
];

/** Labels for the bits set in a stats `err_events` value, in firmware bit order. */
export function meshcoreStatsErrorFlagKeys(flags: number): string[] {
  if (!Number.isFinite(flags) || flags <= 0) return [];
  return MESHCORE_STATS_ERROR_FLAGS.filter(({ bit }) => (flags & bit) !== 0).map((f) => f.key);
}
