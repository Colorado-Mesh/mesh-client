// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

import type { ForeignLoraDetection } from '../../stores/diagnosticsStore';
import { FOREIGN_LORA_WINDOW_MS } from '../../stores/diagnosticsStore';
import {
  capForeignLoraDiagnosticsDisplayList,
  FOREIGN_LORA_DIAGNOSTICS_DISPLAY_ROW_CAP,
  foreignLoraDiagnosticsListFromBySender,
} from './foreignLoraDiagnosticsList';

function detection(overrides: Partial<ForeignLoraDetection> = {}): ForeignLoraDetection {
  return {
    packetClass: 'meshcore',
    proximity: 'nearby',
    detectedAt: Date.now(),
    count: 1,
    source: 'meshtastic-rf',
    ...overrides,
  };
}

describe('foreignLoraDiagnosticsListFromBySender', () => {
  it('keeps only RF rows inside the hot-recent window, newest first', () => {
    const now = 1_700_000_000_000;
    const bySender = new Map<string, ForeignLoraDetection>([
      ['a', detection({ detectedAt: now - 1_000, lastSenderId: 1 })],
      ['b', detection({ detectedAt: now - FOREIGN_LORA_WINDOW_MS - 1 })],
      ['c', detection({ detectedAt: now - 2_000, lastSenderId: 2 })],
    ]);
    const list = foreignLoraDiagnosticsListFromBySender(bySender, () => true, now);
    expect(list.map((d) => d.lastSenderId)).toEqual([1, 2]);
  });
});

describe('capForeignLoraDiagnosticsDisplayList', () => {
  it('caps DOM rows without changing order', () => {
    const list = Array.from({ length: FOREIGN_LORA_DIAGNOSTICS_DISPLAY_ROW_CAP + 10 }, (_, i) =>
      detection({ detectedAt: 1_000_000 + i, lastSenderId: i + 1 }),
    );
    const capped = capForeignLoraDiagnosticsDisplayList(list);
    expect(capped).toHaveLength(FOREIGN_LORA_DIAGNOSTICS_DISPLAY_ROW_CAP);
    expect(capped).toEqual(list.slice(0, FOREIGN_LORA_DIAGNOSTICS_DISPLAY_ROW_CAP));
  });
});
