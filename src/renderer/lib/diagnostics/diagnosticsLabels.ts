import type { Translate } from '@/renderer/lib/translateTypes';
import { useDisplayUnitsStore } from '@/renderer/stores/displayUnitsStore';

import { asAppTranslationKey } from '../i18nKeys';
import type {
  AnomalyType,
  DiagnosticRemedy,
  DiagnosticTextI18n,
  NodeAnomaly,
  RemediationCategory,
  RfDiagnosticRow,
  RoutingDiagnosticRow,
} from '../types';
import { nodeAnomalyToRoutingRow } from '../types';
import { MESHCORE_NOISY_PORTS, NOISY_PORTNUMS } from './RoutingDiagnosticEngine';

const ROUTING_PORT_LABEL_KEY: Record<number, string> = {
  [NOISY_PORTNUMS.NODEINFO_APP]: 'diagnosticsPanel.routingPort.nodeInfo',
  [NOISY_PORTNUMS.TELEMETRY_APP]: 'diagnosticsPanel.routingPort.telemetry',
  [NOISY_PORTNUMS.NEIGHBOR_INFO_APP]: 'diagnosticsPanel.routingPort.neighborInfo',
  [NOISY_PORTNUMS.TRACEROUTE_APP]: 'diagnosticsPanel.routingPort.traceroute',
  [NOISY_PORTNUMS.POSITION_APP]: 'diagnosticsPanel.routingPort.position',
  [NOISY_PORTNUMS.REMOTE_HARDWARE_APP]: 'diagnosticsPanel.routingPort.remoteHardware',
  [NOISY_PORTNUMS.REMOTE_HARDWARE_APP_V2]: 'diagnosticsPanel.routingPort.remoteHardware',
  [NOISY_PORTNUMS.ADMIN_APP]: 'diagnosticsPanel.routingPort.admin',
  [MESHCORE_NOISY_PORTS.DISCOVERY_FLOOD]: 'diagnosticsPanel.routingPort.discoveryFlood',
  [MESHCORE_NOISY_PORTS.ROOM_ADVERT]: 'diagnosticsPanel.routingPort.roomAdvert',
  [MESHCORE_NOISY_PORTS.FLOOD_REQUEST]: 'diagnosticsPanel.routingPort.floodRequest',
};

function routingPortLabelKey(portnum: number): string {
  return ROUTING_PORT_LABEL_KEY[portnum] ?? 'diagnosticsPanel.routingPort.generic';
}

export function translateRoutingPortLabel(t: Translate, portnum: number): string {
  const key = routingPortLabelKey(portnum);
  return key === 'diagnosticsPanel.routingPort.generic'
    ? t(key, { port: portnum })
    : t(asAppTranslationKey(key));
}

export function formatRoutingPortLabels(t: Translate, portnums: number[]): string {
  return portnums.map((portnum) => translateRoutingPortLabel(t, portnum)).join(', ');
}

const RF_CONDITION_LABEL_KEY: Record<string, string> = {
  'Utilization vs. TX': 'diagnosticsPanel.rfCondition.utilizationVsTx',
  'Non-LoRa Noise / RFI': 'diagnosticsPanel.rfCondition.nonLoraNoiseRfi',
  '900MHz Industrial Interference': 'diagnosticsPanel.rfCondition.industrial900mhz',
  'Channel Utilization Spike': 'diagnosticsPanel.rfCondition.channelUtilizationSpike',
  'Mesh Congestion': 'diagnosticsPanel.rfCondition.meshCongestion',
  'Hidden Terminal Risk': 'diagnosticsPanel.rfCondition.hiddenTerminalRisk',
  'LoRa Collision or Corruption': 'diagnosticsPanel.rfCondition.loraCollisionCorruption',
  'External Interference': 'diagnosticsPanel.rfCondition.externalInterference',
  'Wideband Noise Floor': 'diagnosticsPanel.rfCondition.widebandNoiseFloor',
  'Fringe / Weak Coverage': 'diagnosticsPanel.rfCondition.fringeWeakCoverage',
  'MeshCore Activity Detected': 'diagnosticsPanel.rfCondition.meshcoreActivityDetected',
  'Meshtastic Traffic Detected': 'diagnosticsPanel.rfCondition.meshtasticTrafficDetected',
  'Reticulum Traffic Detected': 'diagnosticsPanel.rfCondition.reticulumTrafficDetected',
  'Unknown LoRa Traffic': 'diagnosticsPanel.rfCondition.unknownLoraTraffic',
  'Potential MeshCore Repeater Conflict':
    'diagnosticsPanel.rfCondition.potentialMeshcoreRepeaterConflict',
  'Elevated Noise Floor': 'diagnosticsPanel.rfCondition.elevatedNoiseFloor',
  'High Companion TX Queue': 'diagnosticsPanel.rfCondition.highCompanionTxQueue',
};

const ROUTING_ANOMALY_TYPE_KEY: Record<AnomalyType, string> = {
  hop_goblin: 'diagnosticsPanel.routingAnomalyType.hopGoblin',
  bad_route: 'diagnosticsPanel.routingAnomalyType.badRoute',
  route_flapping: 'diagnosticsPanel.routingAnomalyType.routeFlapping',
  impossible_hop: 'diagnosticsPanel.routingAnomalyType.impossibleHop',
  noisy_node: 'diagnosticsPanel.routingAnomalyType.noisyNode',
  weak_link: 'diagnosticsPanel.routingAnomalyType.weakLink',
};

export function translateRfConditionLabel(t: Translate, condition: string): string {
  const key = RF_CONDITION_LABEL_KEY[condition];
  return key ? t(asAppTranslationKey(key)) : condition;
}

export function translateRoutingAnomalyType(t: Translate, type: AnomalyType): string {
  return t(asAppTranslationKey(ROUTING_ANOMALY_TYPE_KEY[type]));
}

function translateCauseI18n(t: Translate, cause: string, causeI18n?: DiagnosticTextI18n): string {
  if (!causeI18n) return cause;
  const { key, params } = causeI18n;
  if (
    key === 'diagnosticsPanel.foreignLoraCause.meshtastic' &&
    params &&
    typeof params.proximityKey === 'string'
  ) {
    const pk = params.proximityKey;
    const proximity =
      pk === ''
        ? ''
        : `${t(asAppTranslationKey(`diagnosticsPanel.foreignLoraProximitySnippet.${pk}`))}. `;
    return t(key, { sender: params.sender, proximity });
  }
  if (
    key === 'diagnosticsPanel.foreignLoraCause.reticulum' &&
    params &&
    typeof params.proximityKey === 'string'
  ) {
    const pk = params.proximityKey;
    const proximity =
      pk === ''
        ? ''
        : `${t(asAppTranslationKey(`diagnosticsPanel.foreignLoraProximitySnippet.${pk}`))}. `;
    return t(key, { proximity });
  }
  return t(asAppTranslationKey(key), params ?? {});
}

export function translateRfCauseText(t: Translate, row: RfDiagnosticRow): string {
  return translateCauseI18n(t, row.cause, row.causeI18n);
}

/** RF findings in {@link NodeInfoBody} use the same `causeI18n` shape as {@link RfDiagnosticRow}. */
export function translateRFDiagnosisCause(
  t: Translate,
  cause: string,
  causeI18n?: DiagnosticTextI18n,
): string {
  return translateCauseI18n(t, cause, causeI18n);
}

export function translateRoutingRowDescription(t: Translate, row: RoutingDiagnosticRow): string {
  if (row.descriptionI18n) {
    const { key, keyKm, params } = row.descriptionI18n;
    const distanceUnit = useDisplayUnitsStore.getState().units.distance;
    const resolvedKey = distanceUnit === 'km' && keyKm ? keyKm : key;
    if (
      key === 'diagnosticsPanel.routingDesc.noisyNode' &&
      params &&
      typeof params.portNums === 'string'
    ) {
      const ports = formatRoutingPortLabels(
        t,
        params.portNums
          .split(',')
          .map((p) => Number.parseInt(p, 10))
          .filter((n) => !Number.isNaN(n)),
      );
      return t(asAppTranslationKey(resolvedKey), { ratePerHour: params.ratePerHour, ports });
    }
    return t(asAppTranslationKey(resolvedKey), params ?? {});
  }
  return row.description;
}

export function translateNodeAnomalyDescription(t: Translate, anomaly: NodeAnomaly): string {
  return translateRoutingRowDescription(t, nodeAnomalyToRoutingRow(anomaly));
}

export function translateRemedyTitle(t: Translate, remedy: DiagnosticRemedy): string {
  if (remedy.titleKey) return t(asAppTranslationKey(remedy.titleKey), remedy.titleParams ?? {});
  return remedy.title;
}

const REMEDY_CATEGORY_KEYS: Record<RemediationCategory, string> = {
  Configuration: 'diagnosticsPanel.remedyCategory.configuration',
  Physical: 'diagnosticsPanel.remedyCategory.physical',
  Hardware: 'diagnosticsPanel.remedyCategory.hardware',
  Software: 'diagnosticsPanel.remedyCategory.software',
};

export function translateRemedyCategory(t: Translate, category: RemediationCategory): string {
  return t(asAppTranslationKey(REMEDY_CATEGORY_KEYS[category]));
}

export function translateRemedyDescription(t: Translate, remedy: DiagnosticRemedy): string {
  const distanceUnit = useDisplayUnitsStore.getState().units.distance;
  const key =
    distanceUnit === 'km' && remedy.descriptionKeyKm
      ? remedy.descriptionKeyKm
      : remedy.descriptionKey;
  if (key) {
    return t(asAppTranslationKey(key), remedy.descriptionParams ?? {});
  }
  return remedy.description;
}
