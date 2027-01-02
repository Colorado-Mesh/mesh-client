import { KM_PER_MILE, kmToMiles } from '@/shared/distanceUnits';

import { isDisplayableCoord } from '../coordUtils';
import { haversineDistanceKm } from '../nodeStatus';
import type { ProtocolCapabilities } from '../radio/BaseRadioProvider';
import type { DiagnosticRemedy, MeshNode } from '../types';
import { snrMeaningfulForNodeDiagnostics } from './snrMeaningfulForNodeDiagnostics';

type ScenarioChecker = (
  node: MeshNode,
  homeNode: MeshNode | null,
  distKm: number | null,
  duplicateRate: number | null,
  capabilities?: ProtocolCapabilities,
) => DiagnosticRemedy | null;

const ONE_MILE_KM = 1 * KM_PER_MILE;
const FIVE_MILES_KM = 5 * KM_PER_MILE;
const TEN_MILES_KM = 10 * KM_PER_MILE;
const TWENTY_MILES_KM = 20 * KM_PER_MILE;

const SCENARIOS: ScenarioChecker[] = [
  // Scenario W: Weak link on traced path (MeshCore per-hop SNR)
  (node, _home, _distKm, _duplicateRate, capabilities) => {
    if (!snrMeaningfulForNodeDiagnostics(node, capabilities)) return null;
    const hops = node.hops_away;
    if (typeof hops !== 'number' || !Number.isFinite(hops) || hops < 2) return null;
    if (!Number.isFinite(node.snr) || node.snr >= -5) return null;
    return {
      title: 'Add or reposition a relay on the weak hop',
      description: `Traced path contains a hop with SNR below -5 dB — placing a relay at the midpoint could stabilize the route.`,
      category: 'Physical',
      severity: 'warning',
      titleKey: 'diagnosticsPanel.remedyScenario.weakLinkTitle',
      descriptionKey: 'diagnosticsPanel.remedyScenario.weakLinkDescription',
    };
  },
  // Scenario C: Antenna/Polarization Mismatch (most specific — check first)
  (node, _home, distKm, _duplicateRate, capabilities) => {
    if (!snrMeaningfulForNodeDiagnostics(node, capabilities)) return null;
    if (distKm === null || !Number.isFinite(distKm) || distKm >= ONE_MILE_KM) return null;
    const hops = node.hops_away;
    if (typeof hops !== 'number' || !Number.isFinite(hops) || hops <= 2) return null;
    if (!Number.isFinite(node.snr) || node.snr >= -5) return null;
    return {
      title: 'Check Antenna: Verify LOS and Polarization',
      description: `Node is <1 mi away but SNR ${node.snr.toFixed(1)} dB — likely antenna null or polarization mismatch.`,
      category: 'Hardware',
      severity: 'warning',
      titleKey: 'diagnosticsPanel.remedyScenario.antennaPolarizationTitle',
      descriptionKey: 'diagnosticsPanel.remedyScenario.antennaPolarizationDescription',
      descriptionKeyKm: 'diagnosticsPanel.remedyScenario.antennaPolarizationKm',
      descriptionParams: { snr: node.snr.toFixed(1) },
    };
  },
  // Scenario D: MQTT Ghost (0 hops but far away)
  (node, _home, distKm) => {
    if (node.hops_away !== 0) return null;
    if (distKm === null || !Number.isFinite(distKm) || distKm <= TWENTY_MILES_KM) return null;
    const distMiles = kmToMiles(distKm);
    return {
      title: "MQTT Detected: Toggle 'Ignore MQTT' for this ID",
      description: `Node appears as 0 hops but is ${distMiles.toFixed(0)} mi away — likely bridged via MQTT, not RF.`,
      category: 'Software',
      severity: 'info',
      titleKey: 'diagnosticsPanel.remedyScenario.mqttGhostTitle',
      descriptionKey: 'diagnosticsPanel.remedyScenario.mqttGhostDescription',
      descriptionKeyKm: 'diagnosticsPanel.remedyScenario.mqttGhostKm',
      descriptionParams: {
        miles: distMiles.toFixed(0),
        distanceKm: distKm.toFixed(0),
      },
    };
  },
  // Scenario A: High-Ground Config (chatty node)
  (node, _home, distKm, _duplicateRate, capabilities) => {
    if (!snrMeaningfulForNodeDiagnostics(node, capabilities)) return null;
    if (!Number.isFinite(node.snr) || node.snr <= 8) return null;
    const hops = node.hops_away;
    if (typeof hops !== 'number' || !Number.isFinite(hops) || hops < 3) return null;
    if (distKm === null || !Number.isFinite(distKm) || distKm >= TEN_MILES_KM) return null;
    return {
      title: 'Notify Op: Reduce Hop Limit to 3',
      description: `SNR ${node.snr.toFixed(1)} dB + ${hops} hops within 10 mi — node likely has hop limit set too high.`,
      category: 'Configuration',
      severity: 'info',
      titleKey: 'diagnosticsPanel.remedyScenario.highGroundTitle',
      descriptionKey: 'diagnosticsPanel.remedyScenario.highGroundDescription',
      descriptionKeyKm: 'diagnosticsPanel.remedyScenario.highGroundKm',
      descriptionParams: { snr: node.snr.toFixed(1), hops },
    };
  },
  // Scenario B2: High duplication — suggest MQTT/RF overlap when mid-band (before B severity)
  (_node, _home, distKm, duplicateRate) => {
    if (
      duplicateRate === null ||
      !Number.isFinite(duplicateRate) ||
      duplicateRate < 0.35 ||
      duplicateRate >= 0.5
    ) {
      return null;
    }
    if (distKm === null || !Number.isFinite(distKm) || distKm >= FIVE_MILES_KM) return null;
    return {
      title: 'Check MQTT / RF overlap',
      description: `${Math.round(duplicateRate * 100)}% packet duplication within 5 mi — gateway downlink or bridged paths may echo RF; try Ignore MQTT for affected nodes.`,
      category: 'Software',
      severity: 'warning',
      titleKey: 'diagnosticsPanel.remedyScenario.mqttRfOverlapTitle',
      descriptionKey: 'diagnosticsPanel.remedyScenario.mqttRfOverlapDescription',
      descriptionKeyKm: 'diagnosticsPanel.remedyScenario.mqttRfOverlapKm',
      descriptionParams: { percent: Math.round(duplicateRate * 100) },
    };
  },
  // Scenario B: RF Noise / Hidden Terminal (duplication-only; SNR not reliable multi-hop/MQTT)
  (_node, _home, distKm, duplicateRate) => {
    if (duplicateRate === null || !Number.isFinite(duplicateRate) || duplicateRate < 0.5) {
      return null;
    }
    if (distKm === null || !Number.isFinite(distKm) || distKm >= FIVE_MILES_KM) return null;
    return {
      title: 'Check Placement: Move away from electronics/noise',
      description: `${Math.round(duplicateRate * 100)}% packet duplication within 5 mi — local RF interference suspected.`,
      category: 'Physical',
      severity: 'warning',
      titleKey: 'diagnosticsPanel.remedyScenario.duplicateInterferenceTitle',
      descriptionKey: 'diagnosticsPanel.remedyScenario.duplicateInterferenceDescription',
      descriptionKeyKm: 'diagnosticsPanel.remedyScenario.duplicateInterferenceKm',
      descriptionParams: { percent: Math.round(duplicateRate * 100) },
    };
  },
];

export function getRecommendedAction(
  node: MeshNode,
  homeNode: MeshNode | null,
  packetStats: { total: number; duplicates: number } | undefined,
  capabilities?: ProtocolCapabilities,
): DiagnosticRemedy | null {
  let distKm: number | null = null;
  if (
    homeNode?.latitude != null &&
    homeNode.longitude != null &&
    node.latitude != null &&
    node.longitude != null &&
    isDisplayableCoord(homeNode.latitude, homeNode.longitude) &&
    isDisplayableCoord(node.latitude, node.longitude)
  ) {
    const km = haversineDistanceKm(
      homeNode.latitude,
      homeNode.longitude,
      node.latitude,
      node.longitude,
    );
    if (Number.isFinite(km)) {
      distKm = km;
    }
  }

  let duplicateRate: number | null = null;
  if (
    packetStats &&
    Number.isFinite(packetStats.total) &&
    packetStats.total > 0 &&
    Number.isFinite(packetStats.duplicates) &&
    packetStats.duplicates >= 0
  ) {
    const rate = packetStats.duplicates / packetStats.total;
    if (Number.isFinite(rate)) {
      duplicateRate = rate;
    }
  }

  for (const check of SCENARIOS) {
    const result = check(node, homeNode, distKm, duplicateRate, capabilities);
    if (result) return result;
  }
  return null;
}

const RF_CONDITION_REMEDIES: Record<string, DiagnosticRemedy> = {
  'Utilization vs. TX': {
    title: 'Reduce local noise / hop limit',
    description:
      'High channel utilization with low TX suggests a busy channel — reduce hop limit on nearby repeaters or relocate away from interference.',
    category: 'Configuration',
    severity: 'warning',
    titleKey: 'diagnosticsPanel.remedyRf.utilizationVsTx.title',
    descriptionKey: 'diagnosticsPanel.remedyRf.utilizationVsTx.description',
  },
  'Non-LoRa Noise / RFI': {
    title: 'Locate non-LoRa interference',
    description:
      'Identify motors, monitors, or power electronics near the antenna; relocate antenna or source.',
    category: 'Physical',
    severity: 'warning',
    titleKey: 'diagnosticsPanel.remedyRf.nonLoraNoiseRfi.title',
    descriptionKey: 'diagnosticsPanel.remedyRf.nonLoraNoiseRfi.description',
  },
  '900MHz Industrial Interference': {
    title: 'Avoid bursty 900MHz sources',
    description:
      'Smart meters and industrial telemetry can spike the channel — antenna placement and shielding help.',
    category: 'Physical',
    severity: 'warning',
    titleKey: 'diagnosticsPanel.remedyRf.industrial900mhz.title',
    descriptionKey: 'diagnosticsPanel.remedyRf.industrial900mhz.description',
  },
  'Channel Utilization Spike': {
    title: 'Check for surge in traffic or interference',
    description:
      'CU is well above recent average — temporary congestion or new interference; monitor and adjust hop limits if sustained.',
    category: 'Configuration',
    severity: 'warning',
    titleKey: 'diagnosticsPanel.remedyRf.channelUtilizationSpike.title',
    descriptionKey: 'diagnosticsPanel.remedyRf.channelUtilizationSpike.description',
  },
  'Mesh Congestion': {
    title: 'Reduce hop limit / check MQTT overlap',
    description:
      'High duplicate rate — see Diagnostics duplicate-traffic block; try Ignore MQTT for bridged nodes.',
    category: 'Software',
    severity: 'warning',
    titleKey: 'diagnosticsPanel.remedyRf.meshCongestion.title',
    descriptionKey: 'diagnosticsPanel.remedyRf.meshCongestion.description',
  },
  'Hidden Terminal Risk': {
    title: 'Improve geometry or reduce concurrency',
    description:
      'Concurrent transmitters may not hear each other — fewer hops, better placement, or fewer simultaneous talkers.',
    category: 'Physical',
    severity: 'warning',
    titleKey: 'diagnosticsPanel.remedyRf.hiddenTerminalRisk.title',
    descriptionKey: 'diagnosticsPanel.remedyRf.hiddenTerminalRisk.description',
  },
  'LoRa Collision or Corruption': {
    title: 'Filter band / relocate',
    description:
      'Non-Meshtastic LoRa or collisions — directional antenna or channel planning may help.',
    category: 'Hardware',
    severity: 'warning',
    titleKey: 'diagnosticsPanel.remedyRf.loraCollisionCorruption.title',
    descriptionKey: 'diagnosticsPanel.remedyRf.loraCollisionCorruption.description',
  },
  'External Interference': {
    title: 'Check channel use near the remote node',
    description:
      'Compare recent readings from nearby nodes. These metrics alone cannot identify a transmitter.',
    category: 'Physical',
    severity: 'warning',
    titleKey: 'diagnosticsPanel.remedyRf.externalInterference.title',
    descriptionKey: 'diagnosticsPanel.remedyRf.externalInterference.description',
  },
  'Wideband Noise Floor': {
    title: 'Reduce broadband noise sources',
    description:
      'Faulty electronics and power-line noise raise the floor — isolate antenna from noise sources.',
    category: 'Physical',
    severity: 'warning',
    titleKey: 'diagnosticsPanel.remedyRf.widebandNoiseFloor.title',
    descriptionKey: 'diagnosticsPanel.remedyRf.widebandNoiseFloor.description',
  },
  'Fringe / Weak Coverage': {
    title: 'Improve path or add relay',
    description: 'Node is at edge of coverage — relay placement or antenna upgrade.',
    category: 'Configuration',
    severity: 'info',
    titleKey: 'diagnosticsPanel.remedyRf.fringeWeakCoverage.title',
    descriptionKey: 'diagnosticsPanel.remedyRf.fringeWeakCoverage.description',
  },
  'Elevated Noise Floor': {
    title: 'Identify and remove interference source',
    description:
      'Elevated noise floor reduces range and SNR — check for nearby electronics, switching power supplies, or motors.',
    category: 'Physical',
    severity: 'warning',
    titleKey: 'diagnosticsPanel.remedyRf.elevatedNoiseFloor.title',
    descriptionKey: 'diagnosticsPanel.remedyRf.elevatedNoiseFloor.description',
  },
  'High Companion TX Queue': {
    title: 'Reduce outbound traffic or check the RF link',
    description:
      'Companion TX queue is nearly full — pause sends, reduce floods, or check for interference and weak links.',
    category: 'Physical',
    severity: 'critical',
    titleKey: 'diagnosticsPanel.remedyRf.highCompanionTxQueue.title',
    descriptionKey: 'diagnosticsPanel.remedyRf.highCompanionTxQueue.description',
  },
};

export function getRecommendedActionForRfCondition(condition: string): DiagnosticRemedy | null {
  return RF_CONDITION_REMEDIES[condition] ?? null;
}
