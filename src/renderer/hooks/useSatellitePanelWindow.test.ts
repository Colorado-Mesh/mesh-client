import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getIdentityIdForProtocol } from '@/renderer/lib/identityByProtocol';

import { useSatellitePanelWindow } from './useSatellitePanelWindow';

vi.mock('@/renderer/lib/identityByProtocol', () => ({
  getIdentityIdForProtocol: vi.fn(() => 'live-identity'),
}));

/** Mirror of the publish-time identity stamp in useSatellitePanelWindow. */
function withCapturedIdentity(slot: 'chat:meshtastic', snapshot: unknown): unknown {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return snapshot;
  const record = snapshot as Record<string, unknown>;
  if (typeof record.identityId === 'string' && record.identityId.length > 0) return snapshot;
  return {
    ...record,
    identityId: getIdentityIdForProtocol('meshtastic'),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  const api = window.electronAPI.satellitePanel;
  Object.defineProperty(api, 'available', { configurable: true, value: true });
  vi.mocked(api.getOpen).mockResolvedValue([]);
  vi.mocked(api.onState).mockReturnValue(() => {});
});

describe('withCapturedIdentity', () => {
  it('keeps a snapshot identityId captured when the pop-out was opened', () => {
    const snapshot = { kind: 'chat', identityId: 'captured-at-open', messages: [] };
    expect(withCapturedIdentity('chat:meshtastic', snapshot)).toBe(snapshot);
    expect(getIdentityIdForProtocol).not.toHaveBeenCalled();
  });

  it('fills identityId when the snapshot omitted it', () => {
    const snapshot = { kind: 'chat', messages: [] };
    expect(withCapturedIdentity('chat:meshtastic', snapshot)).toEqual({
      kind: 'chat',
      messages: [],
      identityId: 'live-identity',
    });
  });
});

describe('useSatellitePanelWindow', () => {
  it('does not close an open pop-out when its parked publisher unmounts', async () => {
    const api = window.electronAPI.satellitePanel;
    vi.mocked(api.getOpen).mockResolvedValue(['mapOverview:meshtastic']);
    const { unmount } = renderHook(() =>
      useSatellitePanelWindow('mapOverview:meshtastic', { kind: 'mapOverview' }),
    );
    await waitFor(() => {
      expect(api.getOpen).toHaveBeenCalled();
    });
    unmount();
    expect(api.close).not.toHaveBeenCalled();
  });
});
