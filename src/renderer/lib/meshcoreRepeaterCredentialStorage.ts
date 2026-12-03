import { MESHCORE_REPEATER_CREDENTIAL_SETTING_PREFIX } from '@/shared/appSettingsKeyPrefixes';

import {
  createMeshcorePerNodeCredentialStorage,
  type MeshcorePerNodeCredentialStorage,
  parseLegacyCredentialRaw,
} from './meshcorePerNodeCredentialStorage';

interface MeshcoreRepeaterStoredCredential {
  password: string;
  /** Repeater/sensor v1.19 read-only password; telemetry and status only, never admin CLI. */
  readOnlyPassword?: string;
}

function parseCredentialValue(raw: unknown): MeshcoreRepeaterStoredCredential | undefined {
  return parseLegacyCredentialRaw(raw, {
    fromPlainString: (value) => ({ password: value }),
    fromObject: (o) => {
      const password = typeof o.password === 'string' ? o.password : '';
      const readOnlyPassword =
        typeof o.readOnlyPassword === 'string' && o.readOnlyPassword
          ? o.readOnlyPassword
          : undefined;
      if (!password && !readOnlyPassword) return undefined;
      return { password, ...(readOnlyPassword ? { readOnlyPassword } : {}) };
    },
  });
}

const repeaterCredentialStorage: MeshcorePerNodeCredentialStorage<MeshcoreRepeaterStoredCredential> =
  createMeshcorePerNodeCredentialStorage({
    prefix: MESHCORE_REPEATER_CREDENTIAL_SETTING_PREFIX,
    logTag: 'meshcoreRepeaterCredentialStorage',
    securePrefix: 'meshcore:repeater:',
    parseValue: parseCredentialValue,
    serialize: (cred) =>
      JSON.stringify({
        password: cred.password,
        ...(cred.readOnlyPassword ? { readOnlyPassword: cred.readOnlyPassword } : {}),
      }),
  });

export const readMeshcoreRepeaterCredentialMap = repeaterCredentialStorage.readMap;
export const getMeshcoreRepeaterCredential = repeaterCredentialStorage.get;
export const listMeshcoreRepeaterCredentialNodeIds = repeaterCredentialStorage.listNodeIds;
export const setMeshcoreRepeaterCredential = repeaterCredentialStorage.set;

/** Patch one field without losing the other password (persisted read-only credential). */
export async function patchMeshcoreRepeaterCredential(
  nodeId: number,
  patch: Partial<MeshcoreRepeaterStoredCredential>,
): Promise<void> {
  const existing = getMeshcoreRepeaterCredential(nodeId);
  const next: MeshcoreRepeaterStoredCredential = {
    password: patch.password ?? existing?.password ?? '',
    readOnlyPassword: patch.readOnlyPassword ?? existing?.readOnlyPassword,
  };
  if (!next.password && !next.readOnlyPassword) {
    await setMeshcoreRepeaterCredential(nodeId, null);
    return;
  }
  await setMeshcoreRepeaterCredential(nodeId, next);
}

/** Persist (or clear, with a blank value) the v1.19 read-only password without touching admin. */
export async function setMeshcoreRepeaterReadOnlyPassword(
  nodeId: number,
  password: string,
): Promise<void> {
  const trimmed = password.trim();
  const existing = getMeshcoreRepeaterCredential(nodeId);
  const adminPassword = existing?.password ?? '';
  if (!trimmed && !adminPassword) {
    await setMeshcoreRepeaterCredential(nodeId, null);
    return;
  }
  await setMeshcoreRepeaterCredential(nodeId, {
    password: adminPassword,
    ...(trimmed ? { readOnlyPassword: trimmed } : {}),
  });
}
