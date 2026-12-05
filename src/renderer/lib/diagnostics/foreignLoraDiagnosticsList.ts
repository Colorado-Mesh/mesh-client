import {
  FOREIGN_LORA_WINDOW_MS,
  type ForeignLoraDetection,
  isRfForeignLoraHeard,
} from '../../stores/diagnosticsStore';

/** Foreign LoRa tables are hot-recent only (see FOREIGN_LORA_WINDOW_MS); cap DOM rows for pathological RF noise. */
export const FOREIGN_LORA_DIAGNOSTICS_DISPLAY_ROW_CAP = 250;

export function foreignLoraDiagnosticsListFromBySender(
  bySender: Map<string, ForeignLoraDetection> | undefined,
  match: (d: ForeignLoraDetection) => boolean,
  nowMs: number = Date.now(),
): ForeignLoraDetection[] {
  if (!bySender) return [];
  const cutoff = nowMs - FOREIGN_LORA_WINDOW_MS;
  const list = [...bySender.values()].filter(
    (d) => d.detectedAt >= cutoff && isRfForeignLoraHeard(d) && match(d),
  );
  list.sort((a, b) => b.detectedAt - a.detectedAt);
  return list;
}

export function capForeignLoraDiagnosticsDisplayList(
  list: ForeignLoraDetection[],
  cap: number = FOREIGN_LORA_DIAGNOSTICS_DISPLAY_ROW_CAP,
): ForeignLoraDetection[] {
  if (list.length <= cap) return list;
  return list.slice(0, cap);
}
