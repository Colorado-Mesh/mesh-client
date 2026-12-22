// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { upsertMessage, useMessageStore } from '../../stores/messageStore';
import { packetRouter } from '../drivers/PacketRouter';
import { attachMeshtasticMeshBeaconChatIngest } from './meshBeaconChatIngest';
import { encodeMeshBeacon } from './meshBeaconCodec';

const IDENTITY = 'id-beacon-ingest';
const SENDER = 0x1010;

describe('attachMeshtasticMeshBeaconChatIngest', () => {
  beforeEach(() => {
    useMessageStore.setState({ messages: {} });
    window.electronAPI = {
      db: {
        saveMessage: vi.fn().mockResolvedValue(undefined),
        updateMessageReceivedVia: vi.fn().mockResolvedValue({ changes: 1 }),
      },
    } as unknown as typeof window.electronAPI;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('adds a port-37 beacon to its channel with display metadata only', () => {
    const data = encodeMeshBeacon({
      message: 'coloradomesh.org',
      offerChannel: { name: 'Ops', psk: new Uint8Array([9, 8, 7]) },
      offerRegion: 1,
      offerPreset: 3,
      offerFrequencySlot: 2,
    });
    const detach = attachMeshtasticMeshBeaconChatIngest(IDENTITY);
    packetRouter.dispatch(
      {
        type: 'meshtastic_module_port',
        payload: {
          portLabel: 'meshBeacon',
          from: SENDER,
          data,
          channel: 2,
          packetId: 777,
          timestamp: 5000,
          rxSnr: 7,
          hopCount: 1,
        },
      },
      IDENTITY,
    );

    const row = useMessageStore.getState().messages[IDENTITY][`mesh-beacon-${SENDER}-777`];
    expect(row).toMatchObject({
      id: `mesh-beacon-${SENDER}-777`,
      packetId: 777,
      from: SENDER,
      payload: 'coloradomesh.org',
      channelIndex: 2,
      timestamp: 5000,
      receivedVia: 'rf',
      meshBeacon: {
        source: 'port37',
        offerChannelName: 'Ops',
        offerRegion: 1,
        offerPreset: 3,
        offerFrequencySlot: 2,
      },
    });
    const save = vi.mocked(window.electronAPI.db.saveMessage);
    expect(save).toHaveBeenCalledTimes(1);
    const saved = save.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(saved.identity_id).toBe(IDENTITY);
    expect(saved.meshBeacon).toEqual(row.meshBeacon);
    expect(JSON.stringify(saved.meshBeacon)).not.toContain('psk');
    detach();
  });

  it('upgrades an MQTT copy to both when the RF copy arrives', () => {
    const data = encodeMeshBeacon({ message: 'hello' });
    upsertMessage(IDENTITY, {
      id: `mesh-beacon-${SENDER}-888`,
      packetId: 888,
      from: SENDER,
      to: 0xffffffff,
      payload: 'hello',
      channelIndex: 0,
      timestamp: 4000,
      receivedVia: 'mqtt',
      meshBeacon: { source: 'port37' },
    });
    const detach = attachMeshtasticMeshBeaconChatIngest(IDENTITY);
    packetRouter.dispatch(
      {
        type: 'meshtastic_module_port',
        payload: {
          portLabel: 'meshBeacon',
          from: SENDER,
          data,
          channel: 0,
          packetId: 888,
          timestamp: 4000,
        },
      },
      IDENTITY,
    );
    expect(
      useMessageStore.getState().messages[IDENTITY][`mesh-beacon-${SENDER}-888`],
    ).toMatchObject({
      receivedVia: 'both',
      payload: 'hello',
    });
    expect(window.electronAPI.db.updateMessageReceivedVia).toHaveBeenCalledWith(
      IDENTITY,
      888,
      null,
      SENDER,
    );
    detach();
  });

  it('keeps the existing receipt time and saves the merged row', () => {
    upsertMessage(IDENTITY, {
      id: `mesh-beacon-${SENDER}-888`,
      packetId: 888,
      from: SENDER,
      to: 0xffffffff,
      payload: 'hello',
      channelIndex: 0,
      timestamp: 4000,
      receivedAt: 1_700_000_111_000,
      receivedVia: 'mqtt',
      meshBeacon: { source: 'port37' },
    });
    const data = encodeMeshBeacon({ message: 'hello' });
    const detach = attachMeshtasticMeshBeaconChatIngest(IDENTITY);
    packetRouter.dispatch(
      {
        type: 'meshtastic_module_port',
        payload: {
          portLabel: 'meshBeacon',
          from: SENDER,
          data,
          channel: 0,
          packetId: 888,
          timestamp: 4000,
        },
      },
      IDENTITY,
    );
    const row = useMessageStore.getState().messages[IDENTITY][`mesh-beacon-${SENDER}-888`];
    expect(row).toMatchObject({
      receivedVia: 'both',
      receivedAt: 1_700_000_111_000,
    });
    const save = vi.mocked(window.electronAPI.db.saveMessage);
    expect(save.mock.calls.at(-1)?.[0]).toMatchObject({
      receivedVia: 'both',
      receivedAt: 1_700_000_111_000,
      packetId: 888,
    });
    detach();
  });

  it('does not overwrite an unrelated live row whose packet id collides with another sender', () => {
    upsertMessage(IDENTITY, {
      id: '999',
      from: 0x2020,
      to: 0xffffffff,
      payload: 'ordinary chat',
      channelIndex: 0,
      timestamp: 3000,
      receivedVia: 'rf',
    });
    const data = encodeMeshBeacon({ message: 'beacon' });
    const detach = attachMeshtasticMeshBeaconChatIngest(IDENTITY);
    packetRouter.dispatch(
      {
        type: 'meshtastic_module_port',
        payload: {
          portLabel: 'meshBeacon',
          from: SENDER,
          data,
          channel: 0,
          packetId: 999,
          timestamp: 3000,
        },
      },
      IDENTITY,
    );
    const bucket = useMessageStore.getState().messages[IDENTITY];
    expect(bucket['999']).toMatchObject({ from: 0x2020, payload: 'ordinary chat' });
    expect(bucket['999'].meshBeacon).toBeUndefined();
    expect(bucket[`mesh-beacon-${SENDER}-999`]).toMatchObject({
      from: SENDER,
      payload: 'beacon',
      meshBeacon: { source: 'port37' },
    });
    detach();
  });

  it('skips port-37 rows replayed during the radio configure phase', () => {
    const data = encodeMeshBeacon({ message: 'replayed beacon' });
    const detach = attachMeshtasticMeshBeaconChatIngest(IDENTITY, {
      getIsConfiguring: () => true,
    });
    packetRouter.dispatch(
      {
        type: 'meshtastic_module_port',
        payload: { portLabel: 'meshBeacon', from: SENDER, data, timestamp: 1, packetId: 777 },
      },
      IDENTITY,
    );
    expect(useMessageStore.getState().messages[IDENTITY]).toBeUndefined();
    expect(window.electronAPI.db.saveMessage).not.toHaveBeenCalled();
    detach();
  });

  it('ignores malformed or empty beacon payloads', () => {
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    const detach = attachMeshtasticMeshBeaconChatIngest(IDENTITY);
    for (const data of [new Uint8Array([0x0a, 0xff, 0xff]), encodeMeshBeacon({})]) {
      packetRouter.dispatch(
        {
          type: 'meshtastic_module_port',
          payload: { portLabel: 'meshBeacon', from: SENDER, data, timestamp: 1 },
        },
        IDENTITY,
      );
    }
    expect(useMessageStore.getState().messages[IDENTITY]).toBeUndefined();
    expect(window.electronAPI.db.saveMessage).not.toHaveBeenCalled();
    detach();
  });
});
