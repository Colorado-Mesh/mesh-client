import type { MeshDevice } from '@meshtastic/core';

import { MAX_OUTBOUND_TEMP_ID_ENTRIES, setWithMaxSize } from '../sessionMemoryCaps';
import type { ConnectionType } from '../types';

/** RF session lifecycle API registered by the Meshtastic runtime mount ([#375]/[#377]). */
export interface MeshtasticSessionApi {
  /**
   * Returns the reconnect generation captured for this connect attempt, or null when a newer
   * connect or a cancel came while the older radio was closing: then do not open.
   */
  prepareRfConnect: (
    type: ConnectionType,
    httpAddress?: string,
    blePeripheralId?: string,
    lastSerialPortId?: string | null,
  ) => Promise<number | null>;
  attachRfSession: (
    driverIdentityId: string,
    type: ConnectionType,
    device?: MeshDevice,
    attemptGeneration?: number,
  ) => Promise<void>;
  /** With `attemptGeneration`, does nothing once a newer connect has started. */
  handleRfConnectFailure: (
    driverIdentityId?: string,
    reason?: unknown,
    attemptGeneration?: number,
  ) => Promise<void>;
  finalizeDriverDisconnect: (opts?: { disconnectDriver?: boolean }) => Promise<void>;
  /**
   * Latch the user-disconnect flag wake reconnect already checks.
   * Returns true when this call is what set it.
   */
  latchExplicitDisconnect?: () => boolean;
  /** Clear a hide-induced user-disconnect latch. Does not open a radio. */
  clearExplicitDisconnectLatch?: () => void;
  /** False as soon as the link to the radio is lost or closed. */
  hasRadio?: () => boolean;
  /** True from the loss of a link until the app has the radio back or gives it up. */
  isReconnecting?: () => boolean;
  /**
   * Meshtastic chat send (RF and MQTT-only via TransportManager). Returns the optimistic
   * messageStore id (`String(tempId)`), re-keyed via `renameMessageId` on device ACK.
   */
  sendChatMessage: (
    text: string,
    channelIndex: number,
    destination?: number,
    replyId?: number,
  ) => string | undefined;
  connectAutomatic: (
    type: ConnectionType,
    httpAddress?: string,
    lastSerialPortId?: string | null,
    blePeripheralId?: string,
  ) => Promise<void>;
}

let activeSession: MeshtasticSessionApi | null = null;

export function registerMeshtasticSession(api: MeshtasticSessionApi | null): void {
  activeSession = api;
}

export function getMeshtasticSession(): MeshtasticSessionApi {
  if (!activeSession) {
    throw new Error('[meshtasticSession] Meshtastic runtime is not mounted');
  }
  return activeSession;
}

export function tryGetMeshtasticSession(): MeshtasticSessionApi | null {
  return activeSession;
}

/** Maps TransportManager tempId → current messageStore row id (survives PacketRouter echo re-key). */
const outboundStoreKeyByTempId = new Map<number, string>();

/**
 * Entries normally clear on terminal status; device-only sends never see an MQTT terminal, so the
 * table is bounded (oldest evicted) rather than relying on every path clearing it.
 */
export function trackMeshtasticOutboundTempId(tempId: number, storeKey: string): void {
  setWithMaxSize(outboundStoreKeyByTempId, tempId >>> 0, storeKey, MAX_OUTBOUND_TEMP_ID_ENTRIES);
}

/** @internal gauge/test helper */
export function meshtasticOutboundTempIdCount(): number {
  return outboundStoreKeyByTempId.size;
}

export function retargetMeshtasticOutboundTempId(tempId: number, newStoreKey: string): void {
  const key = tempId >>> 0;
  if (outboundStoreKeyByTempId.has(key)) {
    outboundStoreKeyByTempId.set(key, newStoreKey);
  }
}

export function resolveMeshtasticOutboundStoreKey(tempId: number, fallback: string): string {
  return outboundStoreKeyByTempId.get(tempId >>> 0) ?? fallback;
}

export function clearMeshtasticOutboundTempId(tempId: number): void {
  outboundStoreKeyByTempId.delete(tempId >>> 0);
}
