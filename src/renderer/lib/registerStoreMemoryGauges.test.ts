// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { sanitizeMemoryGauges } from '@/shared/memoryGauges';

import { useDeviceStore } from '../stores/deviceStore';
import { useDiagnosticsStore } from '../stores/diagnosticsStore';
import { useIdentityStore } from '../stores/identityStore';
import { useMessageStore } from '../stores/messageStore';
import { useNodeStore } from '../stores/nodeStore';
import {
  getReticulumIdentityActivityPendingSnapshot,
  useReticulumIdentityActivityStore,
} from '../stores/reticulumIdentityActivityStore';
import {
  getReticulumPacketPendingSnapshot,
  useReticulumPacketStore,
} from '../stores/reticulumPacketStore';
import { useRrcSessionStore } from '../stores/rrcSessionStore';
import { collectMemoryGauges, resetMemoryGaugeProvidersForTests } from './memoryGaugeRegistry';
import {
  getMeshcoreRuntimeMemorySnapshot,
  setMeshcoreRuntimeMemorySnapshot,
} from './meshcoreRuntimeMemoryGauges';
import {
  registerStoreMemoryGauges,
  resetStoreMemoryGaugesRegisteredForTests,
} from './registerStoreMemoryGauges';

describe('registerStoreMemoryGauges', () => {
  beforeEach(() => {
    resetMemoryGaugeProvidersForTests();
    resetStoreMemoryGaugesRegisteredForTests();
  });
  afterEach(() => {
    resetMemoryGaugeProvidersForTests();
    resetStoreMemoryGaugesRegisteredForTests();
    useNodeStore.setState({ nodes: {} });
    useMessageStore.setState({ messages: {}, orderedMessageIds: {} });
    useIdentityStore.setState({ identities: {}, activeIdentityId: null });
    useDeviceStore.setState({ devices: {} });
    useReticulumIdentityActivityStore.setState({ byDestination: new Map() });
    useReticulumPacketStore.setState({ packets: [] });
    setMeshcoreRuntimeMemorySnapshot({ contacts: 0, waitingMessages: 0, pubKeyHexEntries: 0 });
    useRrcSessionStore.getState().clearSession();
  });

  it('exposes count-only pending snapshot getters', () => {
    expect(getReticulumIdentityActivityPendingSnapshot()).toEqual({
      pendingStoreDestinations: 0,
      pendingStoreRows: 0,
      pendingActivityRows: 0,
    });
    expect(getReticulumPacketPendingSnapshot()).toEqual({
      pendingPackets: 0,
      pendingPacketBytes: 0,
    });
    expect(getMeshcoreRuntimeMemorySnapshot()).toEqual({
      contacts: 0,
      waitingMessages: 0,
      pubKeyHexEntries: 0,
    });
  });

  it('reports counts for registered stores and is idempotent', () => {
    registerStoreMemoryGauges();
    registerStoreMemoryGauges();
    useNodeStore.setState({
      nodes: {
        a: { 1: { nodeId: 1 }, 2: { nodeId: 2 } },
        b: { 3: { nodeId: 3 } },
      },
    });
    useReticulumIdentityActivityStore.setState({
      byDestination: new Map([
        ['d1', [{ destination_hash: 'd1', aspect: 'lxmf.delivery', last_seen: 1 }]],
        [
          'd2',
          [
            { destination_hash: 'd2', aspect: 'lxmf.delivery', last_seen: 1 },
            { destination_hash: 'd2', aspect: 'nomadnetwork.node', last_seen: 1 },
          ],
        ],
      ]),
    });
    const hop = new Map([
      [
        7,
        [
          { t: 1, h: 1 },
          { t: 2, h: 2 },
        ],
      ],
    ]);
    useDiagnosticsStore.setState({ hopHistory: hop });
    useRrcSessionStore.setState({
      sessionsByHub: new Map([['h', {} as never]]),
      messages: new Map([['h::room', [{} as never]]]),
      nicksByHub: new Map([['h', [{ hash: 'aa'.repeat(16), nickname: 'Alice' }]]]),
    });

    const gauges = collectMemoryGauges();
    expect(gauges['node.total']).toBe(3);
    expect(gauges['node.maxBucket']).toBe(2);
    expect(gauges['node.identities']).toBe(2);
    expect(gauges['rnsActivity.destinations']).toBe(2);
    expect(gauges['rnsActivity.rows']).toBe(3);
    expect(gauges['diag.hopNodes']).toBe(1);
    expect(gauges['diag.hopPoints']).toBe(2);
    expect(gauges['diag.nodeRedundancy']).toBe(0);
    expect(gauges['diag.rows']).toBe(0);
    expect(gauges['diag.meshcoreHopNodes']).toBe(0);
    expect(gauges['diag.meshcoreTraceNodes']).toBe(0);
    expect(gauges['raw.device']).toBe(0);
    expect(gauges['raw.device.bytes']).toBe(0);
    expect(gauges['node.pathElements']).toBe(0);
    expect(gauges['msg.nestedElements']).toBe(0);
    expect(gauges['rnsActivity.pendingStore']).toBe(0);
    expect(gauges['raw.reticulum.bytes']).toBe(0);
    expect(gauges['meshcore.contacts']).toBe(0);
    expect(gauges['rrc.sessions']).toBe(1);
    expect(gauges['rrc.messageBuckets']).toBe(1);
    expect(gauges['rrc.messageRows']).toBe(1);
    expect(gauges['rrc.nickHubs']).toBe(1);
    expect(gauges['rrc.nicks']).toBe(1);
    expect(gauges['coalesce.nodePending']).toBe(0);
    expect(gauges['coalesce.meshcoreMsgPending']).toBe(0);
    // Main-process IPC persistence uses sanitizeMemoryGauges; every registered gauge must fit.
    expect(sanitizeMemoryGauges(gauges)).toEqual(gauges);
  });

  it('reports payload bytes, nested elements, and per-protocol buckets', () => {
    registerStoreMemoryGauges();
    useIdentityStore.setState({
      identities: {
        mt: { id: 'mt', protocol: { type: 'meshtastic' } } as never,
        mc: { id: 'mc', protocol: { type: 'meshcore' } } as never,
      },
      activeIdentityId: 'mt',
    });
    useNodeStore.setState({
      nodes: {
        mt: {
          1: {
            nodeId: 1,
            path: [1, 2, 3],
            neighbors: [{} as never],
            publicKey: new Uint8Array(4),
          },
        },
        mc: { 2: { nodeId: 2 } },
      },
    });
    useMessageStore.setState({
      messages: {
        mt: {
          m1: {
            payload: 'hello',
            rxPathCallsigns: ['A', 'B'],
            reticulumAttachments: [{} as never],
          } as never,
        },
      },
      orderedMessageIds: { mt: ['m1'] },
    });
    useDeviceStore.setState({
      devices: {
        mt: {
          rawPackets: [{ raw: new Uint8Array([1, 2, 3, 4, 5]) }],
          deviceLogs: [],
        },
      } as never,
    });
    useReticulumPacketStore.setState({
      packets: [{ raw: new Uint8Array([1, 2, 3]) } as never],
    });
    setMeshcoreRuntimeMemorySnapshot({ contacts: 3, waitingMessages: 2, pubKeyHexEntries: 4 });

    const gauges = collectMemoryGauges();
    expect(gauges['node.meshtastic']).toBe(1);
    expect(gauges['node.meshcore']).toBe(1);
    expect(gauges['node.pathElements']).toBe(3);
    expect(gauges['node.neighborElements']).toBe(1);
    expect(gauges['node.publicKeyBytes']).toBe(4);
    expect(gauges['msg.meshtastic']).toBe(1);
    expect(gauges['msg.payloadChars']).toBe(5);
    expect(gauges['msg.nestedElements']).toBe(3);
    expect(gauges['raw.device.bytes']).toBe(5);
    expect(gauges['raw.reticulum.bytes']).toBe(3);
    expect(gauges['meshcore.contacts']).toBe(3);
    expect(gauges['meshcore.waitingMessages']).toBe(2);
    expect(gauges['meshcore.pubKeyHexEntries']).toBe(4);
  });
});
