/**
 * Repair MeshCore / Meshtastic key-backup public indexes after secure-secret hydration.
 * Kept outside secureSecretStorage to avoid a static import cycle through encryptedKeyBackupStorage.
 */

import { ensureMeshcoreKeyBackupIndex } from './meshcoreKeyBackupStorage';
import { ensureMeshtasticDmKeyBackupIndex } from './meshtasticDmKeyBackupStorage';
import { isPersistentSecureStorageAvailable } from './secureSecretStorage';

/** Call only after `initializeSecureSecrets` / `initializeSecureSecretsFailClosed` succeeds. */
export async function ensureKeyBackupIndexes(): Promise<void> {
  if (!isPersistentSecureStorageAvailable()) return;
  await ensureMeshcoreKeyBackupIndex();
  await ensureMeshtasticDmKeyBackupIndex();
}
