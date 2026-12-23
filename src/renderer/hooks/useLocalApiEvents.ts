import { useEffect, useRef } from 'react';

import type {
  LocalApiFocus,
  LocalApiIdentityDescriptor,
  LocalApiRendererEvent,
  LocalApiStatus,
} from '@/shared/hobbyistGapsContracts';
import { isMeshProtocol, type MeshProtocol } from '@/shared/meshProtocol';

import {
  buildLocalApiIdentityDescriptors,
  sameLocalApiConnectionEventData,
  serializedLocalApiIdentities,
  toLocalApiConnectionEventData,
  toLocalApiMessageEventData,
  toLocalApiNodeEventData,
} from '../lib/localApiEventMappers';
import type { IdentityId } from '../lib/types';
import { type ConnectionRecord, useConnectionStore } from '../stores/connectionStore';
import { useIdentityStore } from '../stores/identityStore';
import { subscribeMessageStoreEvents, useMessageStore } from '../stores/messageStore';
import { type NodeRecord, useNodeStore } from '../stores/nodeStore';

const NODE_DIFF_COALESCE_MS = 200;
const MAX_PENDING_EVENTS = 500;
const FLUSH_BATCH_SIZE = 50;

function protocolOfIdentity(identityId: IdentityId): MeshProtocol | null {
  const type = useIdentityStore.getState().identities[identityId]?.protocol.type;
  return type && isMeshProtocol(type) ? type : null;
}

function currentFocus(focusedIdentityId: IdentityId | null): LocalApiFocus | null {
  if (!focusedIdentityId) return null;
  const protocol = protocolOfIdentity(focusedIdentityId);
  if (!protocol) return null;
  return { identityId: focusedIdentityId, protocol };
}

function sameFocus(a: LocalApiFocus | null, b: LocalApiFocus | null): boolean {
  return a?.identityId === b?.identityId && a?.protocol === b?.protocol;
}

function snapshotNodes(): Record<IdentityId, Record<number, NodeRecord>> {
  return useNodeStore.getState().nodes;
}

function snapshotConnections(): Record<IdentityId, ConnectionRecord> {
  return useConnectionStore.getState().connections;
}

interface LocalApiEventsControls {
  setFocus: (focusedIdentityId: IdentityId | null) => void;
}

/**
 * Publishes renderer-side live domain events to the Local API WebSocket stream and reports the
 * identity directory. Work is skipped while the listener is off; node updates are coalesced and
 * batches are bounded so a busy MQTT feed cannot block the UI or grow memory without limit.
 * Focus changes only emit `focus.changed` and refresh the directory; subscriptions, pending
 * events, and node-diff baselines stay alive across focus switches.
 */
export function useLocalApiEvents(focusedIdentityId: IdentityId | null): void {
  const focusedIdRef = useRef<IdentityId | null>(focusedIdentityId);
  const controlsRef = useRef<LocalApiEventsControls | null>(null);

  useEffect(() => {
    let disposed = false;
    let listening = false;
    let pending: LocalApiRendererEvent[] = [];
    let flushTimer: ReturnType<typeof setTimeout> | null = null;
    let nodeTimer: ReturnType<typeof setTimeout> | null = null;
    let identitiesReported = false;
    let lastIdentitiesJson = '';
    let lastNodes: Record<IdentityId, Record<number, NodeRecord>> = snapshotNodes();
    let lastConnections: Record<IdentityId, ConnectionRecord> = snapshotConnections();
    const lastProtocols = new Map<IdentityId, MeshProtocol>();
    let lastFocus = currentFocus(focusedIdRef.current);

    const flush = (): void => {
      if (flushTimer != null) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
      if (!listening || pending.length === 0) {
        pending = [];
        return;
      }
      const batch = pending.splice(0, pending.length);
      for (let i = 0; i < batch.length; i += FLUSH_BATCH_SIZE) {
        try {
          window.electronAPI.localApi.publishEvents(batch.slice(i, i + FLUSH_BATCH_SIZE));
        } catch {
          // catch-no-log-ok IPC bridge unavailable during teardown; drop the batch
        }
      }
    };

    const publish = (event: LocalApiRendererEvent): void => {
      if (!listening || disposed) return;
      pending.push(event);
      if (pending.length >= MAX_PENDING_EVENTS) {
        // Drain before more updates arrive; dropping here would make a connected subscriber's
        // sequence numbers look continuous while it missed state.
        flush();
        return;
      }
      flushTimer ??= setTimeout(flush, 0);
    };

    const publishFocusChange = (next: LocalApiFocus | null): void => {
      publish({
        event: 'focus.changed',
        identityId: next?.identityId ?? null,
        protocol: next?.protocol ?? null,
        data: { identityId: next?.identityId ?? null, protocol: next?.protocol ?? null },
      });
    };

    const syncIdentities = (force: boolean): void => {
      const descriptors: LocalApiIdentityDescriptor[] = buildLocalApiIdentityDescriptors(
        useIdentityStore.getState().identities,
        useConnectionStore.getState().connections,
        focusedIdRef.current,
      );
      const json = serializedLocalApiIdentities(descriptors);
      if (!force && json === lastIdentitiesJson) return;
      const changed = identitiesReported && json !== lastIdentitiesJson;
      lastIdentitiesJson = json;
      identitiesReported = true;
      window.electronAPI.localApi.reportIdentities(descriptors);
      if (changed && listening) {
        publish({
          event: 'identities.changed',
          identityId: null,
          protocol: null,
          data: { identities: descriptors },
        });
      }
    };

    const announceFocusIfChanged = (): boolean => {
      const next = currentFocus(focusedIdRef.current);
      if (sameFocus(lastFocus, next)) return false;
      lastFocus = next;
      syncIdentities(false);
      if (listening) publishFocusChange(next);
      return true;
    };

    const syncConnectionEvents = (): void => {
      if (!listening) {
        lastConnections = snapshotConnections();
        return;
      }
      const current = snapshotConnections();
      const ids = new Set([...Object.keys(lastConnections), ...Object.keys(current)]);
      for (const id of ids) {
        const prevRecord = lastConnections[id];
        const nextRecord = current[id];
        const prev = prevRecord ? toLocalApiConnectionEventData(prevRecord) : null;
        const next = nextRecord ? toLocalApiConnectionEventData(nextRecord) : null;
        if (sameLocalApiConnectionEventData(prev, next)) continue;
        const protocol = protocolOfIdentity(id) ?? lastProtocols.get(id);
        if (!protocol) continue;
        lastProtocols.set(id, protocol);
        // A removed connection reads as disconnected; keep the documented connection shape.
        const data = next ?? {
          status: 'disconnected',
          mqttStatus: 'disconnected',
          connectionType: null,
          connectionLoss: false,
          reconnectAttempt: 0,
        };
        publish({ event: 'connection.updated', identityId: id, protocol, data });
      }
      lastConnections = current;
    };

    const diffNodes = (): void => {
      nodeTimer = null;
      if (!listening || disposed) return;
      const current = snapshotNodes();
      const identityIds = new Set([
        ...Object.keys(lastNodes),
        ...Object.keys(current),
        ...lastProtocols.keys(),
      ]);
      for (const identityId of identityIds) {
        const protocol = protocolOfIdentity(identityId) ?? lastProtocols.get(identityId) ?? null;
        if (!protocol) continue;
        lastProtocols.set(identityId, protocol);
        const oldBucket = lastNodes[identityId] ?? {};
        const newBucket = current[identityId] ?? {};
        if (oldBucket === newBucket) continue;
        const nodeIds = new Set([...Object.keys(oldBucket), ...Object.keys(newBucket)]);
        for (const idStr of nodeIds) {
          const nodeId = Number(idStr);
          const oldRecord = oldBucket[nodeId];
          const newRecord = newBucket[nodeId];
          if (newRecord && newRecord !== oldRecord) {
            publish({
              event: 'node.updated',
              identityId,
              protocol,
              data: toLocalApiNodeEventData(newRecord),
            });
          } else if (!newRecord && oldRecord) {
            publish({
              event: 'node.deleted',
              identityId,
              protocol,
              data: { nodeId },
            });
          }
        }
      }
      lastNodes = current;
    };

    const scheduleNodeDiff = (): void => {
      if (!listening || nodeTimer != null) return;
      nodeTimer = setTimeout(diffNodes, NODE_DIFF_COALESCE_MS);
    };

    const applyStatus = (status: LocalApiStatus): void => {
      if (disposed) return;
      const wasListening = listening;
      listening = status.listening;
      if (listening && !wasListening) {
        lastNodes = snapshotNodes();
        lastConnections = snapshotConnections();
        syncIdentities(true);
      } else if (!listening && wasListening) {
        if (flushTimer != null) {
          clearTimeout(flushTimer);
          flushTimer = null;
        }
        if (nodeTimer != null) {
          clearTimeout(nodeTimer);
          nodeTimer = null;
        }
        pending = [];
      }
    };

    controlsRef.current = {
      setFocus: (nextFocusedId) => {
        if (disposed) return;
        focusedIdRef.current = nextFocusedId;
        announceFocusIfChanged();
      },
    };

    void window.electronAPI.localApi
      .getStatus()
      .then(applyStatus)
      .catch(() => {
        // catch-no-log-ok listener status unavailable; hook stays idle
      });
    const unsubStatus = window.electronAPI.localApi.onStatus(applyStatus);

    const unsubMessages = subscribeMessageStoreEvents((event) => {
      if (!listening || disposed) return;
      const protocol = protocolOfIdentity(event.identityId);
      if (!protocol) return;
      switch (event.type) {
        case 'added':
          publish({
            event: 'message.added',
            identityId: event.identityId,
            protocol,
            data: toLocalApiMessageEventData(event.record),
          });
          break;
        case 'updated':
          publish({
            event: 'message.updated',
            identityId: event.identityId,
            protocol,
            data: toLocalApiMessageEventData(event.record),
          });
          break;
        case 'deleted':
          publish({
            event: 'message.deleted',
            identityId: event.identityId,
            protocol,
            data: { messageId: event.messageId },
          });
          break;
        case 'renamed': {
          const record = useMessageStore.getState().messages[event.identityId]?.[event.toId];
          publish({
            event: 'message.deleted',
            identityId: event.identityId,
            protocol,
            data: { messageId: event.fromId },
          });
          if (record && !event.droppedIntoAcked) {
            publish({
              event: 'message.added',
              identityId: event.identityId,
              protocol,
              data: toLocalApiMessageEventData(record, event.fromId),
            });
          }
          break;
        }
      }
    });

    const unsubNodes = useNodeStore.subscribe(scheduleNodeDiff);
    const unsubConnections = useConnectionStore.subscribe(() => {
      syncConnectionEvents();
      syncIdentities(false);
    });
    const unsubIdentities = useIdentityStore.subscribe(() => {
      syncIdentities(false);
      announceFocusIfChanged();
    });

    return () => {
      disposed = true;
      controlsRef.current = null;
      if (flushTimer != null) clearTimeout(flushTimer);
      if (nodeTimer != null) clearTimeout(nodeTimer);
      unsubStatus();
      unsubMessages();
      unsubNodes();
      unsubConnections();
      unsubIdentities();
    };
  }, []);

  // Focus changes only notify the long-lived publisher; they must not tear down its queue or
  // node-diff baseline while a WebSocket client stays connected.
  useEffect(() => {
    focusedIdRef.current = focusedIdentityId;
    controlsRef.current?.setFocus(focusedIdentityId);
  }, [focusedIdentityId]);
}
