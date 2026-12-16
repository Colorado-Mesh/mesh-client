import { describe, expect, it } from 'vitest';

import {
  filterMeshcoreLocalTerminalMessages,
  isMeshcomodLocalCommandMessage,
} from './meshcoreLocalTerminal';
import type { ChatMessage, MeshNode } from './types';

const nodes = new Map<number, MeshNode>([
  [
    77,
    {
      node_id: 77,
      long_name: 'Meshcomod',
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
});
