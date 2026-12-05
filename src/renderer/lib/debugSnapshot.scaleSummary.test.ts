// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useIdentityStore } from '../stores/identityStore';
import { useMessageStore } from '../stores/messageStore';
import { useNodeStore } from '../stores/nodeStore';
import { NODES_PANEL_INDEX } from './appTabMappings';
import {
  analyzeDebugSnapshot,
  buildDebugSnapshotAsync,
  buildDebugSnapshotScaleSummary,
  type DebugSnapshot,
} from './debugSnapshot';
import { setDebugSnapshotUiContext } from './debugSnapshotUiContext';
import {
  OFFLINE_MESHCORE_IDENTITY_ID,
  OFFLINE_RETICULUM_IDENTITY_ID,
} from './offlineProtocolIdentities';
import { MEGA_MESH_NODE_THRESHOLD } from './sessionMemoryCaps';

function emptyProtocolBucket(id: string): DebugSnapshot['meshcore'] {
  return {
    hydrationSlotId: id,
    connectIdentityId: id,
    uiStoreIdentityId: id,
    identitySplit: false,
    identityCount: 1,
    primaryTransportStatuses: [],
    sessionState: 'empty',
    liveSession: false,
    rfTransportConnected: false,
    mqttConnected: false,
    hydrationSlotIsLiveSession: false,
    hydrationSlotMessageCount: 0,
    connectMessageCount: 0,
    uiStoreMessageCount: 0,
    hydrationSlotNodeCount: 0,
    connectNodeCount: 0,
    uiStoreNodeCount: 0,
    hydrationSlotNewestMessageTs: null,
    connectNewestMessageTs: null,
    uiStoreNewestMessageTs: null,
    lastReadWatermarkCount: 0,
    lastReadByViewKey: {},
    lastReadSanitizedFlag: null,
    channelLastReadTriage: [],
    connection: null,
  };
}

function minimalAnalyzeBase(): Omit<DebugSnapshot, 'warnings'> {
  return {
    capturedAt: '',
    legend: '',
    sessionSummary: {} as DebugSnapshot['sessionSummary'],
    activeTab: {} as DebugSnapshot['activeTab'],
    storedProtocol: 'meshtastic',
    windowHidden: false,
    ui: {
      activePanelIndex: 0,
      chatTabVisited: false,
      chatPanelFrozen: false,
      frozenMessageCount: null,
      liveResolvedMessageCount: 0,
      activeProtocol: 'meshtastic',
      appLocale: 'en',
      storedLocaleValid: true,
      waitingMessagesSilentDrainActive: false,
      waitingMessagesDrainDeferred: false,
    },
    meshtastic: {
      ...emptyProtocolBucket('mt'),
      channelPills: [],
      channelConfigsSummary: [],
      mqttChannelKeyEntryCount: null,
      mqttChannelNameToIndex: null,
    },
    meshcore: emptyProtocolBucket('mc'),
    meshcom: emptyProtocolBucket('meshcom'),
    meshcoreRadio: {
      radioFreq: null,
      radioBw: null,
      radioSf: null,
      radioCr: null,
      txPower: null,
      manualAddContacts: null,
      firmwareVersion: null,
      pathHashMode: null,
      radioContactCount: null,
      radioMaxContacts: 350,
      floodScopeRadioDefault: '',
      floodScopeOverrides: {},
    },
    reticulum: {
      bucket: emptyProtocolBucket(OFFLINE_RETICULUM_IDENTITY_ID),
      sidecar: { running: false, port: 0, pid: null },
      stack: null,
      diagnosticRows: [],
      fetchErrors: {},
    },
  };
}

describe('buildDebugSnapshotScaleSummary', () => {
  beforeEach(() => {
    useIdentityStore.setState({
      identities: {
        [OFFLINE_MESHCORE_IDENTITY_ID]: {
          id: OFFLINE_MESHCORE_IDENTITY_ID,
          protocol: { type: 'meshcore' },
          signature: 'mc',
          transports: [],
        },
        [OFFLINE_RETICULUM_IDENTITY_ID]: {
          id: OFFLINE_RETICULUM_IDENTITY_ID,
          protocol: { type: 'reticulum' },
          signature: 'rt',
          transports: [],
        },
      } as never,
      activeIdentityId: null,
    });
    useNodeStore.setState({
      nodes: {
        [OFFLINE_MESHCORE_IDENTITY_ID]: { 1: { nodeId: 1, longName: 'A', shortName: 'A' } },
        [OFFLINE_RETICULUM_IDENTITY_ID]: { 2: { nodeId: 2, longName: 'B', shortName: 'B' } },
      },
    });
    useMessageStore.setState({
      messages: {
        [OFFLINE_MESHCORE_IDENTITY_ID]: {
          m1: {
            id: 'm1',
            from: 1,
            to: 0,
            payload: 'hi',
            channelIndex: 0,
            timestamp: 1,
            receivedAt: 1,
          },
        },
      },
    });
    setDebugSnapshotUiContext({
      activePanelIndex: NODES_PANEL_INDEX,
      activeProtocol: 'meshcore',
      mapMarkersRendered: 0,
      virtualizingNodeList: true,
    });
  });

  it('returns export shape with store counts and ui scale hints', () => {
    const nodes: Record<number, { nodeId: number; longName: string; shortName: string }> = {};
    for (let i = 0; i < 101; i++) {
      nodes[i] = { nodeId: i, longName: `N${i}`, shortName: 'N' };
    }
    useNodeStore.setState({
      nodes: {
        [OFFLINE_MESHCORE_IDENTITY_ID]: nodes,
        [OFFLINE_RETICULUM_IDENTITY_ID]: { 2: { nodeId: 2, longName: 'B', shortName: 'B' } },
      },
    });

    const summary = buildDebugSnapshotScaleSummary();
    expect(summary).toEqual({
      nodesInMemory: 101,
      peersInMemory: 1,
      messagesInMemory: 1,
      mapMarkersRendered: 0,
      memoryProfile: 'default',
      virtualizingNodeList: true,
    });
  });
});

describe('buildDebugSnapshotAsync scaleSummary', () => {
  it('includes scaleSummary on async export', async () => {
    const countNodes = vi.fn().mockResolvedValue(12_345);
    vi.spyOn(window.electronAPI.db, 'countNodes').mockImplementation(countNodes);
    const snap = await buildDebugSnapshotAsync();
    expect(countNodes).toHaveBeenCalled();
    expect(snap.scaleSummary).toMatchObject({
      nodesInMemory: expect.any(Number),
      nodesInDb: 12_345,
      peersInMemory: expect.any(Number),
      messagesInMemory: expect.any(Number),
      mapMarkersRendered: expect.any(Number),
      memoryProfile: expect.stringMatching(/^(default|constrained)$/),
    });
  });
});

describe('analyzeDebugSnapshot megaMeshScale', () => {
  it('warns when node count exceeds mega threshold and long tasks exist', () => {
    const base = minimalAnalyzeBase();
    const scaleSummary = {
      nodesInMemory: MEGA_MESH_NODE_THRESHOLD + 1,
      peersInMemory: 0,
      messagesInMemory: 0,
      mapMarkersRendered: 0,
      memoryProfile: 'default' as const,
    };
    const warnings = analyzeDebugSnapshot(base, {
      scaleSummary,
      rendererTimings: {
        resolutionLabel: 'fine',
        crossOriginIsolated: true,
        samples: [{ name: 'longTask', durationMs: 250, at: 1 }],
        enabled: true,
      },
    });
    expect(warnings.some((w) => w.code === 'megaMeshScale')).toBe(true);
  });

  it('does not warn without long tasks', () => {
    const base = minimalAnalyzeBase();
    const warnings = analyzeDebugSnapshot(base, {
      scaleSummary: {
        nodesInMemory: MEGA_MESH_NODE_THRESHOLD + 1,
        peersInMemory: 0,
        messagesInMemory: 0,
        mapMarkersRendered: 0,
        memoryProfile: 'default',
      },
      rendererTimings: {
        resolutionLabel: 'fine',
        crossOriginIsolated: true,
        samples: [{ name: 'hydrate:meshtastic', durationMs: 10, at: 1 }],
        enabled: true,
      },
    });
    expect(warnings.some((w) => w.code === 'megaMeshScale')).toBe(false);
  });
});
