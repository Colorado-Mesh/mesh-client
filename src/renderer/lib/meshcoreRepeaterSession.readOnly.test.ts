import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./meshcoreRepeaterLoginRpc', () => ({
  MESHCORE_REPEATER_LOGIN_EXTRA_TIMEOUT_MS: 1,
  runMeshcoreRepeaterLogin: vi.fn(),
}));

const credentials = new Map<number, { password: string; readOnlyPassword?: string }>();

vi.mock('./meshcoreRepeaterCredentialStorage', () => ({
  getMeshcoreRepeaterCredential: (nodeId: number) => credentials.get(nodeId),
  patchMeshcoreRepeaterCredential: vi.fn(),
  setMeshcoreRepeaterCredential: vi.fn(),
  setMeshcoreRepeaterReadOnlyPassword: vi.fn(),
}));

import { runMeshcoreRepeaterLogin } from './meshcoreRepeaterLoginRpc';
import {
  meshcoreRepeaterTryLogin,
  meshcoreRepeaterTryReadOnlyLogin,
} from './meshcoreRepeaterSession';

const mockLogin = vi.mocked(runMeshcoreRepeaterLogin);

const conn = {
  on: vi.fn(),
  off: vi.fn(),
  once: vi.fn(),
  sendToRadioFrame: vi.fn(),
};
const pubKey = new Uint8Array(32);

beforeEach(() => {
  credentials.clear();
  mockLogin.mockReset();
  mockLogin.mockResolvedValue({});
});

describe('meshcoreRepeaterTryReadOnlyLogin', () => {
  it('does nothing when no read-only password is saved', async () => {
    const result = await meshcoreRepeaterTryReadOnlyLogin(conn, pubKey, 0x2001);
    expect(result).toEqual({ attempted: false, ok: true, fromPersisted: false });
    expect(mockLogin).not.toHaveBeenCalled();
  });

  it('logs in with the saved read-only password', async () => {
    credentials.set(0x2002, { password: '', readOnlyPassword: 'ro-secret' });
    const result = await meshcoreRepeaterTryReadOnlyLogin(conn, pubKey, 0x2002, undefined, {
      hopsAway: 0,
    });
    expect(result).toMatchObject({ attempted: true, ok: true, fromPersisted: true });
    expect(mockLogin).toHaveBeenCalledWith(
      conn,
      pubKey,
      'ro-secret',
      expect.objectContaining({ hopsAway: 0 }),
    );
  });

  it('keeps the admin login on the admin password when both are saved', async () => {
    credentials.set(0x2003, { password: 'admin-pass', readOnlyPassword: 'ro-secret' });
    await meshcoreRepeaterTryLogin(conn, pubKey, 0x2003, undefined, undefined, { hopsAway: 0 });
    expect(mockLogin).toHaveBeenCalledWith(
      conn,
      pubKey,
      'admin-pass',
      expect.objectContaining({ hopsAway: 0 }),
    );
  });
});
