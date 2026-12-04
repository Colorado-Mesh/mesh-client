import {
  getMeshcoreRepeaterCredential,
  patchMeshcoreRepeaterCredential,
} from './meshcoreRepeaterCredentialStorage';
import {
  clearMeshcoreRepeaterEphemeralPassword,
  setMeshcoreRepeaterEphemeralPassword,
} from './meshcoreRepeaterSession';

export interface MeshcoreRepeaterSavedSecretsSummary {
  /** Admin password saved (CLI/Configure). */
  hasCredential: boolean;
  /** v1.19 read-only password saved (telemetry/status/push only). */
  hasReadOnlyCredential: boolean;
}

export function getMeshcoreRepeaterSavedSecretsSummary(
  nodeId: number,
): MeshcoreRepeaterSavedSecretsSummary {
  const cred = getMeshcoreRepeaterCredential(nodeId);
  return {
    hasCredential: !!cred?.password.trim(),
    hasReadOnlyCredential: !!cred?.readOnlyPassword?.trim(),
  };
}

/** Clears the saved admin password and ephemeral session password, keeping a read-only one. */
export async function forgetMeshcoreRepeaterSavedSecret(nodeId: number): Promise<void> {
  await patchMeshcoreRepeaterCredential(nodeId, { password: '' });
  clearMeshcoreRepeaterEphemeralPassword(nodeId);
}

/** Keeps saved password but clears ephemeral session-only password. */
export function clearMeshcoreRepeaterEphemeralSecret(nodeId: number): void {
  clearMeshcoreRepeaterEphemeralPassword(nodeId);
}

/** Stores ephemeral session password without persisting. */
export function setMeshcoreRepeaterEphemeralSecret(nodeId: number, password: string): void {
  setMeshcoreRepeaterEphemeralPassword(nodeId, password);
}
