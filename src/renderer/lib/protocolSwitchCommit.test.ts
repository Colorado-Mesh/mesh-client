import { describe, expect, it } from 'vitest';

import {
  APP_PANEL_INDEX,
  CHAT_PANEL_INDEX,
  GAMES_PANEL_INDEX,
  NODES_PANEL_INDEX,
} from './appTabMappings';
import {
  beginProtocolSwitch,
  isCurrentProtocolSwitch,
  type ProtocolVisitFlags,
  resetProtocolSwitchGenerationForTests,
  visitFlagsForProtocolCommit,
} from './protocolSwitchCommit';

const ALL_ON: ProtocolVisitFlags = {
  rooms: true,
  games: true,
  rrc: true,
  rrcHub: true,
  remote: true,
  nomad: true,
  peers: true,
  app: true,
};

const ALL_OFF: ProtocolVisitFlags = {
  rooms: false,
  games: false,
  rrc: false,
  rrcHub: false,
  remote: false,
  nomad: false,
  peers: false,
  app: false,
};

describe('protocol switch commit', () => {
  it('lets the latest switch replace one that has not committed', () => {
    resetProtocolSwitchGenerationForTests();
    const earlier = beginProtocolSwitch();
    const later = beginProtocolSwitch();
    expect(isCurrentProtocolSwitch(earlier)).toBe(false);
    expect(isCurrentProtocolSwitch(later)).toBe(true);
    resetProtocolSwitchGenerationForTests();
    expect(isCurrentProtocolSwitch(later)).toBe(false);
  });

  it('preserves visited keep-alive flags across a protocol change and arms the destination', () => {
    expect(visitFlagsForProtocolCommit(ALL_ON, GAMES_PANEL_INDEX, true, false)).toEqual(ALL_ON);
    expect(visitFlagsForProtocolCommit(ALL_OFF, GAMES_PANEL_INDEX, true, false)).toEqual({
      ...ALL_OFF,
      games: true,
    });
    expect(
      visitFlagsForProtocolCommit(
        { ...ALL_OFF, peers: true, rrc: true, rrcHub: true, rooms: true },
        APP_PANEL_INDEX,
        true,
        false,
      ),
    ).toEqual({
      ...ALL_OFF,
      rooms: true,
      rrc: true,
      rrcHub: true,
      peers: true,
      app: true,
    });
  });

  it('keeps the MeshCore Rooms panel visited across a protocol switch', () => {
    expect(visitFlagsForProtocolCommit(ALL_ON, CHAT_PANEL_INDEX, true, false).rooms).toBe(true);
    expect(visitFlagsForProtocolCommit(ALL_OFF, CHAT_PANEL_INDEX, true, false).rooms).toBe(false);
  });

  it('arms the peers list only when the destination protocol has one, without clearing prior visits', () => {
    expect(visitFlagsForProtocolCommit(ALL_OFF, NODES_PANEL_INDEX, true, false).peers).toBe(false);
    expect(visitFlagsForProtocolCommit(ALL_OFF, NODES_PANEL_INDEX, true, true).peers).toBe(true);
    expect(
      visitFlagsForProtocolCommit({ ...ALL_OFF, peers: true }, NODES_PANEL_INDEX, true, false)
        .peers,
    ).toBe(true);
  });

  it('keeps existing flags when the protocol does not change, including a cancel', () => {
    const current: ProtocolVisitFlags = { ...ALL_OFF, rooms: true };
    expect(visitFlagsForProtocolCommit(current, GAMES_PANEL_INDEX, false, false)).toEqual({
      ...current,
      games: true,
    });
    expect(visitFlagsForProtocolCommit(current, null, false, false)).toEqual(current);
  });

  it('does not track chat keep-alive (Chat uses per-protocol visited set in App)', () => {
    expect(visitFlagsForProtocolCommit(ALL_ON, CHAT_PANEL_INDEX, true, false)).toEqual(ALL_ON);
    expect(visitFlagsForProtocolCommit(ALL_OFF, CHAT_PANEL_INDEX, false, false)).toEqual(ALL_OFF);
  });
});
