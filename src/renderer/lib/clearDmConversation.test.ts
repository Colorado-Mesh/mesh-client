/**
 * @vitest-environment jsdom
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  loadPersistedLastReadInitial,
  savePersistedLastRead,
} from '@/renderer/lib/chatPanelProtocolStorage';
import { clearDmConversation } from '@/renderer/lib/clearDmConversation';
import {
  clearMeshcomCallRegistry,
  registerMeshcomCallsign,
} from '@/renderer/lib/meshcom/meshcomCallRegistry';
import { callsignToNodeId } from '@/renderer/lib/meshcom/meshcomCallsign';
import {
  clearReticulumHashRegistry,
  resolveReticulumDestinationHash,
  reticulumHashToNodeId,
} from '@/renderer/lib/reticulum/destHash';
import { reticulumDbRowToMessageRecord } from '@/renderer/lib/storeRecordAdapters';
import type { ChatMessage, MeshNode } from '@/renderer/lib/types';
import {
  resetReticulumIdentityStoreForTests,
  useReticulumIdentityStore,
} from '@/renderer/stores/reticulumIdentityStore';
import {
  OFFLINE_MESHCORE_IDENTITY_ID,
  OFFLINE_MESHTASTIC_IDENTITY_ID,
} from '@/shared/offlineProtocolIdentityIds';

function makeNode(nodeId: number, overrides: Partial<MeshNode> = {}): MeshNode {
  return {
    node_id: nodeId,
    long_name: `Node ${nodeId}`,
    short_name: 'N',
    hw_model: 'TBeam',
    snr: 0,
    battery: 0,
    last_heard: 1000,
    latitude: null,
    longitude: null,
    ...overrides,
  };
}

describe('clearDmConversation', () => {
  const clearMeshtasticDmMessages = vi.fn();
  const clearMeshcoreDmMessages = vi.fn();
  const clearReticulumDmMessages = vi.fn();
  const clearMeshcomDmMessages = vi.fn();
  const getMeshcomDbDegraded = vi.fn();

  beforeEach(() => {
    localStorage.clear();
    clearMeshcomCallRegistry();
    resetReticulumIdentityStoreForTests();
    clearMeshtasticDmMessages.mockReset().mockResolvedValue({ changes: 1 });
    clearMeshcoreDmMessages.mockReset().mockResolvedValue({ changes: 1 });
    clearReticulumDmMessages.mockReset().mockResolvedValue({ changes: 1 });
    clearMeshcomDmMessages.mockReset().mockResolvedValue({ changes: 1 });
    getMeshcomDbDegraded.mockReset().mockResolvedValue({ degraded: false });
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: {
        db: {
          clearMeshtasticDmMessages,
          clearMeshcoreDmMessages,
          clearReticulumDmMessages,
          clearMeshcomDmMessages,
          getMeshcomDbDegraded,
        },
      },
    });
  });

  it('clears a Meshtastic DM, removes only that peer watermark, and refreshes', async () => {
    savePersistedLastRead('meshtastic', { 'dm:200': 5000, 'dm:300': 6000, 'ch:0': 7000 });
    const refreshMessages = vi.fn().mockResolvedValue(undefined);

    await clearDmConversation({
      protocol: 'meshtastic',
      peerNodeId: 200,
      nodes: new Map([[200, makeNode(200)]]),
      messages: [],
      ownNodeIds: new Set([100]),
      refreshMessages,
    });

    expect(window.electronAPI.db.clearMeshtasticDmMessages).toHaveBeenCalledWith(
      OFFLINE_MESHTASTIC_IDENTITY_ID,
      200,
      [100],
    );
    expect(loadPersistedLastReadInitial('meshtastic')).toEqual({ 'dm:300': 6000, 'ch:0': 7000 });
    expect(refreshMessages).toHaveBeenCalledTimes(1);
  });

  it('clears a MeshCore DM, removes only that peer watermark, and refreshes', async () => {
    savePersistedLastRead('meshcore', { 'dm:200': 5000, 'ch:0': 7000 });
    const refreshMessages = vi.fn().mockResolvedValue(undefined);

    await clearDmConversation({
      protocol: 'meshcore',
      peerNodeId: 200,
      nodes: new Map([[200, makeNode(200)]]),
      messages: [],
      ownNodeIds: new Set([100]),
      refreshMessages,
    });

    expect(window.electronAPI.db.clearMeshcoreDmMessages).toHaveBeenCalledWith(
      OFFLINE_MESHCORE_IDENTITY_ID,
      200,
      [100],
    );
    expect(loadPersistedLastReadInitial('meshcore')).toEqual({ 'ch:0': 7000 });
    expect(refreshMessages).toHaveBeenCalledTimes(1);
  });

  it('clears a Reticulum DM by destination hash while excluding own hashes', async () => {
    const selfHash = '11'.repeat(16);
    const peerHash = 'aa'.repeat(16);
    const selfNodeId = reticulumHashToNodeId(selfHash) >>> 0;
    const peerNodeId = reticulumHashToNodeId(peerHash) >>> 0;
    useReticulumIdentityStore.setState({
      identity: {
        configured: true,
        identity_hash: '22'.repeat(16),
        lxmf_hash: selfHash,
        display_name: 'Me',
      },
    });
    savePersistedLastRead('reticulum', { [`dm:${peerNodeId}`]: 9000, 'dm:999': 1000 });
    const refreshMessages = vi.fn().mockResolvedValue(undefined);
    const msg: ChatMessage = {
      sender_id: peerNodeId,
      sender_name: 'Peer',
      payload: 'hi',
      channel: -1,
      timestamp: 1000,
      to: selfNodeId,
      reticulum_sender_hash: peerHash,
    };

    await clearDmConversation({
      protocol: 'reticulum',
      peerNodeId,
      nodes: new Map([
        [peerNodeId, makeNode(peerNodeId, { reticulum_destination_hash: peerHash })],
      ]),
      messages: [msg],
      ownNodeIds: new Set([selfNodeId]),
      reticulumIdentityId: 'rns-id-1',
      refreshMessages,
    });

    expect(window.electronAPI.db.clearReticulumDmMessages).toHaveBeenCalledWith('rns-id-1', [
      peerHash,
    ]);
    expect(loadPersistedLastReadInitial('reticulum')).toEqual({ 'dm:999': 1000 });
    expect(refreshMessages).toHaveBeenCalledTimes(1);
  });

  it('registers an outbound to_hash and refuses to clear a watermark when no peer key exists', async () => {
    clearReticulumHashRegistry();
    const selfHash = '11'.repeat(16);
    const peerHash = 'ab'.repeat(16);
    useReticulumIdentityStore.setState({
      identity: {
        configured: true,
        identity_hash: '22'.repeat(16),
        lxmf_hash: selfHash,
        display_name: 'Me',
      },
    });
    const record = reticulumDbRowToMessageRecord({
      sender_id: selfHash,
      sender_name: 'Me',
      payload: 'outbound only',
      timestamp: 50,
      to_hash: peerHash,
      delivery_status: 'sent',
    });
    expect(resolveReticulumDestinationHash(record.to)).toBe(peerHash);
    expect(resolveReticulumDestinationHash(reticulumHashToNodeId(selfHash))).toBe(selfHash);

    const peerNodeId = record.to;
    savePersistedLastRead('reticulum', { [`dm:${peerNodeId}`]: 40, 'dm:1': 2 });
    const refreshMessages = vi.fn().mockResolvedValue(undefined);
    const msg: ChatMessage = {
      sender_id: reticulumHashToNodeId(selfHash) >>> 0,
      sender_name: 'Me',
      payload: 'outbound only',
      channel: -1,
      timestamp: 50,
      to: peerNodeId,
    };
    await clearDmConversation({
      protocol: 'reticulum',
      peerNodeId,
      nodes: new Map(),
      messages: [msg],
      ownNodeIds: new Set([reticulumHashToNodeId(selfHash) >>> 0]),
      reticulumIdentityId: 'rns-id-1',
      refreshMessages,
    });
    expect(clearReticulumDmMessages).toHaveBeenCalledWith('rns-id-1', [peerHash]);

    clearReticulumHashRegistry();
    savePersistedLastRead('reticulum', { 'dm:424242': 9 });
    await expect(
      clearDmConversation({
        protocol: 'reticulum',
        peerNodeId: 424242,
        nodes: new Map(),
        messages: [],
        ownNodeIds: new Set(),
        reticulumIdentityId: 'rns-id-1',
        refreshMessages,
      }),
    ).rejects.toThrow('No saved identity for this conversation');
    expect(loadPersistedLastReadInitial('reticulum')).toEqual({ 'dm:424242': 9 });
    expect(refreshMessages).toHaveBeenCalledTimes(1);
  });

  it('refuses a MeshCom clear with no callsign and leaves the watermark', async () => {
    savePersistedLastRead('meshcom', { 'dm:7': 3, 'ch:0': 1 });
    const refreshMessages = vi.fn().mockResolvedValue(undefined);
    await expect(
      clearDmConversation({
        protocol: 'meshcom',
        peerNodeId: 7,
        nodes: new Map([[7, makeNode(7, { long_name: 'not a call' })]]),
        messages: [],
        ownNodeIds: new Set(),
        refreshMessages,
      }),
    ).rejects.toThrow('No saved identity for this conversation');
    expect(clearMeshcomDmMessages).not.toHaveBeenCalled();
    expect(loadPersistedLastReadInitial('meshcom')).toEqual({ 'dm:7': 3, 'ch:0': 1 });
    expect(refreshMessages).not.toHaveBeenCalled();
  });

  it('clears a MeshCom DM by resolved callsign and refreshes', async () => {
    const peerNodeId = registerMeshcomCallsign('N4CNR-1') >>> 0;
    expect(peerNodeId).toBe(callsignToNodeId('N4CNR-1') >>> 0);
    savePersistedLastRead('meshcom', { [`dm:${peerNodeId}`]: 5000, 'ch:0': 1000 });
    const refreshMessages = vi.fn().mockResolvedValue(undefined);

    await clearDmConversation({
      protocol: 'meshcom',
      peerNodeId,
      nodes: new Map([[peerNodeId, makeNode(peerNodeId, { long_name: 'N4CNR-1' })]]),
      messages: [],
      ownNodeIds: new Set([callsignToNodeId('K0ABC-1') >>> 0]),
      refreshMessages,
    });

    expect(window.electronAPI.db.clearMeshcomDmMessages).toHaveBeenCalledWith(expect.any(String), [
      'N4CNR-1',
    ]);
    expect(loadPersistedLastReadInitial('meshcom')).toEqual({ 'ch:0': 1000 });
    expect(refreshMessages).toHaveBeenCalledTimes(1);
  });

  it('rejects MeshCom DM clear without touching watermarks or reloading when storage is degraded', async () => {
    const peerNodeId = registerMeshcomCallsign('N4CNR-1') >>> 0;
    getMeshcomDbDegraded.mockResolvedValue({ degraded: true });
    savePersistedLastRead('meshcom', { [`dm:${peerNodeId}`]: 5000, 'ch:0': 1000 });
    const refreshMessages = vi.fn().mockResolvedValue(undefined);

    await expect(
      clearDmConversation({
        protocol: 'meshcom',
        peerNodeId,
        nodes: new Map([[peerNodeId, makeNode(peerNodeId, { long_name: 'N4CNR-1' })]]),
        messages: [],
        ownNodeIds: new Set([callsignToNodeId('K0ABC-1') >>> 0]),
        refreshMessages,
      }),
    ).rejects.toThrow('MeshCom database unavailable');

    expect(clearMeshcomDmMessages).not.toHaveBeenCalled();
    expect(loadPersistedLastReadInitial('meshcom')).toEqual({
      [`dm:${peerNodeId}`]: 5000,
      'ch:0': 1000,
    });
    expect(refreshMessages).not.toHaveBeenCalled();
  });
});
