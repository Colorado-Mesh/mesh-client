import { MS_PER_HOUR, MS_PER_MINUTE, MS_PER_SECOND } from '@/shared/timeConstants';

import { LAST_HEARD_MAX_FUTURE_SKEW_SEC, normalizeLastHeardMs } from '../nodeStatus';
import type { ProtocolCapabilities } from '../radio/BaseRadioProvider';
import { isPlausibleNoiseFloorDbm } from '../rfNoiseFloor';
import { MAX_MESH_ENTITY_CAP, setWithMaxSize } from '../sessionMemoryCaps';
import type { DiagnosticTextI18n, MeshNode, MeshProtocol } from '../types';
import { snrMeaningfulForNodeDiagnostics } from './snrMeaningfulForNodeDiagnostics';

export interface RFDiagnosis {
  condition: string;
  cause: string;
  severity: 'error' | 'warning' | 'info';
  /** When true, SNR-based interpretation is last-hop only (remote nodes). */
  isLastHop?: boolean;
  /** Extra lines under cause (template-only; render muted in UI). */
  hints?: string[];
  /** Preferred UI string for `cause` when present. */
  causeI18n?: DiagnosticTextI18n;
}

/** 24h CU history stats from diagnosticsStore.getCuStats24h */
export interface CuStats24h {
  average: number;
  sampleCount: number;
  spanMs: number;
}

export interface ConnectedNodeDiagnosticContext {
  cuStats24h?: CuStats24h | null;
  capabilities?: ProtocolCapabilities;
}

/** Same CU spike context for any node_id with cuHistory */
export interface OtherNodeDiagnosticContext {
  cuStats24h?: CuStats24h | null;
  capabilities?: ProtocolCapabilities;
}

// Thresholds
const HIGH_CU = 25; // channel_utilization > 25%
const LOW_TX = 5; // air_util_tx < 5%
const LOW_SNR = 0; // snr < 0 dB (only used when snrMeaningfulForNodeDiagnostics)
const HIGH_BAD_RATE = 0.1; // > 10% of rx packets are bad
const SPIKE_BAD_RATE = 0.2; // > 20% — "spiking"
const HIGH_DUPE_RATE = 0.15; // > 15% of rx packets are dupes
const MIN_SAMPLE = 5; // minimum packet count for ratio checks
const HIDDEN_TERMINAL_CU = 40;
// Hidden Terminal: moderate bad band only — skip if industrial present; ≤ HIGH_BAD_RATE avoids duplicating collision catch-all (Risk 2)
const HIDDEN_TERMINAL_BAD_MIN = 0.05;

// CU spike gates (Risk 1)
const MIN_CU_SAMPLES = 12;
const MIN_CU_SPAN_MS = 30 * MS_PER_MINUTE;
const MIN_CU_AVERAGE = 1; // percent — below this baseline is too noisy for 2× rule
const CU_SPIKE_COOLDOWN_MS = 15 * MS_PER_MINUTE; // Risk 1-D: suppress repeat spike for same node

const cuSpikeLastFired = new Map<number, number>();

/** Call when diagnostics are cleared so spike can fire again after reconnect */
export function resetCuSpikeCooldown(): void {
  cuSpikeLastFired.clear();
}

/** Drop one node's spike cooldown (contact delete) without touching other nodes. */
export function forgetCuSpikeCooldown(nodeId: number): void {
  cuSpikeLastFired.delete(nodeId);
}

export function cuSpikeCooldownSize(): number {
  return cuSpikeLastFired.size;
}

/**
 * If current CU is more than double the 24h average, return a finding.
 * Returns null when gates fail (insufficient history).
 * Cooldown: after firing for nodeId, suppress re-fire until cooldown elapses.
 */
export function detectCuSpike(
  currentCu: number,
  stats: CuStats24h | null | undefined,
  nodeId?: number,
): RFDiagnosis | null {
  if (
    !Number.isFinite(currentCu) ||
    !stats ||
    !Number.isFinite(stats.sampleCount) ||
    !Number.isFinite(stats.spanMs) ||
    !Number.isFinite(stats.average)
  ) {
    return null;
  }
  if (stats.sampleCount < MIN_CU_SAMPLES) return null;
  if (stats.spanMs < MIN_CU_SPAN_MS) return null;
  if (stats.average < MIN_CU_AVERAGE) return null;
  if (currentCu <= 2 * stats.average) return null;
  if (nodeId != null) {
    const last = cuSpikeLastFired.get(nodeId);
    if (last != null && Date.now() - last < CU_SPIKE_COOLDOWN_MS) {
      return null;
    }
    setWithMaxSize(cuSpikeLastFired, nodeId, Date.now(), MAX_MESH_ENTITY_CAP);
  }
  return {
    condition: 'Channel Utilization Spike',
    cause: `Current ${currentCu.toFixed(0)}% is over 2× the recent average (${stats.average.toFixed(1)}%) — possible congestion or interference surge.`,
    severity: 'warning',
    causeI18n: {
      key: 'diagnosticsPanel.rfCause.channelUtilizationSpike',
      params: { current: currentCu.toFixed(0), average: stats.average.toFixed(1) },
    },
  };
}

/**
 * Diagnose the connected node using LocalStats telemetry fields.
 * Optional context: CU spike (needs 24h history), Mesh Congestion hints from path mix.
 * Returns [] immediately when the protocol does not provide RF stats (e.g. MeshCore).
 */
export function diagnoseConnectedNode(
  node: MeshNode,
  context?: ConnectedNodeDiagnosticContext,
): RFDiagnosis[] {
  if (context?.capabilities?.hasRfStats === false) return [];
  const findings: RFDiagnosis[] = [];

  const finiteOrZero = (v: number | undefined): number =>
    typeof v === 'number' && Number.isFinite(v) ? v : 0;

  const cu = finiteOrZero(node.channel_utilization);
  const tx = finiteOrZero(node.air_util_tx);
  const rxBad = finiteOrZero(node.num_packets_rx_bad);
  const rxDupe = finiteOrZero(node.num_rx_dupe);
  const rxTotal = finiteOrZero(node.num_packets_rx);

  const badRate = rxTotal > MIN_SAMPLE ? rxBad / rxTotal : 0;
  const dupeRate = rxTotal > MIN_SAMPLE ? rxDupe / rxTotal : 0;

  // 1. High CU + Low TX → noise floor / nearby busy node
  if (cu > HIGH_CU && tx < LOW_TX) {
    findings.push({
      condition: 'Utilization vs. TX',
      cause: 'High noise floor or nearby busy node; your node stays quiet to avoid collisions.',
      severity: 'warning',
      causeI18n: { key: 'diagnosticsPanel.rfCause.utilizationVsTx' },
    });
  }

  // 2. High CU + rx_bad = 0 → non-LoRa interference (field must be present — undefined is not zero)
  if (cu > HIGH_CU && rxTotal > MIN_SAMPLE && node.num_packets_rx_bad === 0) {
    findings.push({
      condition: 'Non-LoRa Noise / RFI',
      cause: 'Interference from motors, baby monitors, leaky power lines, etc.',
      severity: 'warning',
      causeI18n: { key: 'diagnosticsPanel.rfCause.nonLoraNoiseRfi' },
    });
  }

  // 3. rx_bad spiking + channel_util spiking → bursty industrial interference
  if (badRate > SPIKE_BAD_RATE && cu > HIGH_CU) {
    findings.push({
      condition: '900MHz Industrial Interference',
      cause: 'Bursty high-power sources (Smart Meters, industrial telemetry, etc.).',
      severity: 'warning',
      causeI18n: { key: 'diagnosticsPanel.rfCause.industrial900mhz' },
    });
  }

  // CU spike vs 24h average (after baseline checks; uses same cu)
  const cuSpike = detectCuSpike(cu, context?.cuStats24h ?? null, node.node_id);
  if (cuSpike) findings.push(cuSpike);

  // 6. High rx_duplicate → mesh congestion (detail shown once in node detail UI, not duplicated as hints here)
  if (dupeRate > HIGH_DUPE_RATE) {
    findings.push({
      condition: 'Mesh Congestion',
      cause: 'Excessive redundant repeating of the same packets.',
      severity: 'warning',
      causeI18n: { key: 'diagnosticsPanel.rfCause.meshCongestion' },
    });
  }

  // Hidden Terminal: CU > 40% + moderate bad rate only; skip if industrial present; stay ≤10% so collision block remains catch-all above that
  const industrialPresent = findings.some((f) => f.condition === '900MHz Industrial Interference');
  if (
    cu > HIDDEN_TERMINAL_CU &&
    rxTotal > MIN_SAMPLE &&
    badRate > HIDDEN_TERMINAL_BAD_MIN &&
    badRate <= HIGH_BAD_RATE &&
    !industrialPresent
  ) {
    findings.push({
      condition: 'Hidden Terminal Risk',
      cause:
        'High channel load with elevated decode failures — concurrent transmitters may not hear each other, increasing collisions at your node.',
      severity: 'warning',
      causeI18n: { key: 'diagnosticsPanel.rfCause.hiddenTerminalRisk' },
    });
  }

  // 7. rx_bad general high count (catch-all)
  const badRateCovered = findings.some((f) => f.condition === '900MHz Industrial Interference');
  if (badRate > HIGH_BAD_RATE && !badRateCovered) {
    findings.push({
      condition: 'LoRa Collision or Corruption',
      cause: 'Preamble detected but CRC/decode failed (most often non-Meshtastic LoRa traffic).',
      severity: 'warning',
      causeI18n: { key: 'diagnosticsPanel.rfCause.loraCollisionCorruption' },
    });
  }

  // MeshCore-only: Elevated Noise Floor and High Companion TX Queue (from packet stats RPC)
  const meshcoreStats = node.meshcore_local_stats;
  if (meshcoreStats) {
    if (isPlausibleNoiseFloorDbm(meshcoreStats.noiseFloor) && meshcoreStats.noiseFloor > -95) {
      findings.push({
        condition: 'Elevated Noise Floor',
        cause: `Radio noise floor is ${meshcoreStats.noiseFloor} dBm — elevated interference reducing effective range.`,
        severity: 'warning',
        causeI18n: {
          key: 'diagnosticsPanel.rfCause.elevatedNoiseFloor',
          params: { noiseFloor: meshcoreStats.noiseFloor },
        },
      });
    }

    const queueLen = meshcoreStats.queueLen;
    if (typeof queueLen === 'number' && Number.isFinite(queueLen) && queueLen > 200) {
      findings.push({
        condition: 'High Companion TX Queue',
        cause: `Companion outbound queue depth is ${queueLen}/256 — traffic may be delayed or dropped.`,
        severity: queueLen > 250 ? 'error' : 'warning',
        causeI18n: {
          key: 'diagnosticsPanel.rfCause.highCompanionTxQueue',
          params: { queueLen },
        },
      });
    }
  }

  return findings;
}

/** True if the connected node has enough LocalStats data to run full RF diagnostics. */
export function hasLocalStatsData(node: MeshNode): boolean {
  return node.num_packets_rx !== undefined || node.num_packets_rx_bad !== undefined;
}

/**
 * Whether Node detail / connected-node RF finding engines should run for this protocol + node.
 * MeshCom enables the RF histograms tab (SNR/RSSI) but lacks Meshtastic LocalStats / MeshCore RPC
 * noise-floor telemetry — avoid empty "all OK" rows when only overheard SNR/RSSI is present.
 */
export function supportsNodeRfDiagnosticFindings(
  protocol: MeshProtocol,
  node: MeshNode,
  isOurNode: boolean,
): boolean {
  if (protocol === 'meshtastic' || protocol === 'meshcore') return true;
  if (protocol === 'meshcom') {
    if (isOurNode) return hasLocalStatsData(node);
    return node.channel_utilization != null || node.air_util_tx != null;
  }
  return false;
}

export const DEFAULT_RF_DIAGNOSTIC_MAX_AGE_MS = MS_PER_HOUR;

export interface RemoteRfSnapshot {
  detectedAt: number;
  findings: RFDiagnosis[] | null;
}

/** Last contact bounds the age of cached metrics, which have no separate sample time. */
export function diagnoseRemoteRfSnapshot(
  node: MeshNode,
  context?: OtherNodeDiagnosticContext,
): RemoteRfSnapshot | null {
  const now = Date.now();
  const lastHeard = normalizeLastHeardMs(node.last_heard);
  if (lastHeard > now + LAST_HEARD_MAX_FUTURE_SKEW_SEC * MS_PER_SECOND) return null;
  const detectedAt = Math.min(lastHeard, now);
  if (detectedAt <= 0 || now - detectedAt >= DEFAULT_RF_DIAGNOSTIC_MAX_AGE_MS) return null;
  return { detectedAt, findings: diagnoseOtherNode(node, context) };
}

/**
 * Diagnose another node using observed telemetry (channel_utilization, air_util_tx, snr).
 * Returns null if no telemetry is available for the node.
 * SNR-based findings set isLastHop when interpretation is last-hop only.
 * Optional context: CU spike when cuHistory exists for this node_id.
 * Returns null immediately when the protocol does not provide RF stats (e.g. MeshCore).
 */
export function diagnoseOtherNode(
  node: MeshNode,
  context?: OtherNodeDiagnosticContext,
): RFDiagnosis[] | null {
  if (context?.capabilities?.hasRfStats === false) return null;

  const findings: RFDiagnosis[] = [];
  const cuValue =
    typeof node.channel_utilization === 'number' && Number.isFinite(node.channel_utilization)
      ? node.channel_utilization
      : null;
  const txValue =
    typeof node.air_util_tx === 'number' && Number.isFinite(node.air_util_tx)
      ? node.air_util_tx
      : null;
  const hasCuData = cuValue !== null || txValue !== null;

  if (hasCuData) {
    const cu = cuValue ?? 0;
    const snrMeaningful = snrMeaningfulForNodeDiagnostics(node, context?.capabilities);
    const snr = node.snr;
    const snrFinite = typeof snr === 'number' && Number.isFinite(snr);

    if (cu > HIGH_CU && txValue !== null && txValue < LOW_TX) {
      findings.push({
        condition: 'External Interference',
        cause: 'The remote node reports a busy channel and little airtime of its own.',
        severity: 'warning',
        causeI18n: { key: 'diagnosticsPanel.rfCause.externalInterference' },
      });
    }

    const cuSpike = detectCuSpike(cu, context?.cuStats24h ?? null, node.node_id);
    if (cuSpike) findings.push(cuSpike);

    // SNR only when meaningful (0-hop RF) — still last-hop into client; label for clarity
    if (snrMeaningful && snrFinite && cu > HIGH_CU && snr < LOW_SNR) {
      findings.push({
        condition: 'Wideband Noise Floor',
        cause:
          'Broadband interference (faulty electronics, power-line noise, etc.) elevating the noise floor.',
        severity: 'warning',
        isLastHop: true,
        causeI18n: { key: 'diagnosticsPanel.rfCause.widebandNoiseFloor' },
      });
    }

    if (snrMeaningful && snrFinite && cu <= 10 && snr < LOW_SNR) {
      findings.push({
        condition: 'Fringe / Weak Coverage',
        cause: 'Node is too far away or poorly connected to the rest of the mesh.',
        severity: 'info',
        isLastHop: true,
        causeI18n: { key: 'diagnosticsPanel.rfCause.fringeWeakCoverage' },
      });
    }
  }

  return findings.length > 0 ? findings : null;
}
