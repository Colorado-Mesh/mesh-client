import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { LocalApiStatus } from '@/shared/hobbyistGapsContracts';

import { meshcomProtocol } from '../lib/protocols/MeshComProtocol';
import { meshcoreProtocol } from '../lib/protocols/MeshCoreProtocol';
import { meshtasticProtocol } from '../lib/protocols/MeshtasticProtocol';
import { reticulumProtocol } from '../lib/protocols/ReticulumProtocol';
import { setConnection, useConnectionStore } from '../stores/connectionStore';
import { addIdentity, useIdentityStore } from '../stores/identityStore';
import {
  addMessage,
  deleteMessage,
  renameMessageId,
  updateMessageStatus,
  useMessageStore,
} from '../stores/messageStore';
import { upsertNodeRecordsForIdentity, useNodeStore } from '../stores/nodeStore';
import { useLocalApiEvents } from './useLocalApiEvents';

const LISTENING: LocalApiStatus = {
  enabled: true,
  authEnabled: false,
  credentialsConfigured: false,
  listening: true,
  host: '127.0.0.1',
  port: 18765,
  userId: null,
};
const OFF: LocalApiStatus = { ...LISTENING, enabled: false, listening: false };

function addTestIdentities(): void {
  addIdentity({
    id: 'id-mt',
    protocol: meshtasticProtocol,
    signature: 'mt',
    transports: [],
    displayName: 'Home',
    selfNodeNum: 11,
    createdAt: 1,
    lastSeenAt: 1,
  });
  addIdentity({
    id: 'id-mc',
    protocol: meshcoreProtocol,
    signature: 'mc',
    transports: [],
    displayName: 'MeshCore',
    createdAt: 2,
    lastSeenAt: 2,
  });
  setConnection('id-mt', {
    status: 'connected',
    mqttStatus: 'disconnected',
    connectionType: 'ble',
    reconnectAttempt: 0,
  });
  setConnection('id-mc', {
    status: 'configured',
    mqttStatus: 'connected',
    connectionType: 'tcp',
    reconnectAttempt: 0,
  });
  addIdentity({
    id: 'id-cm',
    protocol: meshcomProtocol,
    signature: 'cm',
    transports: [],
    displayName: 'MeshCom',
    createdAt: 3,
    lastSeenAt: 3,
  });
  addIdentity({
    id: 'id-rn',
    protocol: reticulumProtocol,
    signature: 'rn',
    transports: [],
    displayName: 'Reticulum',
    createdAt: 4,
    lastSeenAt: 4,
  });
  setConnection('id-cm', {
    status: 'configured',
    mqttStatus: 'connected',
    connectionType: 'tcp',
    reconnectAttempt: 0,
  });
  setConnection('id-rn', {
    status: 'configured',
    mqttStatus: 'disconnected',
    connectionType: 'tcp',
    reconnectAttempt: 0,
  });
}

function flatEvents(): Record<string, unknown>[] {
  return vi
    .mocked(window.electronAPI.localApi.publishEvents)
    .mock.calls.flatMap((call) => call[0] as unknown[]) as Record<string, unknown>[];
}

describe('useLocalApiEvents', () => {
  beforeEach(() => {
    vi.mocked(window.electronAPI.localApi.getStatus).mockReset();
    vi.mocked(window.electronAPI.localApi.getStatus).mockResolvedValue(LISTENING);
    vi.mocked(window.electronAPI.localApi.onStatus).mockReset();
    vi.mocked(window.electronAPI.localApi.onStatus).mockReturnValue(() => {});
    vi.mocked(window.electronAPI.localApi.publishEvents).mockClear();
    vi.mocked(window.electronAPI.localApi.reportIdentities).mockClear();
    useIdentityStore.setState({ identities: {}, activeIdentityId: null });
    useConnectionStore.setState({ connections: {} });
    useMessageStore.setState({ messages: {}, orderedMessageIds: {} });
    useNodeStore.setState({ nodes: {}, traceRoutes: {}, waypoints: {}, neighborInfo: {} });
    addTestIdentities();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('reports the identity directory while listening and skips work while off', async () => {
    const { unmount } = renderHook(() => {
      useLocalApiEvents('id-mt');
    });
    await vi.waitFor(() => {
      expect(window.electronAPI.localApi.reportIdentities).toHaveBeenCalled();
    });
    const reported = vi.mocked(window.electronAPI.localApi.reportIdentities).mock.calls.at(-1)?.[0];
    expect(reported).toEqual([
      {
        identityId: 'id-cm',
        protocol: 'meshcom',
        displayName: 'MeshCom',
        selfNodeNum: null,
        focused: false,
        connection: { status: 'configured', mqttStatus: 'connected', connectionType: 'tcp' },
      },
      {
        identityId: 'id-mc',
        protocol: 'meshcore',
        displayName: 'MeshCore',
        selfNodeNum: null,
        focused: false,
        connection: { status: 'configured', mqttStatus: 'connected', connectionType: 'tcp' },
      },
      {
        identityId: 'id-mt',
        protocol: 'meshtastic',
        displayName: 'Home',
        selfNodeNum: 11,
        focused: true,
        connection: { status: 'connected', mqttStatus: 'disconnected', connectionType: 'ble' },
      },
      {
        identityId: 'id-rn',
        protocol: 'reticulum',
        displayName: 'Reticulum',
        selfNodeNum: null,
        focused: false,
        connection: { status: 'configured', mqttStatus: 'disconnected', connectionType: 'tcp' },
      },
    ]);
    unmount();

    vi.mocked(window.electronAPI.localApi.getStatus).mockResolvedValue(OFF);
    vi.mocked(window.electronAPI.localApi.publishEvents).mockClear();
    renderHook(() => {
      useLocalApiEvents('id-mt');
    });
    await Promise.resolve();
    addMessage('id-mt', {
      id: 'm1',
      from: 1,
      senderName: 'Peer',
      to: 0xffffffff,
      payload: 'hello',
      channelIndex: 0,
      timestamp: 1000,
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(window.electronAPI.localApi.publishEvents).not.toHaveBeenCalled();
  });

  it('publishes message add, update, delete, and rename lifecycle events', async () => {
    renderHook(() => {
      useLocalApiEvents('id-mt');
    });
    await vi.waitFor(() => {
      expect(window.electronAPI.localApi.reportIdentities).toHaveBeenCalled();
    });
    const record = {
      id: 'm1',
      from: 7,
      senderName: 'Peer',
      to: 0xffffffff,
      payload: 'hello',
      channelIndex: 0,
      timestamp: 1000,
    };
    addMessage('id-mt', record);
    updateMessageStatus('id-mt', 'm1', 'acked');
    deleteMessage('id-mt', 'm1');
    await vi.waitFor(() => {
      expect(flatEvents().length).toBe(3);
    });
    const events = flatEvents();
    expect(events.map((e) => e.event)).toEqual([
      'message.added',
      'message.updated',
      'message.deleted',
    ]);
    expect(events[0]).toMatchObject({
      identityId: 'id-mt',
      protocol: 'meshtastic',
      data: { messageId: 'm1', payload: 'hello', senderId: 7 },
    });
    expect(events[1]).toMatchObject({ data: { messageId: 'm1', status: 'acked' } });
    expect(events[2]).toMatchObject({ data: { messageId: 'm1' } });
  });

  it('coalesces node updates and publishes connection changes', async () => {
    renderHook(() => {
      useLocalApiEvents('id-mc');
    });
    await vi.waitFor(() => {
      expect(window.electronAPI.localApi.reportIdentities).toHaveBeenCalled();
    });
    upsertNodeRecordsForIdentity('id-mc', [{ nodeId: 42, longName: 'Relay', lastHeardAt: 10 }]);
    setConnection('id-mc', { status: 'connected', connectionLoss: true });
    await vi.waitFor(
      () => {
        const events = flatEvents();
        expect(events.some((e) => e.event === 'node.updated')).toBe(true);
        expect(events.some((e) => e.event === 'connection.updated')).toBe(true);
        expect(events.some((e) => e.event === 'identities.changed')).toBe(true);
      },
      { timeout: 1500 },
    );
    const nodeEvent = flatEvents().find((e) => e.event === 'node.updated');
    expect(nodeEvent).toMatchObject({
      identityId: 'id-mc',
      protocol: 'meshcore',
      data: { nodeId: 42, longName: 'Relay' },
    });
    const connectionEvent = flatEvents().find((e) => e.event === 'connection.updated');
    expect(connectionEvent).toMatchObject({
      identityId: 'id-mc',
      data: { status: 'connected', connectionLoss: true },
    });
  });

  it('emits focus.changed when the focused identity switches', async () => {
    const { rerender } = renderHook(
      ({ id }) => {
        useLocalApiEvents(id);
      },
      {
        initialProps: { id: 'id-mt' },
      },
    );
    await vi.waitFor(() => {
      expect(window.electronAPI.localApi.reportIdentities).toHaveBeenCalled();
    });
    rerender({ id: 'id-mc' });
    await vi.waitFor(() => {
      expect(flatEvents().some((e) => e.event === 'focus.changed')).toBe(true);
    });
    const event = flatEvents().find((e) => e.event === 'focus.changed');
    expect(event).toMatchObject({
      identityId: 'id-mc',
      protocol: 'meshcore',
      data: { identityId: 'id-mc', protocol: 'meshcore' },
    });
  });

  it('keeps queued message events and node diffs across a focus change', async () => {
    const { rerender } = renderHook(
      ({ id }) => {
        useLocalApiEvents(id);
      },
      { initialProps: { id: 'id-mt' } },
    );
    await vi.waitFor(() => {
      expect(window.electronAPI.localApi.reportIdentities).toHaveBeenCalled();
    });
    addMessage('id-mt', {
      id: 'focus-race-message',
      from: 1,
      senderName: 'Peer',
      to: 0xffffffff,
      payload: 'queued',
      channelIndex: 0,
      timestamp: 1000,
    });
    upsertNodeRecordsForIdentity('id-mc', [
      { nodeId: 77, longName: 'Before focus', lastHeardAt: 10 },
    ]);
    rerender({ id: 'id-mc' });
    await vi.waitFor(
      () => {
        const events = flatEvents();
        expect(events.some((e) => e.event === 'message.added')).toBe(true);
        expect(
          events.some(
            (e) => e.event === 'node.updated' && (e.data as { nodeId?: number }).nodeId === 77,
          ),
        ).toBe(true);
      },
      { timeout: 1500 },
    );
  });

  it.each([
    ['id-mt', 'meshtastic'],
    ['id-mc', 'meshcore'],
    ['id-cm', 'meshcom'],
    ['id-rn', 'reticulum'],
  ] as const)('publishes message events for %s (%s)', async (identityId, protocol) => {
    renderHook(() => {
      useLocalApiEvents('id-mt');
    });
    await vi.waitFor(() => {
      expect(window.electronAPI.localApi.reportIdentities).toHaveBeenCalled();
    });
    addMessage(identityId, {
      id: `msg-${identityId}`,
      from: 3,
      senderName: 'Peer',
      to: 0xffffffff,
      payload: `hello ${protocol}`,
      channelIndex: 0,
      timestamp: 1000,
    });
    await vi.waitFor(() => {
      expect(flatEvents().some((e) => e.event === 'message.added')).toBe(true);
    });
    const event = flatEvents().find((e) => e.event === 'message.added');
    expect(event).toMatchObject({
      event: 'message.added',
      identityId,
      protocol,
      data: { messageId: `msg-${identityId}`, payload: `hello ${protocol}` },
    });
  });

  it('links a renamed message id to its replacement event', async () => {
    renderHook(() => {
      useLocalApiEvents('id-mt');
    });
    await vi.waitFor(() => {
      expect(window.electronAPI.localApi.reportIdentities).toHaveBeenCalled();
    });
    addMessage('id-mt', {
      id: 'temp-id',
      from: 1,
      senderName: 'Peer',
      to: 0xffffffff,
      payload: 'rename me',
      channelIndex: 0,
      timestamp: 1000,
    });
    renameMessageId('id-mt', 'temp-id', 'wire-id');
    await vi.waitFor(() => {
      expect(flatEvents().length).toBeGreaterThanOrEqual(3);
    });
    const events = flatEvents();
    expect(
      events.some(
        (e) =>
          e.event === 'message.deleted' &&
          (e.data as { messageId?: string }).messageId === 'temp-id',
      ),
    ).toBe(true);
    const replacement = events.find(
      (e) =>
        e.event === 'message.added' && (e.data as { messageId?: string }).messageId === 'wire-id',
    );
    expect(replacement).toMatchObject({
      event: 'message.added',
      data: { messageId: 'wire-id', replacesMessageId: 'temp-id' },
    });
  });
});
