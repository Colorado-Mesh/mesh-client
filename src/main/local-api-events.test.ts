// @vitest-environment node
import { describe, expect, it } from 'vitest';

import {
  sanitizeLocalApiRendererEvent,
  sanitizeLocalApiRendererEventsBatch,
} from './local-api-events';

const validMessage = {
  event: 'message.added' as const,
  identityId: 'mc-1',
  protocol: 'meshcore' as const,
  data: {
    messageId: 'm1',
    replacesMessageId: null,
    senderId: 7,
    senderName: 'Peer',
    to: 0xffffffff,
    payload: 'hello',
    channelIndex: 0,
    timestamp: 1000,
    receivedAt: 1001,
    packetId: 9,
    status: 'acked',
    mqttStatus: null,
    receivedVia: 'rf',
    rxHops: 1,
    rxSnr: 4.5,
    rxRssi: -80,
    replyTo: null,
    replyPreviewText: null,
    replyPreviewSender: null,
    roomServerId: null,
    localOutbound: false,
    viaStoreForward: false,
    error: null,
    meshBeacon: null,
  },
};

describe('local-api-events sanitizer', () => {
  it('accepts and normalizes documented events', () => {
    expect(sanitizeLocalApiRendererEvent(validMessage)).toEqual(validMessage);
    const node = {
      event: 'node.updated',
      identityId: 'mt-1',
      protocol: 'meshtastic',
      data: {
        nodeId: 5,
        longName: 'Node',
        shortName: 'N',
        hwModel: 'TBEAM',
        role: 1,
        lastHeardAt: 1000,
        latitude: 1.5,
        longitude: -2.5,
        altitude: 100,
        batteryLevel: 50,
        voltage: 4,
        snr: 5,
        rssi: -90,
        hopsAway: 2,
        viaMqtt: true,
        source: 'rf',
        favorited: false,
        onRadio: true,
        reticulumDestinationHash: null,
      },
    };
    expect(sanitizeLocalApiRendererEvent(node)).toEqual(node);
    expect(
      sanitizeLocalApiRendererEvent({
        event: 'focus.changed',
        identityId: null,
        protocol: null,
        data: { identityId: null, protocol: null },
      }),
    ).toEqual({
      event: 'focus.changed',
      identityId: null,
      protocol: null,
      data: { identityId: null, protocol: null },
    });
    expect(
      sanitizeLocalApiRendererEvent({
        event: 'identities.changed',
        identityId: null,
        protocol: null,
        data: {
          identities: [
            {
              identityId: 'id-1',
              protocol: 'meshtastic',
              displayName: 'Home',
              selfNodeNum: null,
              focused: true,
              connection: { status: 'connected', mqttStatus: 'disconnected', connectionType: null },
            },
          ],
        },
      }),
    ).not.toBeNull();
  });

  it('rejects malformed events, oversized strings, and unknown names', () => {
    expect(sanitizeLocalApiRendererEvent(null)).toBeNull();
    expect(sanitizeLocalApiRendererEvent({ ...validMessage, event: 'message.bogus' })).toBeNull();
    expect(sanitizeLocalApiRendererEvent({ ...validMessage, protocol: 'bogus' })).toBeNull();
    expect(
      sanitizeLocalApiRendererEvent({
        ...validMessage,
        data: { ...validMessage.data, payload: 'x'.repeat(32_769) },
      }),
    ).toBeNull();
    expect(
      sanitizeLocalApiRendererEvent({
        ...validMessage,
        data: { ...validMessage.data, messageId: '' },
      }),
    ).toBeNull();
    expect(
      sanitizeLocalApiRendererEvent({
        ...validMessage,
        data: { ...validMessage.data, senderId: Number.NaN },
      }),
    ).toBeNull();
    expect(sanitizeLocalApiRendererEvent({ ...validMessage, identityId: '' })).toBeNull();
    expect(
      sanitizeLocalApiRendererEvent({
        event: 'focus.changed',
        identityId: 'x',
        protocol: null,
        data: { identityId: 'x', protocol: null },
      }),
    ).toBeNull();
  });

  it('filters malformed entries out of a batch and reports drops', () => {
    expect(sanitizeLocalApiRendererEventsBatch([validMessage, null, { event: 'nope' }])).toEqual({
      events: [validMessage],
      dropped: 2,
    });
    expect(sanitizeLocalApiRendererEventsBatch('nope')).toEqual({ events: [], dropped: 0 });
  });
});
