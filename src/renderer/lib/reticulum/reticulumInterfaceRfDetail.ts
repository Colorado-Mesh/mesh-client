import { isReticulumLocalSerialInterface } from './reticulumLocalInterfaceHealth';

/** Host TX queue fill at or above this ratio is flagged as nearly full on the interface row. */
const RETICULUM_TX_QUEUE_NEAR_FULL_RATIO = 0.75;

export interface ReticulumInterfaceRfDetailInput {
  type: string;
  enabled: boolean;
  bandwidth?: number | null;
  spreading_factor?: number | null;
  coding_rate?: number | null;
  tx_queue_used?: number | null;
  tx_queue_max?: number | null;
}

export interface ReticulumInterfaceRfDetail {
  /** Nominal LoRa PHY bitrate in bits per second, from SF / bandwidth / coding rate. */
  bitrateBps: number | null;
  txQueue: { used: number; max: number; nearlyFull: boolean } | null;
}

function finitePositive(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

/**
 * Nominal LoRa bitrate, same formula RNS uses for RNode interfaces:
 * `SF * (4 / CR) / (2^SF / BW)` with CR as the 5..8 denominator (4/5 .. 4/8) and BW in Hz.
 * Null when any input is missing or out of the LoRa range.
 */
export function loraBitrateBps(
  spreadingFactor: number | null | undefined,
  bandwidthHz: number | null | undefined,
  codingRate: number | null | undefined,
): number | null {
  if (
    !finitePositive(spreadingFactor) ||
    !finitePositive(bandwidthHz) ||
    !finitePositive(codingRate)
  ) {
    return null;
  }
  if (spreadingFactor < 5 || spreadingFactor > 12) return null;
  if (codingRate < 5 || codingRate > 8) return null;
  return spreadingFactor * (4 / codingRate) * (bandwidthHz / 2 ** spreadingFactor);
}

/** Compact bitrate label such as `980 bps` or `1.2 kbps` (units are not localized). */
export function formatBitrate(bps: number): string {
  if (bps < 1000) return `${Math.round(bps)} bps`;
  return `${(bps / 1000).toFixed(1)} kbps`;
}

/**
 * RF details for a Reticulum local-RF interface row (RNode / RNode multi / KISS). Returns null for
 * other interface types and disabled rows so the row stays compact.
 */
export function reticulumInterfaceRfDetail(
  iface: ReticulumInterfaceRfDetailInput,
): ReticulumInterfaceRfDetail | null {
  if (!iface.enabled || !isReticulumLocalSerialInterface(iface.type)) return null;
  const bitrateBps = loraBitrateBps(iface.spreading_factor, iface.bandwidth, iface.coding_rate);
  const max = iface.tx_queue_max;
  const usedRaw = iface.tx_queue_used;
  const txQueue =
    finitePositive(max) && typeof usedRaw === 'number' && Number.isFinite(usedRaw) && usedRaw >= 0
      ? {
          used: Math.min(usedRaw, max),
          max,
          nearlyFull: Math.min(usedRaw, max) / max >= RETICULUM_TX_QUEUE_NEAR_FULL_RATIO,
        }
      : null;
  if (bitrateBps == null && txQueue == null) return null;
  return { bitrateBps, txQueue };
}
