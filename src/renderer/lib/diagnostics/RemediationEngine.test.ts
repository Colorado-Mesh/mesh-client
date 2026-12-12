import { describe, expect, it } from 'vitest';

import { MESHCORE_CAPABILITIES, MESHTASTIC_CAPABILITIES } from '../radio/BaseRadioProvider';
import type { MeshNode } from '../types';
import { getRecommendedAction, getRecommendedActionForRfCondition } from './RemediationEngine';

function baseNode(overrides: Partial<MeshNode> = {}): MeshNode {
  return {
    node_id: 0x1,
    long_name: 'N',
    short_name: 'N',
    hw_model: '',
    snr: 0,
    battery: 0,
    last_heard: Date.now(),
    latitude: null,
    longitude: null,
    hops_away: 0,
    ...overrides,
  };
}

describe('getRecommendedActionForRfCondition', () => {
  it('returns a remedy for every known RF condition', () => {
    const known = [
      'Utilization vs. TX',
      'Non-LoRa Noise / RFI',
      '900MHz Industrial Interference',
      'Channel Utilization Spike',
      'Mesh Congestion',
      'Hidden Terminal Risk',
      'LoRa Collision or Corruption',
      'External Interference',
      'Wideband Noise Floor',
      'Fringe / Weak Coverage',
      'Elevated Noise Floor',
      'High Companion TX Queue',
    ];
    for (const condition of known) {
      const result = getRecommendedActionForRfCondition(condition);
      expect(result, `expected remedy for "${condition}"`).not.toBeNull();
      expect(result!.titleKey).toMatch(/^diagnosticsPanel\.remedyRf\./);
    }
  });

  it('returns null for an unknown condition', () => {
    expect(getRecommendedActionForRfCondition('Unknown Condition XYZ')).toBeNull();
  });
});

describe('getRecommendedAction', () => {
  const homeNode = baseNode({
    node_id: 0xffff,
    latitude: 37.0,
    longitude: -122.0,
  });

  it('returns null when no scenario matches', () => {
    const node = baseNode({ snr: 5, hops_away: 1, latitude: 37.001, longitude: -122.001 });
    expect(getRecommendedAction(node, homeNode, undefined)).toBeNull();
  });

  it('Scenario D: MQTT Ghost — 0 hops but >20 mi away', () => {
    // ~36 miles from home
    const node = baseNode({
      hops_away: 0,
      latitude: 37.5,
      longitude: -122.0,
    });
    const result = getRecommendedAction(node, homeNode, undefined);
    expect(result).not.toBeNull();
    expect(result!.titleKey).toBe('diagnosticsPanel.remedyScenario.mqttGhostTitle');
    expect(result!.descriptionKeyKm).toBe('diagnosticsPanel.remedyScenario.mqttGhostKm');
  });

  it('Scenario B2: mid-range duplication suggests MQTT/RF overlap when close', () => {
    // Very close node (< ~1 km)
    const node = baseNode({
      hops_away: 2,
      snr: 0,
      latitude: 37.0005,
      longitude: -122.0005,
    });
    const result = getRecommendedAction(node, homeNode, { total: 100, duplicates: 40 });
    expect(result).not.toBeNull();
    expect(result!.titleKey).toBe('diagnosticsPanel.remedyScenario.mqttRfOverlapTitle');
    expect(result!.descriptionKeyKm).toBe('diagnosticsPanel.remedyScenario.mqttRfOverlapKm');
  });

  it('Scenario B: high duplication (>=50%) close in triggers interference remedy', () => {
    const node = baseNode({
      hops_away: 2,
      snr: 0,
      latitude: 37.0005,
      longitude: -122.0005,
    });
    const result = getRecommendedAction(node, homeNode, { total: 100, duplicates: 55 });
    expect(result).not.toBeNull();
    expect(result!.titleKey).toBe('diagnosticsPanel.remedyScenario.duplicateInterferenceTitle');
    expect(result!.descriptionKeyKm).toBe(
      'diagnosticsPanel.remedyScenario.duplicateInterferenceKm',
    );
  });

  it('returns null when homeNode is null', () => {
    const node = baseNode({ hops_away: 5, snr: 10 });
    expect(getRecommendedAction(node, null, { total: 100, duplicates: 60 })).toBeNull();
  });

  it('returns null when packetStats total is 0', () => {
    const node = baseNode({ hops_away: 2, latitude: 37.0005, longitude: -122.0005 });
    expect(getRecommendedAction(node, homeNode, { total: 0, duplicates: 0 })).toBeNull();
  });

  it('Scenario W: triggers weak-link multi-hop remedy when protocol has per-hop SNR (MeshCore)', () => {
    const node = baseNode({ hops_away: 2, snr: -8.5 });
    expect(getRecommendedAction(node, homeNode, undefined, MESHTASTIC_CAPABILITIES)).toBeNull();
    const result = getRecommendedAction(node, homeNode, undefined, MESHCORE_CAPABILITIES);
    expect(result?.titleKey).toBe('diagnosticsPanel.remedyScenario.weakLinkTitle');
  });

  it('Scenario A: triggers high-ground multi-hop remedy when protocol has per-hop SNR (MeshCore)', () => {
    const node = baseNode({
      hops_away: 3,
      snr: 11.2,
      latitude: 37.05,
      longitude: -122.0,
    });
    expect(getRecommendedAction(node, homeNode, undefined, MESHTASTIC_CAPABILITIES)).toBeNull();
    const result = getRecommendedAction(node, homeNode, undefined, MESHCORE_CAPABILITIES);
    expect(result?.titleKey).toBe('diagnosticsPanel.remedyScenario.highGroundTitle');
    expect(result?.descriptionParams).toEqual({ snr: '11.2', hops: 3 });
  });

  it('guards NaN and Infinity telemetry inputs without triggering false remedies', () => {
    const nanNode = baseNode({
      hops_away: Number.NaN,
      snr: Number.NaN,
      latitude: Number.NaN,
      longitude: Number.NaN,
    });
    expect(
      getRecommendedAction(
        nanNode,
        homeNode,
        { total: Number.NaN, duplicates: Number.NaN },
        MESHCORE_CAPABILITIES,
      ),
    ).toBeNull();

    const infNode = baseNode({
      hops_away: 0,
      snr: Number.POSITIVE_INFINITY,
      latitude: Number.POSITIVE_INFINITY,
      longitude: -122.0,
    });
    expect(getRecommendedAction(infNode, homeNode, undefined, MESHCORE_CAPABILITIES)).toBeNull();
  });

  it('computes distance on Equator (lat 0) and Prime Meridian (lon 0) while rejecting Null Island (0, 0)', () => {
    const equatorHome = baseNode({ node_id: 0xfffe, latitude: 0, longitude: -78.5 });
    const farEquatorNode = baseNode({ hops_away: 0, latitude: 0, longitude: -77.5 });
    const equatorResult = getRecommendedAction(farEquatorNode, equatorHome, undefined);
    expect(equatorResult?.titleKey).toBe('diagnosticsPanel.remedyScenario.mqttGhostTitle');

    const nullIsland = baseNode({ hops_away: 0, latitude: 0, longitude: 0 });
    expect(getRecommendedAction(nullIsland, equatorHome, undefined)).toBeNull();
  });
});
