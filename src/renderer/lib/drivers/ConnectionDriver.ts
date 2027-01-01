import { randomPrefixedId } from '@/shared/randomPrefixedId';

import { removeConnection, setConnection } from '../../stores/connectionStore';
import { clearDeviceIdentity } from '../../stores/deviceStore';
import {
  addIdentity,
  addTransport,
  findIdentityBySignature,
  getIdentity,
  removeIdentity as removeIdentityFromStore,
  removeTransport,
  replaceIdentityProtocol,
  setActiveIdentity,
  updateIdentity,
} from '../../stores/identityStore';
import { clearMessageIdentity } from '../../stores/messageStore';
import { clearNodeIdentity } from '../../stores/nodeStore';
import { errLikeToLogString } from '../errLikeToLogString';
import { flushNodeWrites } from '../ingest/coalescedNodeWrites';
import { mergeOfflineStoreIntoIdentity } from '../mergeOfflineIdentityStore';
import { preferredRfIdentityIdForActiveMeshProfile } from '../meshProfiles/meshProfileHistoryIdentity';
import { tryReuseOfflineProtocolIdentity } from '../offlineProtocolIdentities';
import { meshtasticProtocol } from '../protocols/MeshtasticProtocol';
import type { DiscoveryInfo, Protocol } from '../protocols/Protocol';
import { getProtocolForType } from '../protocols/protocolRegistry';
import {
  isSerialClaimPeerReleaseActive,
  registerReplacedLinkCloser,
} from '../serialClaimPeerRelease';
import {
  getSerialOpenHold,
  releasePublishedSerialOpenHold,
  releasePublishedSerialOpenHoldIfMatch,
  startSerialPortUse,
} from '../serialPortClaim';
import type {
  ConnectionType,
  IdentityId,
  MeshProtocol,
  TransportParams,
  TransportRef,
  TransportType,
} from '../types';
import { packetRouter } from './PacketRouter';

/** Result of {@link ConnectionDriver.connect} — identity plus the slot created for this open. */
export interface ConnectionDriverConnectResult {
  identityId: IdentityId;
  transportId: string;
}

interface TransportSlot {
  transportId: string;
  identityId: IdentityId;
  protocol: Protocol;
  handle: unknown;
  type: TransportType;
  params: TransportParams;
  teardown: () => void;
  lastDataAt: number;
  /** The port this link was opened on. Null when unknown, and for other kinds of links. */
  serialPort: SerialPort | null;
}

/** The close of one link, waiting for its turn. */
interface QueuedClose {
  transportId: string;
  /** Null when unknown. */
  port: SerialPort | null;
  /** Closes the link the first time it is called. Later calls get the result of that. */
  run: () => Promise<unknown>;
}

/**
 * Ceiling on cached identity-signature aliases. Each connect registers at most
 * two (provisional transport key + resolved node key), so this holds hundreds
 * of distinct devices before the oldest disconnected aliases are dropped.
 */
const MAX_TRANSPORT_KEY_ALIASES = 512;

function transportTypeToConnectionType(type: TransportType): ConnectionType | null {
  switch (type) {
    case 'ble':
    case 'serial':
    case 'http':
    case 'tcp':
    case 'udp':
      return type;
    default:
      return null;
  }
}

/**
 * Generic connection lifecycle owner. Holds the SDK handle registry, wires
 * protocol events into PacketRouter, and resolves identity signatures so that
 * reconnecting a previously-seen device reuses its existing store slices.
 *
 * Watchdog and reconnect-with-backoff remain in protocol runtimes
 * (`useMeshtasticRuntime` / `useMeshcoreRuntime`); this driver owns connect/
 * disconnect serialization and slot registry only. MQTT status mirroring into
 * `connectionStore` is updated from runtime MQTT IPC handlers via
 * `mirrorMqttStatusForProtocol` until MQTT moves fully into drivers (see AGENTS.md).
 */
class ConnectionDriver {
  private slots = new Map<string, TransportSlot>();
  /** Links that wait for their turn to be retired. */
  private retiring = new Set<string>();
  /** transport-key → identityId; persists identity across reconnects of the same physical device. */
  private transportKeyMap = new Map<string, IdentityId>();
  /** Serializes connect/disconnect so teardown cannot interleave with GATT setup. */
  private lifecycleGate: Promise<unknown> = Promise.resolve();
  /** identity to the teardown still destroying its devices, so a later disconnect can wait. */
  private teardownByIdentity = new Map<IdentityId, Promise<void>>();
  /** Disconnects that wait for their turn. */
  private queuedDisconnects = new Set<{ identityId: IdentityId; protocolType?: string }>();
  private queuedCloses = new Set<QueuedClose>();
  /** The identity whose link is being opened. */
  private openingIdentityId: IdentityId | null = null;

  constructor() {
    registerReplacedLinkCloser((port) => this.runQueuedClosesOn(port));
  }

  private async withLifecycle<T>(fn: () => Promise<T>): Promise<T> {
    const prev = this.lifecycleGate;
    let release!: (value: unknown) => void;
    const gate = new Promise<unknown>((resolve) => {
      release = resolve;
    });
    this.lifecycleGate = prev.then(
      () => gate,
      () => gate,
    );
    await prev.catch((e: unknown) => {
      console.debug('[renderer/lib/drivers/ConnectionDriver] catch:', e);
    });
    try {
      return await fn();
    } finally {
      release(undefined);
    }
  }

  /** Resolve identity from transport and/or device-intrinsic signature keys. */
  lookupIdentityId(...keys: string[]): IdentityId | null {
    for (const key of keys) {
      if (!key) continue;
      const fromMap = this.transportKeyMap.get(key);
      if (fromMap && getIdentity(fromMap)) return fromMap;
      const fromStore = findIdentityBySignature(key);
      if (fromStore) {
        this.transportKeyMap.set(key, fromStore.id);
        return fromStore.id;
      }
    }
    return null;
  }

  /** Register all signature aliases for one identity (provisional transport + resolved node). */
  registerTransportKeys(identityId: IdentityId, ...keys: string[]): void {
    for (const key of keys) {
      if (!key) continue;
      // Re-insert so a refreshed alias moves to the young end for eviction.
      this.transportKeyMap.delete(key);
      this.transportKeyMap.set(key, identityId);
      // Drop the same signature from other identity records so reconnect cannot revive them.
      const conflict = findIdentityBySignature(key);
      if (conflict && conflict.id !== identityId && conflict.signature === key) {
        updateIdentity(conflict.id, { signature: '' });
      }
    }
    this.pruneTransportKeys();
  }

  /**
   * Cap the signature alias table. A long-lived session that scans many serial
   * ports or BLE peripherals would otherwise grow it without bound. Aliases of
   * identities with a live transport slot are never evicted.
   */
  private pruneTransportKeys(): void {
    if (this.transportKeyMap.size <= MAX_TRANSPORT_KEY_ALIASES) return;
    const connectedIdentityIds = new Set<IdentityId>();
    for (const slot of this.slots.values()) connectedIdentityIds.add(slot.identityId);
    for (const [key, id] of this.transportKeyMap) {
      if (this.transportKeyMap.size <= MAX_TRANSPORT_KEY_ALIASES) break;
      if (connectedIdentityIds.has(id)) continue;
      this.transportKeyMap.delete(key);
    }
  }

  /**
   * After Meshtastic `onMyNodeInfo`, map the node-intrinsic signature so reconnect
   * via transport key still resolves the same identity slice.
   */
  remapMeshtasticNodeSignature(
    identityId: IdentityId,
    params: TransportParams,
    myNodeNum: number,
  ): void {
    const provisionalKey = meshtasticProtocol.identitySignature(params);
    const resolvedKey = meshtasticProtocol.identitySignature(params, { myNodeNum });
    updateIdentity(identityId, { signature: resolvedKey, selfNodeNum: myNodeNum });
    this.registerTransportKeys(identityId, provisionalKey, resolvedKey);
  }

  async connect(
    protocolType: string,
    params: TransportParams,
    opts?: { skipDiscoverSelf?: boolean },
  ): Promise<ConnectionDriverConnectResult> {
    const isReopen = params.type === 'serial' && params.reopen === true;
    // Not only when its turn comes: another protocol can reopen a port before that.
    const serialPortUse = startSerialPortUse(protocolType as MeshProtocol, {
      reopen: isReopen,
      retry: params.type === 'serial' && params.retry,
    });
    let applyStoredMeshcomOperatorCallsign:
      ((handle: unknown, identityId: string) => void) | undefined;
    if (protocolType === 'meshcom') {
      // Dynamic import: a static edge to meshcomProtocolLoader pulled ConnectionDriver +
      // MeshCore/Meshtastic protocols into the meshcom-runtime Rolldown group (mis-attributed
      // log sourceIds). Keep MeshCom registration lazy and out of the shared driver chunk.
      const { ensureMeshcomProtocolLoaded } = await import('../protocols/meshcomProtocolLoader');
      await ensureMeshcomProtocolLoaded();
      // Not between open and subscribe, where a link that drops meanwhile would go unnoticed.
      ({ applyStoredMeshcomOperatorCallsign } = await import('../meshcom/meshcomOperatorCallsign'));
    }
    const protocol = getProtocolForType(protocolType);
    if (!protocol) throw new Error(`Unknown protocol: ${protocolType}`);

    const provisionalKey = protocol.identitySignature(params);
    const meshType = protocol.type as MeshProtocol;
    const profilePreferred =
      meshType === 'meshtastic' || meshType === 'meshcore'
        ? preferredRfIdentityIdForActiveMeshProfile(meshType)
        : null;
    let identityId = '';
    let createdProvisional = false;
    /** Stay on this bucket even if discoverSelf matches another signature (A→B isolation). */
    const boundToMeshProfile = profilePreferred != null;

    if (profilePreferred) {
      identityId = profilePreferred;
      updateIdentity(identityId, {
        signature: provisionalKey,
        lastSeenAt: Date.now(),
      });
    } else {
      identityId = this.lookupIdentityId(provisionalKey) ?? '';
      if (!identityId || !getIdentity(identityId)) {
        const reusableOffline = tryReuseOfflineProtocolIdentity(meshType);
        if (reusableOffline && getIdentity(reusableOffline)) {
          identityId = reusableOffline;
          // MeshCom offline identities start with a type-only stub; swap in the loaded protocol.
          replaceIdentityProtocol(reusableOffline, protocol);
          updateIdentity(reusableOffline, {
            signature: provisionalKey,
            lastSeenAt: Date.now(),
          });
        } else {
          identityId = randomPrefixedId('id');
          addIdentity({
            id: identityId,
            protocol,
            signature: provisionalKey,
            transports: [],
            createdAt: Date.now(),
            lastSeenAt: Date.now(),
          });
          createdProvisional = true;
        }
      }
    }

    return this.withLifecycle(async () => {
      let handle: unknown;
      this.openingIdentityId = identityId;
      try {
        handle = await protocol.createDevice(params);
      } catch (err) {
        if (createdProvisional) removeIdentityFromStore(identityId);
        throw err;
      } finally {
        this.openingIdentityId = null;
        serialPortUse.hasOpened();
      }
      // Each serial open publishes its port.
      const serialPort = params.type === 'serial' ? getSerialOpenHold(meshType) : null;

      let teardown: (() => void) | undefined;
      let slotRegistered = false;
      let transportId = '';
      try {
        let info: DiscoveryInfo | undefined;
        // OpenHop user-TX reopen: skip getSelfInfo so the parked user command is the first RPC.
        if (protocol.discoverSelf && !opts?.skipDiscoverSelf) {
          info = await protocol.discoverSelf(handle);
        }

        if (info) {
          const resolvedKey = protocol.identitySignature(params, info);
          if (resolvedKey !== provisionalKey) {
            const matched = findIdentityBySignature(resolvedKey);
            if (matched && matched.id !== identityId && !boundToMeshProfile) {
              if (createdProvisional) removeIdentityFromStore(identityId);
              createdProvisional = false;
              identityId = matched.id;
            }
          }
          updateIdentity(identityId, {
            signature: resolvedKey,
            publicKey: info.publicKey,
            selfNodeNum: info.myNodeNum,
          });
          this.registerTransportKeys(identityId, provisionalKey, resolvedKey);
        } else {
          this.registerTransportKeys(identityId, provisionalKey);
        }

        transportId = randomPrefixedId('t');
        const resolvedIdentityId = identityId;
        const touch = () => {
          const slot = this.slots.get(transportId);
          if (slot) slot.lastDataAt = Date.now();
        };
        // Only an answer shows that this is a radio of this protocol. MeshCom is connected without
        // one, so there it is enough that the user has chosen the port.
        let isPortInUse = info !== undefined || (meshType === 'meshcom' && !isReopen);
        const onAnswer = () => {
          touch();
          if (!serialPort || isPortInUse) return;
          isPortInUse = true;
          serialPortUse.hasAnswered(serialPort);
        };
        // protocol-specific: MeshCom KISS/NET Console replays bytes queued before onData.
        // Destination matching needs the stored operator callsign already on the handle.
        applyStoredMeshcomOperatorCallsign?.(handle, resolvedIdentityId);
        teardown = protocol.subscribe(
          handle,
          (event) => {
            // The libraries report a status also without the radio.
            if (event.type === 'device_status') touch();
            else onAnswer();
            try {
              packetRouter.dispatch(event, resolvedIdentityId);
            } catch (err) {
              console.error(
                'mcL0821 [ConnectionDriver] packetRouter.dispatch failed:',
                err instanceof Error ? err.message : String(err),
              );
            }
          },
          touch,
        );

        const transportRef: TransportRef = {
          transportId,
          type: params.type,
          status: 'connected',
          params,
          lastDataReceivedAt: Date.now(),
        };
        addTransport(identityId, transportRef);

        this.slots.set(transportId, {
          transportId,
          identityId,
          protocol,
          handle,
          type: params.type,
          params,
          teardown,
          lastDataAt: Date.now(),
          serialPort,
        });
        slotRegistered = true;
        if (serialPort && isPortInUse) serialPortUse.hasAnswered(serialPort);

        setConnection(identityId, {
          status: 'connecting',
          connectionType: transportTypeToConnectionType(params.type),
        });
        setActiveIdentity(identityId);
        mergeOfflineStoreIntoIdentity(protocol.type as MeshProtocol, identityId);

        return { identityId, transportId };
      } catch (err) {
        if (teardown) {
          try {
            teardown();
          } catch (teardownErr) {
            console.warn(
              'mcL0822 [ConnectionDriver] teardown error ' + errLikeToLogString(teardownErr),
            );
          }
        }
        if (slotRegistered) {
          this.slots.delete(transportId);
          removeTransport(identityId, transportId);
        }
        await protocol.destroyDevice(handle).catch((e: unknown) => {
          console.warn(
            'mcL0820 [ConnectionDriver] destroy after connect setup failure ' + String(e),
          );
        });
        await releasePublishedSerialOpenHoldIfMatch(meshType, serialPort);
        if (createdProvisional) removeIdentityFromStore(identityId);
        throw err;
      }
    });
  }

  /**
   * Tear down a single transport slot without removing other slots on the same identity.
   * Use for superseded / raced opens that must not kill a concurrent live session.
   */
  async disconnectTransport(transportId: string): Promise<void> {
    const port = this.slots.get(transportId)?.serialPort ?? null;
    await this.queueClose(transportId, port, async () => {
      const slot = this.slots.get(transportId);
      if (!slot) return;
      await this.destroySlot(slot);
    });
  }

  private async queueClose<T>(
    transportId: string,
    port: SerialPort | null,
    close: () => Promise<T>,
  ): Promise<T> {
    let result: Promise<T> | undefined;
    const run = () => (result ??= close());
    const queued: QueuedClose = { transportId, port, run };
    this.queuedCloses.add(queued);
    try {
      return await this.withLifecycle(run);
    } finally {
      this.queuedCloses.delete(queued);
    }
  }

  /**
   * For a serial claim that is about to open `port`, inside a connect and so inside the lifecycle
   * lock. The closes that wait for that connect to end would free the port too late for it.
   */
  private async runQueuedClosesOn(port: SerialPort): Promise<void> {
    for (const queued of [...this.queuedCloses]) {
      if (this.slots.get(queued.transportId)?.type !== 'serial') continue;
      if (queued.port !== null && queued.port !== port) continue;
      await queued.run().catch((e: unknown) => {
        console.debug('[ConnectionDriver] close for serial claim ' + errLikeToLogString(e));
      });
    }
  }

  /**
   * Retire a superseded open in one lifecycle critical section: decide under the gate whether a
   * live sibling already owns the session, then release or destroy exactly this slot.
   *
   * `sharedSession` also treats a different identity on the same protocol as a live owner
   * (BLE/TCP/HTTP keep one main-process session), so the older open never closes it. Serial is
   * exclusive: only a sibling on the same port keeps the device open. `serialPortOf` tells ports
   * apart: every radio of a mesh profile has the same identity, whatever port it is on.
   *
   * `sessionOf` names the main-process session behind a link, and replaces `sharedSession`
   * with a stricter rule: only a link opened after this one, on that same session (or port), can
   * have taken it over. An older slot can be a dead link that is still registered.
   *
   * A serial port that no sibling uses is also given up for other protocols. That is done here: once
   * this returns, a newer link can have opened the port and published its own hold on it.
   *
   * @returns liveSibling true when another RF slot was preserved (do not close a shared socket).
   */
  async retireOpenTransport(
    transportId: string,
    opts: {
      sharedSession?: boolean;
      serialPortOf?: (handle: unknown) => SerialPort | null;
      sessionOf?: (type: TransportType, handle: unknown) => string;
    } = {},
  ): Promise<{ liveSibling: boolean }> {
    this.retiring.add(transportId);
    const waiting = this.slots.get(transportId);
    const port = (waiting && opts.serialPortOf?.(waiting.handle)) ?? null;
    return this.queueClose(transportId, port, async () => {
      const slot = this.slots.get(transportId);
      if (!slot) {
        // Already retired. Another protocol's serial slot is not this port's sibling.
        const anyRf = [...this.slots.values()].some((s) => s.type !== 'mqtt');
        return { liveSibling: anyRf };
      }
      // Unless both ports are known to differ, a serial sibling on the same identity is the same
      // port. BLE/TCP/HTTP siblings must not keep an exclusive serial device open.
      const usesAnotherPort = (other: TransportSlot): boolean => {
        const otherPort = opts.serialPortOf?.(other.handle) ?? null;
        return port !== null && otherPort !== null && port !== otherPort;
      };
      const { sessionOf } = opts;
      const slots = [...this.slots.values()];
      // Slots are kept in the order they opened.
      const others = sessionOf
        ? slots.slice(slots.indexOf(slot) + 1)
        : slots.filter((s) => s !== slot);
      const samePortSibling =
        slot.type === 'serial' &&
        others.some(
          (s) =>
            s.type === 'serial' &&
            s.identityId === slot.identityId &&
            // One that is ending too keeps no port open, and may no longer know which it had.
            !this.retiring.has(s.transportId) &&
            !usesAnotherPort(s),
        );
      const liveSibling =
        slot.type === 'serial'
          ? samePortSibling
          : others.some((s) =>
              sessionOf
                ? s.protocol.type === slot.protocol.type &&
                  sessionOf(s.type, s.handle) === sessionOf(slot.type, slot.handle)
                : s.type !== 'mqtt' &&
                  (s.identityId === slot.identityId ||
                    (opts.sharedSession === true && s.protocol.type === slot.protocol.type)),
            );
      if (liveSibling) {
        await this.removeSlotWithoutDestroy(slot);
        return { liveSibling: true };
      }
      await this.destroySlot(slot);
      await releasePublishedSerialOpenHoldIfMatch(slot.protocol.type as MeshProtocol, port);
      return { liveSibling: false };
    }).finally(() => this.retiring.delete(transportId));
  }

  private async removeSlotWithoutDestroy(slot: TransportSlot): Promise<void> {
    try {
      slot.teardown();
    } catch (e) {
      console.warn('mcL0822 [ConnectionDriver] teardown error ' + errLikeToLogString(e));
    }
    this.slots.delete(slot.transportId);
    removeTransport(slot.identityId, slot.transportId);
    const stillLive = [...this.slots.values()].some(
      (s) => s.identityId === slot.identityId && s.type !== 'mqtt',
    );
    if (!stillLive) {
      setConnection(slot.identityId, { status: 'disconnected' });
      await this.releaseSerialHoldIfIdle(slot);
    }
  }

  private async destroySlot(slot: TransportSlot): Promise<void> {
    try {
      slot.teardown();
    } catch (e) {
      console.warn('mcL0822 [ConnectionDriver] teardown error ' + errLikeToLogString(e));
    }
    await slot.protocol.destroyDevice(slot.handle).catch((e: unknown) => {
      console.warn('mcL0823 [ConnectionDriver] destroy error ' + errLikeToLogString(e));
    });
    this.slots.delete(slot.transportId);
    removeTransport(slot.identityId, slot.transportId);
    const stillLive = [...this.slots.values()].some(
      (s) => s.identityId === slot.identityId && s.type !== 'mqtt',
    );
    if (!stillLive) {
      // A connect that closes the link it replaces is still connecting.
      if (this.openingIdentityId !== slot.identityId) {
        setConnection(slot.identityId, { status: 'disconnected' });
      }
      await this.releaseSerialHoldIfIdle(slot);
    }
  }

  /**
   * Clear a published serial open hold only when no other RF slot for the protocol survives the
   * teardown. A live sibling (any identity on that protocol) owns the hold; releasing it then
   * could close a newer open's port.
   */
  private async releaseSerialHoldIfIdle(slot: TransportSlot): Promise<void> {
    if (slot.type !== 'serial') return;
    const otherProtocolRf = [...this.slots.values()].some(
      (s) =>
        s.transportId !== slot.transportId &&
        s.type !== 'mqtt' &&
        s.protocol.type === slot.protocol.type,
    );
    if (otherProtocolRf) return;
    await releasePublishedSerialOpenHold(slot.protocol.type as MeshProtocol).catch((e: unknown) => {
      console.debug('[ConnectionDriver] serial hold release failed ' + errLikeToLogString(e));
    });
  }

  async disconnect(identityId: IdentityId): Promise<void> {
    const protocolType = getIdentity(identityId)?.protocol.type;
    if (protocolType && isSerialClaimPeerReleaseActive(protocolType)) {
      // Called from a cross-protocol serial claim, which runs inside another protocol's connect
      // and so inside withLifecycle. Waiting for the lock here would wait for that connect,
      // which is waiting for this release: a deadlock. Only this identity's slots are touched.
      await this.disconnectSlots(identityId);
      return;
    }
    const queued = { identityId, protocolType };
    this.queuedDisconnects.add(queued);
    await this.withLifecycle(() => {
      this.queuedDisconnects.delete(queued);
      return this.disconnectSlots(identityId);
    });
  }

  /**
   * For a cross-protocol serial claim that takes a USB port from `protocolType`. Runs the disconnects
   * that still wait for the claiming connect to end, because their links can be on that port.
   * @returns whether there were any
   */
  async runQueuedDisconnects(protocolType: string): Promise<boolean> {
    const queued = [...this.queuedDisconnects].filter((q) => q.protocolType === protocolType);
    for (const { identityId } of queued) await this.disconnectSlots(identityId);
    return queued.length > 0;
  }

  private async disconnectSlots(identityId: IdentityId): Promise<void> {
    // Drain coalesced node writes before tearing down so a mid-burst quit keeps integrity.
    await flushNodeWrites();
    const slotsToRemove = [...this.slots.values()].filter((s) => s.identityId === identityId);
    if (slotsToRemove.length === 0) {
      // An earlier disconnect already took the slots and may still be destroying the device.
      // Returning now would let a serial claim open the port before it is released.
      const inFlight = this.teardownByIdentity.get(identityId);
      if (inFlight) {
        await inFlight;
        return;
      }
      setConnection(identityId, { status: 'disconnected' });
      this.dropTransportAliases(identityId);
      return;
    }
    // Take the slots out before any await: during a serial claim release this runs outside the
    // lifecycle lock, and a second disconnect of the same identity must find nothing to destroy.
    for (const slot of slotsToRemove) this.slots.delete(slot.transportId);
    const teardown = this.destroySlots(identityId, slotsToRemove);
    this.teardownByIdentity.set(identityId, teardown);
    try {
      await teardown;
    } finally {
      if (this.teardownByIdentity.get(identityId) === teardown) {
        this.teardownByIdentity.delete(identityId);
      }
    }
  }

  private async destroySlots(
    identityId: IdentityId,
    slotsToRemove: TransportSlot[],
  ): Promise<void> {
    for (const slot of slotsToRemove) {
      try {
        slot.teardown();
      } catch (e) {
        console.warn('mcL0822 [ConnectionDriver] teardown error ' + errLikeToLogString(e));
      }
      await slot.protocol.destroyDevice(slot.handle).catch((e: unknown) => {
        console.warn('mcL0823 [ConnectionDriver] destroy error ' + errLikeToLogString(e));
      });
      removeTransport(identityId, slot.transportId);
    }
    setConnection(identityId, { status: 'disconnected' });
    this.dropTransportAliases(identityId);
    for (const slot of slotsToRemove) {
      await this.releaseSerialHoldIfIdle(slot);
    }
  }

  /** Drop transport aliases so a later profile's RF reconnect cannot revive this identity. */
  private dropTransportAliases(identityId: IdentityId): void {
    for (const [key, id] of this.transportKeyMap.entries()) {
      if (id === identityId) this.transportKeyMap.delete(key);
    }
  }

  /** "Forget this device": disconnects + clears every per-identity store slice. */
  async removeIdentity(identityId: IdentityId): Promise<void> {
    await this.disconnect(identityId);
    await flushNodeWrites();
    removeIdentityFromStore(identityId);
    removeConnection(identityId);
    clearMessageIdentity(identityId);
    clearNodeIdentity(identityId);
    clearDeviceIdentity(identityId);
    for (const [key, id] of this.transportKeyMap.entries()) {
      if (id === identityId) this.transportKeyMap.delete(key);
    }
  }

  /**
   * Attach a transport opened outside {@link ConnectionDriver.connect} so action hooks can
   * resolve the live SDK handle. Caller supplies teardown from `protocol.subscribe`
   * (ingress is already wired before this call).
   */
  registerExternalTransport(
    identityId: IdentityId,
    protocol: Protocol,
    handle: unknown,
    type: TransportType,
    params: TransportParams,
    teardown: () => void,
  ): () => void {
    const transportId = randomPrefixedId('t');
    const transportRef: TransportRef = {
      transportId,
      type,
      status: 'connected',
      params,
      lastDataReceivedAt: Date.now(),
    };
    addTransport(identityId, transportRef);
    this.slots.set(transportId, {
      transportId,
      identityId,
      protocol,
      handle,
      type,
      params,
      teardown,
      lastDataAt: Date.now(),
      serialPort: null,
    });
    this.registerTransportKeys(identityId, protocol.identitySignature(params));
    return () => {
      try {
        teardown();
      } catch (e) {
        console.warn('mcL0824 [ConnectionDriver] external teardown error ' + errLikeToLogString(e));
      }
      this.slots.delete(transportId);
      removeTransport(identityId, transportId);
    };
  }

  /**
   * Returns any live handle for the identity (first non-MQTT transport). Action hooks call this.
   * A link that is being retired is only used when there is no other.
   */
  getHandle(identityId: IdentityId): unknown {
    const slots = [...this.slots.values()].filter(
      (s) => s.identityId === identityId && s.type !== 'mqtt',
    );
    const slot = slots.find((s) => !this.retiring.has(s.transportId)) ?? slots.at(0);
    return slot?.handle ?? null;
  }

  /** Lookup a slot by transportId (for tests / debugging). */
  getSlot(transportId: string): TransportSlot | undefined {
    return this.slots.get(transportId);
  }

  /** Reverse lookup for an already-connected handle (e.g. superseded cleanup paths). */
  findTransportIdForHandle(handle: unknown): string | null {
    if (handle == null) return null;
    for (const slot of this.slots.values()) {
      if (slot.handle === handle) return slot.transportId;
    }
    return null;
  }

  /**
   * Record inbound traffic on the slot holding `handle` (transports registered with
   * {@link registerExternalTransport} subscribe outside the driver). A no-op for unknown handles.
   */
  noteInboundActivity(handle: unknown): void {
    if (handle == null) return;
    for (const slot of this.slots.values()) {
      if (slot.handle === handle) {
        slot.lastDataAt = Date.now();
        return;
      }
    }
  }

  /** Latest inbound activity timestamp for an identity's RF transport (excludes MQTT). */
  getLastDataAtForIdentity(identityId: IdentityId): number | null {
    let latest = 0;
    for (const slot of this.slots.values()) {
      if (slot.identityId === identityId && slot.type !== 'mqtt') {
        latest = Math.max(latest, slot.lastDataAt);
      }
    }
    return latest > 0 ? latest : null;
  }
}

export const connectionDriver = new ConnectionDriver();
