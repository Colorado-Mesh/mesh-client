// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { APP_SETTINGS_STORAGE_KEY } from '@/renderer/lib/appSettingsStorage';
import { hydrateDisplayUnits } from '@/renderer/stores/displayUnitsStore';

import type { Translate } from '../translateTypes';
import type { DiagnosticRemedy, RfDiagnosticRow, RoutingDiagnosticRow } from '../types';
import {
  formatRoutingPortLabels,
  translateNodeAnomalyDescription,
  translateRemedyCategory,
  translateRemedyDescription,
  translateRfCauseText,
  translateRfConditionLabel,
  translateRoutingPortLabel,
  translateRoutingRowDescription,
} from './diagnosticsLabels';

describe('diagnosticsLabels', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  const t = vi.fn((key: string, opts?: Record<string, unknown>) => {
    if (key === 'diagnosticsPanel.foreignLoraProximitySnippet.nearby') return 'Nearby';
    if (key === 'diagnosticsPanel.foreignLoraCause.meshtastic' && opts) {
      return `Meshtastic: ${opts.sender} ${opts.proximity}`;
    }
    if (key === 'diagnosticsPanel.rfCondition.utilizationVsTx') return 'UTIL TX';
    if (key === 'diagnosticsPanel.routingDesc.hopGoblinKm' && opts) {
      return `km ${opts.distanceKm} hops ${opts.hops}`;
    }
    if (key === 'diagnosticsPanel.routingDesc.impossibleHopMi' && opts) {
      return `mi ${opts.miles}`;
    }
    if (key === 'diagnosticsPanel.routingDesc.impossibleHopKm' && opts) {
      return `km ${opts.distanceKm}`;
    }
    if (key === 'diagnosticsPanel.remedyScenario.mqttGhostDescription' && opts) {
      return `ghost-mi ${opts.miles}`;
    }
    if (key === 'diagnosticsPanel.remedyScenario.mqttGhostKm' && opts) {
      return `ghost-km ${opts.distanceKm}`;
    }
    if (key === 'diagnosticsPanel.routingDesc.noisyNode' && opts) {
      return `${key}:${opts.ratePerHour}:${opts.ports}`;
    }
    if (key === 'diagnosticsPanel.routingDesc.routeFlapping' && opts) {
      return `flap ${opts.changes}`;
    }
    if (key === 'diagnosticsPanel.remedyCategory.physical') return 'PHYS';
    if (key === 'diagnosticsPanel.routingPort.position') return 'Position';
    if (key === 'diagnosticsPanel.routingPort.nodeInfo') return 'NodeInfo';
    if (key === 'diagnosticsPanel.routingPort.generic' && opts) {
      return `Port${opts.port}`;
    }
    return key;
  }) as unknown as Translate;

  it('translateRfConditionLabel maps known RF conditions', () => {
    expect(translateRfConditionLabel(t, 'Utilization vs. TX')).toBe('UTIL TX');
    expect(translateRfConditionLabel(t, 'Unknown Future Condition')).toBe(
      'Unknown Future Condition',
    );
  });

  it('translateRfCauseText expands meshtastic proximity', () => {
    const row: RfDiagnosticRow = {
      kind: 'rf',
      id: 'x',
      nodeId: 1,
      condition: 'Meshtastic Traffic Detected',
      cause: 'english',
      severity: 'info',
      detectedAt: 0,
      causeI18n: {
        key: 'diagnosticsPanel.foreignLoraCause.meshtastic',
        params: { sender: '!abc', proximityKey: 'nearby' },
      },
    };
    expect(translateRfCauseText(t, row)).toBe('Meshtastic: !abc Nearby. ');
  });

  it('translateRoutingRowDescription uses descriptionI18n when set', () => {
    const row: RoutingDiagnosticRow = {
      kind: 'routing',
      id: 'r',
      nodeId: 2,
      type: 'hop_goblin',
      severity: 'error',
      description: 'english',
      detectedAt: 0,
      descriptionI18n: {
        key: 'diagnosticsPanel.routingDesc.hopGoblinKm',
        params: { distanceKm: '1.5', hops: 4 },
      },
    };
    expect(translateRoutingRowDescription(t, row)).toBe('km 1.5 hops 4');
  });

  it('translateNodeAnomalyDescription uses descriptionI18n when set', () => {
    expect(
      translateNodeAnomalyDescription(t, {
        nodeId: 2,
        type: 'route_flapping',
        severity: 'warning',
        description: 'english',
        detectedAt: 0,
        descriptionI18n: {
          key: 'diagnosticsPanel.routingDesc.routeFlapping',
          params: { changes: 3 },
        },
      }),
    ).toBe('flap 3');
  });

  it('translateRemedyCategory localizes remedy category labels', () => {
    expect(translateRemedyCategory(t, 'Physical')).toBe('PHYS');
    expect(translateRemedyCategory(t, 'Software')).toBe('diagnosticsPanel.remedyCategory.software');
  });

  it('translateRoutingPortLabel maps known portnums', () => {
    expect(translateRoutingPortLabel(t, 4)).toBe('NodeInfo');
    expect(translateRoutingPortLabel(t, 999)).toBe('Port999');
  });

  it('formatRoutingPortLabels joins translated port labels', () => {
    expect(formatRoutingPortLabels(t, [3, 4])).toBe('Position, NodeInfo');
  });

  it('translateRoutingRowDescription prefers keyKm when distance unit is km', () => {
    localStorage.setItem(
      APP_SETTINGS_STORAGE_KEY,
      JSON.stringify({
        displayUnits: {
          system: 'metric',
          distance: 'km',
          temperature: 'c',
          wind: 'kmh',
          precip: 'mm',
        },
      }),
    );
    hydrateDisplayUnits();
    const row: RoutingDiagnosticRow = {
      kind: 'routing',
      id: 'r',
      nodeId: 2,
      type: 'impossible_hop',
      severity: 'error',
      description: 'english',
      detectedAt: 0,
      descriptionI18n: {
        key: 'diagnosticsPanel.routingDesc.impossibleHopMi',
        keyKm: 'diagnosticsPanel.routingDesc.impossibleHopKm',
        params: { miles: 100, distanceKm: 161 },
      },
    };
    expect(translateRoutingRowDescription(t, row)).toBe('km 161');
  });

  it('translateRemedyDescription prefers descriptionKeyKm when distance unit is km', () => {
    localStorage.setItem(
      APP_SETTINGS_STORAGE_KEY,
      JSON.stringify({
        displayUnits: {
          system: 'metric',
          distance: 'km',
          temperature: 'c',
          wind: 'kmh',
          precip: 'mm',
        },
      }),
    );
    hydrateDisplayUnits();
    const remedy: DiagnosticRemedy = {
      title: 't',
      description: 'english',
      category: 'Software',
      severity: 'info',
      descriptionKey: 'diagnosticsPanel.remedyScenario.mqttGhostDescription',
      descriptionKeyKm: 'diagnosticsPanel.remedyScenario.mqttGhostKm',
      descriptionParams: { miles: '36', distanceKm: '58' },
    };
    expect(translateRemedyDescription(t, remedy)).toBe('ghost-km 58');
  });

  it('translateRoutingRowDescription translates noisy node portNums', () => {
    const row: RoutingDiagnosticRow = {
      kind: 'routing',
      id: 'n',
      nodeId: 2,
      type: 'noisy_node',
      severity: 'warning',
      description: 'english',
      detectedAt: 0,
      descriptionI18n: {
        key: 'diagnosticsPanel.routingDesc.noisyNode',
        params: { ratePerHour: 5, portNums: '3' },
      },
    };
    expect(translateRoutingRowDescription(t, row)).toBe(
      'diagnosticsPanel.routingDesc.noisyNode:5:Position',
    );
  });

  it('translateRoutingRowDescription preserves a saturated lower-bound rate label', () => {
    const row: RoutingDiagnosticRow = {
      kind: 'routing',
      id: 'n',
      nodeId: 2,
      type: 'noisy_node',
      severity: 'error',
      description: 'english',
      detectedAt: 0,
      descriptionI18n: {
        key: 'diagnosticsPanel.routingDesc.noisyNode',
        params: { ratePerHour: '≥500', portNums: '3' },
      },
    };
    expect(translateRoutingRowDescription(t, row)).toBe(
      'diagnosticsPanel.routingDesc.noisyNode:≥500:Position',
    );
  });
});
