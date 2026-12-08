import { beforeEach, describe, expect, it, vi } from 'vitest';

const ensureMeshcore = vi.hoisted(() => vi.fn(() => Promise.resolve()));
const ensureMeshtastic = vi.hoisted(() => vi.fn(() => Promise.resolve()));
const isPersistent = vi.hoisted(() => vi.fn(() => true));

vi.mock('./meshcoreKeyBackupStorage', () => ({
  ensureMeshcoreKeyBackupIndex: ensureMeshcore,
}));
vi.mock('./meshtasticDmKeyBackupStorage', () => ({
  ensureMeshtasticDmKeyBackupIndex: ensureMeshtastic,
}));
vi.mock('./secureSecretStorage', () => ({
  isPersistentSecureStorageAvailable: isPersistent,
}));

describe('ensureKeyBackupIndexes', () => {
  beforeEach(() => {
    ensureMeshcore.mockClear();
    ensureMeshtastic.mockClear();
    isPersistent.mockReset();
    isPersistent.mockReturnValue(true);
  });

  it('repairs both indexes when persistent storage is available', async () => {
    const { ensureKeyBackupIndexes } = await import('./ensureKeyBackupIndexes');
    await ensureKeyBackupIndexes();
    expect(ensureMeshcore).toHaveBeenCalledOnce();
    expect(ensureMeshtastic).toHaveBeenCalledOnce();
  });

  it('skips repair when persistent storage is unavailable', async () => {
    isPersistent.mockReturnValue(false);
    const { ensureKeyBackupIndexes } = await import('./ensureKeyBackupIndexes');
    await ensureKeyBackupIndexes();
    expect(ensureMeshcore).not.toHaveBeenCalled();
    expect(ensureMeshtastic).not.toHaveBeenCalled();
  });
});
