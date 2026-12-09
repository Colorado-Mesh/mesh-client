import { beforeEach, describe, expect, it, vi } from 'vitest';

import { clearMecpRebroadcastFingerprintsForTests } from './mecpRebroadcast';
import { clearRrcMecpInboundSeenForTests, handleRrcMecpInbound } from './rrcMecpInbound';

vi.mock('@/renderer/lib/appSettingsStorage', () => ({
  getAppSettingsRaw: () =>
    JSON.stringify({
      mecpRebroadcastRules: [
        {
          id: 'rrc-to-mt',
          enabled: true,
          bidirectional: false,
          endpointA: {
            protocol: 'reticulum',
            kind: 'rrc',
            hubDestHash: '0123456789abcdef0123456789abcdef',
            room: '#emcomm',
          },
          endpointB: { protocol: 'meshtastic', channelIndex: 1 },
        },
      ],
    }),
}));

vi.mock('@/renderer/lib/mecp/sendMecpRebroadcast', () => ({
  resolveMecpSourceChannelName: () => '01234567/#emcomm',
  sendMecpRebroadcastOnProtocol: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/renderer/lib/mecp/mecpAlert', () => ({
  triggerMecpAlert: vi.fn(),
  notifyMecpAlertsSuppressed: vi.fn(),
}));

const recordMecpAlertMock = vi.fn().mockReturnValue({ alert: true, notify: null });
vi.mock('@/renderer/lib/mecp/mecpAlertThrottle', () => ({
  recordMecpAlert: (key: string) => recordMecpAlertMock(key) as { alert: boolean; notify: null },
}));

const upsertFromMecpMock = vi.fn();
vi.mock('@/renderer/stores/incidentStore', () => ({
  useIncidentStore: {
    getState: () => ({ upsertFromMecp: upsertFromMecpMock }),
  },
}));

vi.mock('@/renderer/lib/chatPanelProtocolStorage', () => ({
  loadMutedViews: () => new Set(),
}));

import { useBlockStore } from '@/renderer/stores/blockStore';
import { useMecpBlockStore } from '@/renderer/stores/mecpBlockStore';
import { useReticulumIdentityActivityStore } from '@/renderer/stores/reticulumIdentityActivityStore';
import { useReticulumPeerStore } from '@/renderer/stores/reticulumPeerStore';

import { triggerMecpAlert } from './mecpAlert';
import { sendMecpRebroadcastOnProtocol } from './sendMecpRebroadcast';

const HUB = '0123456789abcdef0123456789abcdef';

describe('handleRrcMecpInbound', () => {
  beforeEach(() => {
    clearRrcMecpInboundSeenForTests();
    clearMecpRebroadcastFingerprintsForTests();
    useMecpBlockStore.setState({ blocked: {} });
    useBlockStore.setState({ byProtocol: {} });
    useReticulumIdentityActivityStore.setState({ byDestination: new Map() });
    useReticulumPeerStore.setState({
      contacts: new Map(),
      history: new Map(),
      peers: new Map(),
    });
    vi.mocked(sendMecpRebroadcastOnProtocol).mockClear();
    vi.mocked(triggerMecpAlert).mockClear();
    recordMecpAlertMock.mockClear();
    upsertFromMecpMock.mockClear();
    vi.stubGlobal('window', {
      electronAPI: {
        mecp: {
          appendReceived: vi.fn().mockResolvedValue({ ok: true }),
        },
      },
    });
  });

  it('rebroadcasts MECP from an RRC room to Meshtastic', async () => {
    await handleRrcMecpInbound({
      messageId: 'm1',
      body: 'MECP/0/M01',
      room: '#emcomm',
      hubDestHash: HUB,
      senderHash: 'aabbccddeeff0011aabbccddeeff0011',
      nickname: 'Ada',
      localIdentityHash: '11112222333344445555666677778888',
    });
    expect(sendMecpRebroadcastOnProtocol).toHaveBeenCalled();
    const first = vi.mocked(sendMecpRebroadcastOnProtocol).mock.calls[0];
    expect(first).toBeDefined();
    expect(first[0]).toMatchObject({ protocol: 'meshtastic', channelIndex: 1 });
    expect(first[1]).toBe('MECP/0/M01');
  });

  it('skips non-MECP bodies', async () => {
    await handleRrcMecpInbound({
      messageId: 'm2',
      body: 'hello room',
      room: '#emcomm',
      hubDestHash: HUB,
      senderHash: 'aabbccddeeff0011aabbccddeeff0011',
      nickname: null,
      localIdentityHash: null,
    });
    expect(sendMecpRebroadcastOnProtocol).not.toHaveBeenCalled();
  });

  it('skips own identity', async () => {
    const self = 'aabbccddeeff0011aabbccddeeff0011';
    await handleRrcMecpInbound({
      messageId: 'm3',
      body: 'MECP/0/M01',
      room: '#emcomm',
      hubDestHash: HUB,
      senderHash: self,
      nickname: 'Me',
      localIdentityHash: self,
    });
    expect(sendMecpRebroadcastOnProtocol).not.toHaveBeenCalled();
  });

  it('skips a hashless echo of our nickname before incident or rebroadcast', async () => {
    await handleRrcMecpInbound({
      messageId: 'm-own-nick',
      body: 'MECP/0/M01',
      room: '#emcomm',
      hubDestHash: HUB,
      senderHash: null,
      nickname: 'MeshOp',
      localIdentityHash: '11112222333344445555666677778888',
      localNickname: 'MeshOp',
    });
    expect(sendMecpRebroadcastOnProtocol).not.toHaveBeenCalled();
    expect(upsertFromMecpMock).not.toHaveBeenCalled();
    expect(recordMecpAlertMock).not.toHaveBeenCalled();
  });

  it('does not treat a whitespace hash or a padded nickname as our echo', async () => {
    await handleRrcMecpInbound({
      messageId: 'm-ws-hash',
      body: 'MECP/0/M01',
      room: '#emcomm',
      hubDestHash: HUB,
      senderHash: '   ',
      nickname: 'MeshOp',
      localIdentityHash: '11112222333344445555666677778888',
      localNickname: 'MeshOp',
    });
    await handleRrcMecpInbound({
      messageId: 'm-padded-nick',
      body: 'MECP/0/M01',
      room: '#emcomm',
      hubDestHash: HUB,
      senderHash: '',
      nickname: ' MeshOp',
      localIdentityHash: '11112222333344445555666677778888',
      localNickname: 'MeshOp',
    });
    expect(sendMecpRebroadcastOnProtocol).toHaveBeenCalledTimes(2);
    expect(upsertFromMecpMock).toHaveBeenCalledTimes(2);
  });

  it('does not treat a different hash as own just because the nickname matches', async () => {
    await handleRrcMecpInbound({
      messageId: 'm-spoof-nick',
      body: 'MECP/0/M01',
      room: '#emcomm',
      hubDestHash: HUB,
      senderHash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      nickname: 'MeshOp',
      localIdentityHash: '11112222333344445555666677778888',
      localNickname: 'MeshOp',
    });
    expect(sendMecpRebroadcastOnProtocol).toHaveBeenCalled();
    expect(recordMecpAlertMock).toHaveBeenCalledWith('reticulum:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
  });

  it('gives hashless strangers separate throttle buckets', async () => {
    await handleRrcMecpInbound({
      messageId: 'm-ada',
      body: 'MECP/0/M01',
      room: '#emcomm',
      hubDestHash: HUB,
      senderHash: null,
      nickname: 'Ada',
      localIdentityHash: '11112222333344445555666677778888',
      localNickname: 'MeshOp',
    });
    await handleRrcMecpInbound({
      messageId: 'm-bob',
      body: 'MECP/0/M01',
      room: '#emcomm',
      hubDestHash: HUB,
      senderHash: null,
      nickname: 'Bob',
      localIdentityHash: '11112222333344445555666677778888',
      localNickname: 'MeshOp',
    });
    await handleRrcMecpInbound({
      messageId: 'm-anon-1',
      body: 'MECP/0/M01',
      room: '#emcomm',
      hubDestHash: HUB,
      senderHash: null,
      nickname: null,
      localIdentityHash: '11112222333344445555666677778888',
      localNickname: 'MeshOp',
    });
    await handleRrcMecpInbound({
      messageId: 'm-anon-2',
      body: 'MECP/0/M01',
      room: '#emcomm',
      hubDestHash: HUB,
      senderHash: '  ',
      nickname: '  ',
      localIdentityHash: '11112222333344445555666677778888',
      localNickname: 'MeshOp',
    });
    expect(recordMecpAlertMock.mock.calls.map((call) => call[0])).toEqual([
      'reticulum:nick:ada',
      'reticulum:nick:bob',
      'reticulum:anon:m-anon-1',
      'reticulum:anon:m-anon-2',
    ]);
    expect(upsertFromMecpMock).toHaveBeenCalledTimes(4);
  });

  it('audits drills without rebroadcast or throttle', async () => {
    await handleRrcMecpInbound({
      messageId: 'm-drill',
      body: 'MECP/0/D01',
      room: '#emcomm',
      hubDestHash: HUB,
      senderHash: 'aabbccddeeff0011aabbccddeeff0011',
      nickname: 'Ada',
      localIdentityHash: '11112222333344445555666677778888',
    });
    expect(recordMecpAlertMock).not.toHaveBeenCalled();
    expect(upsertFromMecpMock).toHaveBeenCalled();
    expect(window.electronAPI.mecp.appendReceived).toHaveBeenCalledWith(
      expect.objectContaining({
        drill: true,
        direction: 'received',
        messageId: 'm-drill',
      }),
    );
    expect(sendMecpRebroadcastOnProtocol).not.toHaveBeenCalled();
  });

  it('enforces full blockStore (S18) on RRC MECP: audits blocked:true without siren, incident, or rebroadcast', async () => {
    const spamHash = 'deadbeef00112233deadbeef00112233';
    useBlockStore.setState({
      byProtocol: {
        reticulum: {
          identityId: 'rt-1',
          hashes: new Set([spamHash]),
          entries: [{ hash: spamHash, createdAt: 1 }],
          loaded: true,
        },
      },
    });
    await handleRrcMecpInbound({
      messageId: 'm-full-blocked',
      body: 'MECP/0/M01',
      room: '#emcomm',
      hubDestHash: HUB,
      senderHash: spamHash,
      nickname: 'Spammer',
      localIdentityHash: '11112222333344445555666677778888',
    });
    expect(triggerMecpAlert).not.toHaveBeenCalled();
    expect(upsertFromMecpMock).not.toHaveBeenCalled();
    expect(recordMecpAlertMock).not.toHaveBeenCalled();
    expect(sendMecpRebroadcastOnProtocol).not.toHaveBeenCalled();
    expect(window.electronAPI.mecp.appendReceived).toHaveBeenCalledWith(
      expect.objectContaining({
        messageId: 'm-full-blocked',
        blocked: true,
      }),
    );
  });

  it('enforces LXMF destination mecpBlockStore and blockStore keys against distinct RRC identity_hash (S18)', async () => {
    const rrcIdentityHash = 'cafebabe00112233cafebabe00112233';
    const lxmfDestHash = 'feedface44556677feedface44556677';
    useReticulumIdentityActivityStore.setState({
      byDestination: new Map([
        [
          lxmfDestHash,
          [
            {
              destination_hash: lxmfDestHash,
              identity_hash: rrcIdentityHash,
              aspect: 'lxmf.delivery',
              hops: 1,
              last_seen: 2000,
              display_name: 'Spammer',
            },
          ],
        ],
      ]),
    });
    useMecpBlockStore.getState().block('reticulum', lxmfDestHash, 'Spammer');
    await handleRrcMecpInbound({
      messageId: 'm-lxmf-blocked',
      body: 'MECP/0/M01',
      room: '#emcomm',
      hubDestHash: HUB,
      senderHash: rrcIdentityHash,
      nickname: 'Spammer',
      localIdentityHash: '11112222333344445555666677778888',
    });
    expect(triggerMecpAlert).not.toHaveBeenCalled();
    expect(upsertFromMecpMock).not.toHaveBeenCalled();
    expect(sendMecpRebroadcastOnProtocol).not.toHaveBeenCalled();
    expect(window.electronAPI.mecp.appendReceived).toHaveBeenCalledWith(
      expect.objectContaining({
        messageId: 'm-lxmf-blocked',
        blocked: true,
      }),
    );

    // Also enforce general blockStore LXMF destination block on RRC identity_hash.
    useMecpBlockStore.setState({ blocked: {} });
    useBlockStore.setState({
      byProtocol: {
        reticulum: {
          identityId: 'rt-1',
          hashes: new Set([lxmfDestHash]),
          entries: [{ hash: lxmfDestHash, createdAt: 1 }],
          loaded: true,
        },
      },
    });
    await handleRrcMecpInbound({
      messageId: 'm-lxmf-general-blocked',
      body: 'MECP/0/M01',
      room: '#emcomm',
      hubDestHash: HUB,
      senderHash: rrcIdentityHash,
      nickname: 'Spammer',
      localIdentityHash: '11112222333344445555666677778888',
    });
    expect(triggerMecpAlert).not.toHaveBeenCalled();
    expect(window.electronAPI.mecp.appendReceived).toHaveBeenCalledWith(
      expect.objectContaining({
        messageId: 'm-lxmf-general-blocked',
        blocked: true,
      }),
    );
  });
});
