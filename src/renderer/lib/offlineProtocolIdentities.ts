import {
  OFFLINE_MESHCOM_IDENTITY_ID,
  OFFLINE_MESHCORE_IDENTITY_ID,
  OFFLINE_MESHTASTIC_IDENTITY_ID,
  OFFLINE_RETICULUM_IDENTITY_ID,
} from '@/shared/offlineProtocolIdentityIds';

import {
  addIdentity,
  getIdentity,
  type IdentityRecord,
  useIdentityStore,
} from '../stores/identityStore';
import { meshcoreProtocol } from './protocols/MeshCoreProtocol';
import { meshtasticProtocol } from './protocols/MeshtasticProtocol';
import type { Protocol } from './protocols/Protocol';
import { reticulumProtocol } from './protocols/ReticulumProtocol';
import { MESHCOM_CAPABILITIES } from './radio/BaseRadioProvider';
import { type IdentityId, type MeshProtocol, REGISTERED_MESH_PROTOCOLS } from './types';

/**
 * Offline MeshCom stand-in — type + capabilities only. ConnectionDriver replaces this
 * with the real protocol after {@link ensureMeshcomProtocolLoaded} (keeps codecs out of App).
 */
const meshcomOfflineProtocolStub = {
  type: 'meshcom',
  capabilities: MESHCOM_CAPABILITIES,
} as Protocol;

const OFFLINE_IDENTITY_BY_PROTOCOL: Record<MeshProtocol, IdentityId> = {
  meshtastic: OFFLINE_MESHTASTIC_IDENTITY_ID,
  meshcore: OFFLINE_MESHCORE_IDENTITY_ID,
  reticulum: OFFLINE_RETICULUM_IDENTITY_ID,
  meshcom: OFFLINE_MESHCOM_IDENTITY_ID,
};

/** Resolved at call time: protocol modules import this file transitively (circular import). */
function offlineProtocolAdapter(protocol: MeshProtocol): Protocol {
  const adapters: Record<MeshProtocol, Protocol> = {
    meshtastic: meshtasticProtocol,
    meshcore: meshcoreProtocol,
    reticulum: reticulumProtocol,
    meshcom: meshcomOfflineProtocolStub,
  };
  return adapters[protocol];
}

const OFFLINE_CREATED_AT = 0;

export function getOfflineIdentityIdForProtocol(protocol: MeshProtocol): IdentityId {
  return OFFLINE_IDENTITY_BY_PROTOCOL[protocol];
}

/** True when the identity has never had a live transport (still the pre-connect slot). */
function isReusableOfflineIdentity(record: IdentityRecord): boolean {
  return record.transports.length === 0;
}

/**
 * Ensures one offline identity per protocol so startup DB hydration can populate Zustand
 * before connect ([#375]).
 */
export function ensureOfflineProtocolIdentities(): void {
  const { identities } = useIdentityStore.getState();
  for (const protocol of REGISTERED_MESH_PROTOCOLS) {
    const id = OFFLINE_IDENTITY_BY_PROTOCOL[protocol];
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Runtime guard protects external or callback-mutated state.
    if (identities[id]) continue;
    addIdentity({
      id,
      protocol: offlineProtocolAdapter(protocol),
      signature: '',
      transports: [],
      createdAt: OFFLINE_CREATED_AT,
      lastSeenAt: OFFLINE_CREATED_AT,
    });
  }
}

/** Reuse the offline slot on first connect so hydrated chat/nodes stay in one store slice. */
export function tryReuseOfflineProtocolIdentity(protocol: MeshProtocol): IdentityId | null {
  const id = getOfflineIdentityIdForProtocol(protocol);
  const rec = getIdentity(id);
  if (rec?.protocol.type === protocol && isReusableOfflineIdentity(rec)) {
    return id;
  }
  return null;
}

export {
  OFFLINE_MESHCOM_IDENTITY_ID,
  OFFLINE_MESHCORE_IDENTITY_ID,
  OFFLINE_MESHTASTIC_IDENTITY_ID,
  OFFLINE_RETICULUM_IDENTITY_ID,
} from '@/shared/offlineProtocolIdentityIds';

/**
 * One-time attribution of legacy Meshtastic/MeshCore rows (`identity_id = ''`) to `identityId`.
 * Resolves false (never rejects) when the claim IPC failed.
 */
export async function claimLegacyMtMcIdentity(
  protocol: 'meshtastic' | 'meshcore',
  identityId: IdentityId,
): Promise<boolean> {
  try {
    await window.electronAPI.db.claimLegacyMtMcIdentity(protocol, identityId);
    return true;
  } catch (err) {
    console.debug(
      '[offlineProtocolIdentities] claimLegacyMtMcIdentity failed',
      err instanceof Error ? err.message : String(err),
    );
    return false;
  }
}
