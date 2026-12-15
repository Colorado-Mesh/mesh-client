import { describe, expect, it } from 'vitest';

import {
  isSatelliteJsonWithinLimit,
  parseSatellitePanelCommand,
  parseSatellitePanelSlot,
  SATELLITE_PANEL_MAX_JSON_BYTES,
  satellitePanelCommandAckTimeoutMs,
  satellitePanelKind,
  satellitePanelProtocol,
} from './satellitePanel';

describe('parseSatellitePanelSlot', () => {
  it.each([
    'mapOverview:meshtastic',
    'mapOverview:meshcore',
    'mapOverview:meshcom',
    'mapRadar:meshtastic',
    'mapRadar:meshcore',
    'mapRadar:meshcom',
    'reticulumMap',
    'chat:meshtastic',
    'chat:meshcore',
    'chat:reticulum',
    'chat:meshcom',
    'rooms',
    'rrc',
    'nomad',
  ] as const)('accepts %s', (slot) => {
    expect(parseSatellitePanelSlot(slot)).toBe(slot);
  });

  it.each([
    'mapOverview:reticulum',
    'mapRadar:reticulum',
    'chat:lora',
    'chat:',
    ':meshtastic',
    'rooms:meshcore',
    'nomad:extra',
    '',
    'reticulummap',
    '__proto__',
  ])('rejects %s', (slot) => {
    expect(parseSatellitePanelSlot(slot)).toBeNull();
  });

  it('rejects non-strings', () => {
    expect(parseSatellitePanelSlot(null)).toBeNull();
    expect(parseSatellitePanelSlot(1)).toBeNull();
  });

  it('reads the kind and protocol', () => {
    expect(satellitePanelKind('mapRadar:meshcom')).toBe('mapRadar');
    expect(satellitePanelKind('chat:reticulum')).toBe('chat');
    expect(satellitePanelKind('nomad')).toBe('nomad');
    expect(satellitePanelProtocol('chat:meshcore')).toBe('meshcore');
    expect(satellitePanelProtocol('rooms')).toBe('meshcore');
    expect(satellitePanelProtocol('rrc')).toBe('reticulum');
    expect(satellitePanelProtocol('mapOverview:meshtastic')).toBe('meshtastic');
  });
});

describe('parseSatellitePanelCommand', () => {
  it('accepts a small command and keeps its payload', () => {
    expect(parseSatellitePanelCommand({ type: 'selectNode', payload: { nodeId: 7 } })).toEqual({
      type: 'selectNode',
      payload: { nodeId: 7 },
    });
  });

  it.each([null, [], { type: '' }, { type: 'has space' }, { type: '9bad' }, { payload: {} }])(
    'rejects %j',
    (value) => {
      expect(parseSatellitePanelCommand(value)).toBeNull();
    },
  );

  it('rejects a command whose JSON is over 2MB', () => {
    const command = {
      type: 'postRoom',
      payload: { text: 'x'.repeat(SATELLITE_PANEL_MAX_JSON_BYTES) },
    };
    expect(isSatelliteJsonWithinLimit(command)).toBe(false);
    expect(parseSatellitePanelCommand(command)).toBeNull();
  });

  it('gives room radio commands a deadline covering their login and post budgets', () => {
    for (const type of ['loginRoom', 'leaveRoom', 'postRoom']) {
      expect(satellitePanelCommandAckTimeoutMs(type)).toBe(6 * 60 * 1000);
    }
    expect(satellitePanelCommandAckTimeoutMs('sendChat')).toBe(15 * 1000);
  });
});
