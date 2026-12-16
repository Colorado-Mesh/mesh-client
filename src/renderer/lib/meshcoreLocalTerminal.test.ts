import { describe, expect, it } from 'vitest';

import {
  filterMeshcoreLocalTerminalMessages,
  isMeshcomodLocalCommandMessage,
  MESHCORE_MESHCOMOD_LOCAL_KEY_HEX,
} from './meshcoreLocalTerminal';
import type { ChatMessage, MeshNode } from './types';

const nodes = new Map<number, MeshNode>([
  [
    77,
    {
      node_id: 77,
      long_name: 'Meshcomod',
      public_key_hex: MESHCORE_MESHCOMOD_LOCAL_KEY_HEX,
      short_name: 'Mesh',
      hw_model: 'Chat',
      battery: 100,
      snr: 0,
      rssi: 0,
      last_heard: 1,
      latitude: null,
      longitude: null,
      favorited: false,
    },
  ],
]);

function dm(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    sender_id: 77,
    sender_name: 'Meshcomod',
    payload: 'help',
    timestamp: 1,
    channel: -1,
    ...overrides,
  };
}

describe('Meshcore local terminal traffic', () => {
  it('identifies device-local Meshcomod DMs in both directions', () => {
    expect(isMeshcomodLocalCommandMessage(dm(), nodes, 9)).toBe(true);
    expect(
      isMeshcomodLocalCommandMessage(dm({ sender_id: 9, sender_name: 'Me', to: 77 }), nodes, 9),
    ).toBe(true);
    expect(
      isMeshcomodLocalCommandMessage(dm({ channel: 0, sender_name: 'Someone' }), nodes, 9),
    ).toBe(false);
  });

  it('filters local terminal DMs out of Chat while keeping ordinary DMs', () => {
    const messages = [dm(), dm({ sender_id: 12, sender_name: 'Alex', payload: 'hi' })];
    expect(filterMeshcoreLocalTerminalMessages(messages, nodes, 9)).toEqual([messages[1]]);
  });

  it('does not classify a remote contact by display name alone', () => {
    const remoteNodes = new Map<number, MeshNode>([
      [
        78,
        {
          node_id: 78,
          long_name: 'Meshcomod',
          short_name: 'Msh',
          hw_model: 'Chat',
          battery: 100,
          snr: 0,
          rssi: 0,
          last_heard: 1,
          latitude: null,
          longitude: null,
          favorited: false,
        },
      ],
    ]);
    expect(isMeshcomodLocalCommandMessage(dm({ sender_id: 78 }), remoteNodes, 9)).toBe(false);
    expect(isMeshcomodLocalCommandMessage(dm({ sender_id: 12 }), remoteNodes, 9)).toBe(false);
  });
});
