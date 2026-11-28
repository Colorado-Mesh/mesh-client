import type { MeshCoreContactRaw } from '@liamcottle/meshcore.js';

import type { DeviceBackupConflictMode, MeshcoreCompanionJson } from '@/shared/deviceBackupTypes';

import { applyMeshcoreCompanionBackup } from './applyMeshcoreBackup';
import {
  buildMeshcoreCompanionJson,
  buildMeshcoreDeviceBackupEnvelope,
  serializeDeviceBackupEnvelope,
} from './buildDeviceBackup';
import { buildDefaultKeyMaterial } from './deviceBackupKeys';
import type { MeshcoreChannelSlot, MeshcoreContactSlot } from './meshcoreConflict';

export interface MeshcoreDeviceBackupBridgeDeps {
  channels: readonly MeshcoreChannelSlot[];
  contacts: readonly MeshCoreContactRaw[];
  selfName?: string;
  selfPublicKey?: Uint8Array;
  nodeId: number | null;
  setChannel: (idx: number, name: string, secret: Uint8Array) => Promise<void>;
  deleteChannel: (idx: number) => Promise<void>;
  getContactsFromRadio: () => Promise<MeshCoreContactRaw[]>;
  getChannelsFromRadio: () => Promise<MeshcoreChannelSlot[]>;
  addOrUpdateContact: (contact: MeshcoreContactSlot) => Promise<void>;
  clearAllContacts: () => Promise<void>;
  applyRadioSettings?: (settings: Record<string, number>) => Promise<void>;
  setOwner?: (name: string) => Promise<void>;
}

function contactRawToSlot(raw: MeshCoreContactRaw): MeshcoreContactSlot | null {
  if (!(raw.publicKey instanceof Uint8Array) || raw.publicKey.length !== 32) return null;
  return {
    publicKey: raw.publicKey,
    type: typeof raw.type === 'number' ? raw.type : 0,
    flags: typeof raw.flags === 'number' ? raw.flags : 0,
    outPathLen: typeof raw.outPathLen === 'number' ? raw.outPathLen : -1,
    outPath: raw.outPath instanceof Uint8Array ? raw.outPath : new Uint8Array(0),
    advName: typeof raw.advName === 'string' ? raw.advName : '',
    lastAdvert: typeof raw.lastAdvert === 'number' ? raw.lastAdvert : 0,
    advLat: typeof raw.advLat === 'number' ? raw.advLat : 0,
    advLon: typeof raw.advLon === 'number' ? raw.advLon : 0,
  };
}

export function createMeshcoreDeviceBackupBridge(deps: MeshcoreDeviceBackupBridgeDeps) {
  return {
    exportToJson(): Promise<string> {
      const contactSlots = deps.contacts
        .map(contactRawToSlot)
        .filter((c): c is MeshcoreContactSlot => !!c);
      const keys =
        deps.selfPublicKey && deps.nodeId != null
          ? buildDefaultKeyMaterial('meshcore', deps.nodeId, deps.selfPublicKey)
          : undefined;
      const companion = buildMeshcoreCompanionJson({
        name: deps.selfName,
        channels: deps.channels,
        contacts: contactSlots,
        publicKey: deps.selfPublicKey,
        secureBackupRef: keys?.secureBackupRef,
      });
      companion.keys = keys;
      return Promise.resolve(
        serializeDeviceBackupEnvelope(buildMeshcoreDeviceBackupEnvelope(companion)),
      );
    },

    async applyImport(companion: MeshcoreCompanionJson, mode: DeviceBackupConflictMode) {
      return applyMeshcoreCompanionBackup(companion, mode, {
        getChannels: deps.getChannelsFromRadio,
        getContacts: async () => {
          const raw = await deps.getContactsFromRadio();
          return raw.map(contactRawToSlot).filter((c): c is MeshcoreContactSlot => !!c);
        },
        setChannel: deps.setChannel,
        deleteChannel: deps.deleteChannel,
        addOrUpdateContact: deps.addOrUpdateContact,
        removeAllContacts: deps.clearAllContacts,
        applyRadioSettings: deps.applyRadioSettings
          ? async (settings) => {
              const mapped: Record<string, number> = {};
              for (const [k, v] of Object.entries(settings)) {
                if (typeof v === 'number') mapped[k] = v;
              }
              await deps.applyRadioSettings?.(mapped);
            }
          : undefined,
        applyOwnerName: deps.setOwner,
      });
    },
  };
}
