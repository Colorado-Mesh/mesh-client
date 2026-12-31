/** MeshCore RF transport type for session attach (http maps to tcp). */
export type MeshcoreRfTransportType = 'ble' | 'serial' | 'tcp';

/** RF session lifecycle API registered by the MeshCore runtime mount ([#375]/[#377]). */
export interface MeshcoreSessionApi {
  /**
   * Full manual RF connect (Connection panel). Owns prepare → open → attach → success latch
   * (session params + TCP burst-complete deferred reconnect). Prefer this over assembling
   * prepareRfConnect / attachRfSession in UI hooks.
   */
  connect: (
    type: MeshcoreRfTransportType,
    httpAddress?: string,
    blePeripheralId?: string,
  ) => Promise<void>;
  /** Resolves to false when a cancel or a newer connect came first. The caller must stop then. */
  prepareRfConnect: (type: MeshcoreRfTransportType) => Promise<boolean>;
  attachRfSession: (driverIdentityId: string, type: MeshcoreRfTransportType) => Promise<void>;
  handleRfConnectFailure: (
    type: MeshcoreRfTransportType,
    driverIdentityId?: string,
  ) => Promise<void>;
  finalizeDriverDisconnect: (opts?: { disconnectDriver?: boolean }) => Promise<void>;
  /**
   * Latch the user-disconnect flag wake reconnect already checks.
   * Returns true when this call is what set it.
   */
  latchExplicitDisconnect?: () => boolean;
  /** Clear a hide-induced user-disconnect latch. Does not open a radio. */
  clearExplicitDisconnectLatch?: () => void;
  connectAutomatic: (
    type: 'ble' | 'serial' | 'http',
    httpAddress?: string,
    lastSerialPortId?: string | null,
  ) => Promise<void>;
  /** RF contact pubkey for DM send when nodeStore has not been hydrated yet. */
  getDestinationPubKey?: (nodeId: number) => Uint8Array | undefined;
  /** RF self name for this node when nodeStore has not been hydrated yet. */
  getSelfName?: (nodeId: number) => string | undefined;
  /**
   * OpenHop: when the TCP bridge was accepted dead after contacts FIN, reopen a live
   * socket and resolve once the OpenHop user TX live window is ready (first-RPC path).
   */
  ensureTcpLiveForUserTx?: () => Promise<void>;
  /**
   * OpenHop/dead-bridge user TX helper: OpenHop parks the op as the first companion RPC on
   * quiet reopen; mid-session dead bridge reconnects then runs the op.
   */
  runMeshcoreUserTxWithLiveTcp?: <T>(op: () => Promise<T>) => Promise<T>;
  /**
   * OpenHop: true while the link is reopening for a user command. A send must wait its turn in
   * {@link runMeshcoreUserTxWithLiveTcp} then, as the link closes once the queue is empty.
   */
  isOpenHopReopening?: () => boolean;
}

let activeSession: MeshcoreSessionApi | null = null;

export function registerMeshcoreSession(api: MeshcoreSessionApi | null): void {
  activeSession = api;
}

export function getMeshcoreSession(): MeshcoreSessionApi {
  if (!activeSession) {
    throw new Error('[meshcoreSession] MeshCore runtime is not mounted');
  }
  return activeSession;
}

export function tryGetMeshcoreSession(): MeshcoreSessionApi | null {
  return activeSession;
}
