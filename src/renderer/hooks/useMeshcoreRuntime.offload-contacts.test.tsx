/**
 * Regression: offload must persist radio contact pubkeys to SQLite before removeContact.
 */
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { meshProfileMtMcIdentityIds } from '@/shared/meshProfileIdentityIds';
import { touch } from '@/shared/touch';

import type * as CapacityPush from '../lib/meshcore/meshcoreContactCapacityPush';
import { isMeshcoreOffloadAbortError } from '../lib/meshcoreOffload';
import { pubkeyToNodeId } from '../lib/meshcoreUtils';
import { ensureMeshProfileIdentitiesForProfile } from '../lib/meshProfiles/ensureMeshProfileIdentities';
import { setMeshProfileState } from '../lib/meshProfiles/meshProfileStore';

type OffloadRunner = CapacityPush.MeshcoreContactsFullOffloadRunner;

const offloadRunners = vi.hoisted(() => [] as (OffloadRunner | null)[]);

vi.mock('../lib/meshcore/meshcoreContactCapacityPush', async (importOriginal) => {
  const actual = await importOriginal<typeof CapacityPush>();
  return {
    ...actual,
    registerMeshcoreContactsFullOffloadRunner: (runner: OffloadRunner | null) => {
      offloadRunners.push(runner);
      actual.registerMeshcoreContactsFullOffloadRunner(runner);
    },
  };
});

vi.spyOn(console, 'warn').mockImplementation(() => {});
vi.spyOn(console, 'error').mockImplementation(() => {});

const MOCK_USB_VENDOR_ID = 0x1234;
const MOCK_USB_PRODUCT_ID = 0x5678;
const PEER_PUBKEY_HEX = '0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20';
const SELF_PUBKEY = new Uint8Array(32).fill(0xcd);

function pubKeyBytesFromHex(hex: string): Uint8Array {
  const b = new Uint8Array(32);
  for (let i = 0; i < 32; i++) {
    b[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return b;
}

const PEER_PUBKEY = pubKeyBytesFromHex(PEER_PUBKEY_HEX);
const PEER_PUBKEY_2_HEX = '2122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f40';
const PEER_PUBKEY_2 = pubKeyBytesFromHex(PEER_PUBKEY_2_HEX);
const PEER_NODE_ID = pubkeyToNodeId(PEER_PUBKEY);
const MY_NODE_ID = pubkeyToNodeId(SELF_PUBKEY);

const offloadCallOrder: string[] = [];
const getContactsMock = vi.fn();
const getSelfInfoMock = vi.fn();
const removeContactMock = vi.fn();

vi.mock('@liamcottle/meshcore.js', () => {
  class MockWebSerialConnection {
    constructor(port: unknown) {
      touch(port);
    }
    on() {
      return undefined;
    }
    off() {
      return undefined;
    }
    once() {
      return undefined;
    }
    emit() {
      return undefined;
    }
    close = vi.fn().mockResolvedValue(undefined);
    getSelfInfo = getSelfInfoMock;
    getContacts = getContactsMock;
    removeContact = removeContactMock;
    getChannels = vi
      .fn()
      .mockResolvedValue([{ channelIdx: 0, name: 'Public', secret: new Uint8Array(16) }]);
    deviceQuery = vi.fn().mockResolvedValue({
      firmwareVer: 1,
      firmware_build_date: 'test',
      manufacturerModel: 'test',
    });
    syncDeviceTime = vi.fn().mockResolvedValue(undefined);
    getBatteryVoltage = vi.fn().mockResolvedValue({ batteryMilliVolts: 4200 });
    sendToRadioFrame = vi
      .fn()
      .mockRejectedValue(new Error('Radio did not report a supported channel capacity'));
  }

  class MockSerialConnection {
    async write(bytes: Uint8Array) {
      await Promise.resolve();
      touch(bytes);
    }
    async onDataReceived(value: Uint8Array) {
      await Promise.resolve();
      touch(value);
    }
    async onConnected() {
      await Promise.resolve();
    }
    onDisconnected() {
      return undefined;
    }
    async close() {
      await Promise.resolve();
    }
    on() {
      return undefined;
    }
    off() {
      return undefined;
    }
    once() {
      return undefined;
    }
    emit() {
      return undefined;
    }
    sendToRadioFrame = vi
      .fn()
      .mockRejectedValue(new Error('Radio did not report a supported channel capacity'));
  }

  class MockConnection {
    async write(bytes: Uint8Array) {
      await Promise.resolve();
      touch(bytes);
    }
    async sendToRadioFrame(data: Uint8Array) {
      await Promise.resolve();
      touch(data);
    }
    async onConnected() {
      await Promise.resolve();
    }
    onDisconnected() {
      return undefined;
    }
    onFrameReceived() {
      return undefined;
    }
    async close() {
      await Promise.resolve();
    }
    on() {
      return undefined;
    }
    off() {
      return undefined;
    }
    once() {
      return undefined;
    }
    emit() {
      return undefined;
    }
  }

  return {
    CayenneLpp: { parse: vi.fn().mockReturnValue([]) },
    Connection: MockConnection,
    SerialConnection: MockSerialConnection,
    WebSerialConnection: MockWebSerialConnection,
  };
});

import { useMeshcoreRuntime } from '../runtime/useMeshcoreRuntime';
import { resetMeshcoreRuntimeElectronMocks } from '../vitestClearHelpers';

function makeMockSerialPort() {
  return {
    open: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
    getInfo: vi
      .fn()
      .mockReturnValue({ usbVendorId: MOCK_USB_VENDOR_ID, usbProductId: MOCK_USB_PRODUCT_ID }),
  };
}

describe('useMeshcoreRuntime offloadContactsFromRadio', () => {
  beforeEach(() => {
    resetMeshcoreRuntimeElectronMocks();
    getSelfInfoMock.mockClear();
    getContactsMock.mockClear();
    offloadCallOrder.length = 0;
    getSelfInfoMock.mockResolvedValue({
      name: 'SelfRadio',
      publicKey: SELF_PUBKEY,
      type: 1,
      txPower: 22,
      radioFreq: 902_000_000,
    });
    getContactsMock.mockResolvedValue([
      {
        publicKey: PEER_PUBKEY,
        type: 1,
        advName: 'PeerOffload',
        lastAdvert: 1_700_000_000,
        advLat: 0,
        advLon: 0,
        flags: 0,
        outPathLen: 0,
        outPath: new Uint8Array(0),
      },
      {
        publicKey: SELF_PUBKEY,
        type: 1,
        advName: 'SelfRadio',
        lastAdvert: 1_700_000_000,
        advLat: 0,
        advLon: 0,
        flags: 0,
        outPathLen: 0,
        outPath: new Uint8Array(0),
      },
    ]);
    removeContactMock.mockImplementation(() => {
      offloadCallOrder.push('remove');
      return Promise.resolve();
    });
    vi.mocked(window.electronAPI.db.saveMeshcoreContactsBatch).mockImplementation(() => {
      offloadCallOrder.push('batch');
      return Promise.resolve(0);
    });
    vi.mocked(window.electronAPI.db.getMeshcoreMessagesForHydration).mockResolvedValue([]);
    vi.mocked(window.electronAPI.db.getMeshcoreContacts).mockResolvedValue([]);
    vi.mocked(window.electronAPI.db.getNodes).mockResolvedValue([]);
    vi.mocked(window.electronAPI.db.markAllMeshcoreContactsOffRadio).mockResolvedValue(undefined);
  });

  it('awaits saveMeshcoreContactsBatch before removeContact', async () => {
    const port = makeMockSerialPort();
    Object.defineProperty(navigator, 'serial', {
      configurable: true,
      value: { requestPort: vi.fn().mockResolvedValue(port) },
    });

    const { result } = renderHook(() => useMeshcoreRuntime());

    await act(async () => {
      await result.current.connect('serial');
    });

    await waitFor(() => {
      expect(result.current.state.status).toBe('configured');
    });

    offloadCallOrder.length = 0;
    vi.mocked(window.electronAPI.db.saveMeshcoreContactsBatch).mockClear();
    removeContactMock.mockClear();
    vi.mocked(window.electronAPI.db.saveMeshcoreContactsBatch).mockImplementation(() => {
      offloadCallOrder.push('batch');
      return Promise.resolve(0);
    });
    removeContactMock.mockImplementation(() => {
      offloadCallOrder.push('remove');
      return Promise.resolve();
    });

    await act(async () => {
      const removed = await result.current.offloadContactsFromRadio();
      expect(removed).toBe(1);
    });

    expect(offloadCallOrder).toEqual(['batch', 'remove']);
    expect(vi.mocked(window.electronAPI.db.saveMeshcoreContactsBatch)).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({
          node_id: PEER_NODE_ID,
          public_key: PEER_PUBKEY_HEX,
          on_radio: 1,
        }),
      ]),
      undefined,
      expect.any(String),
    );
    expect(removeContactMock).toHaveBeenCalledWith(PEER_PUBKEY);
    expect(removeContactMock).not.toHaveBeenCalledWith(SELF_PUBKEY);
    touch(MY_NODE_ID);
  });

  it('offload keeps a newer live advert name when radio contact name is stale', async () => {
    const staleName = 'OldRoom';
    const freshName = 'NewRoom';
    getContactsMock.mockResolvedValue([
      {
        publicKey: PEER_PUBKEY,
        type: 1,
        advName: staleName,
        lastAdvert: 1_700_000_000,
        advLat: 0,
        advLon: 0,
        flags: 0,
        outPathLen: 0,
        outPath: new Uint8Array(0),
      },
      {
        publicKey: SELF_PUBKEY,
        type: 1,
        advName: 'SelfRadio',
        lastAdvert: 1_700_000_000,
        advLat: 0,
        advLon: 0,
        flags: 0,
        outPathLen: 0,
        outPath: new Uint8Array(0),
      },
    ]);
    vi.mocked(window.electronAPI.db.getMeshcoreContacts).mockResolvedValue([
      {
        node_id: PEER_NODE_ID,
        public_key: PEER_PUBKEY_HEX,
        adv_name: freshName,
        contact_type: 1,
        last_advert: 1_700_000_100,
        adv_lat: null,
        adv_lon: null,
        last_snr: 0,
        last_rssi: 0,
        favorited: 0,
        nickname: null,
        contact_flags: 0,
        hops_away: 1,
        on_radio: 0,
        last_synced_from_radio: null,
      },
    ]);

    const port = makeMockSerialPort();
    Object.defineProperty(navigator, 'serial', {
      configurable: true,
      value: { requestPort: vi.fn().mockResolvedValue(port) },
    });
    const { result } = renderHook(() => useMeshcoreRuntime());

    await act(async () => {
      await result.current.connect('serial');
    });
    await waitFor(() => {
      expect(result.current.state.status).toBe('configured');
      expect(result.current.nodes.get(PEER_NODE_ID)?.long_name).toBe(freshName);
    });

    vi.mocked(window.electronAPI.db.saveMeshcoreContactsBatch).mockClear();
    await act(async () => {
      await result.current.offloadContactsFromRadio();
    });

    expect(vi.mocked(window.electronAPI.db.saveMeshcoreContactsBatch)).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({
          node_id: PEER_NODE_ID,
          adv_name: freshName,
        }),
      ]),
      undefined,
      expect.any(String),
    );
  });

  it('stops removeContact loop when aborted mid-offload', async () => {
    getContactsMock.mockResolvedValue([
      {
        publicKey: PEER_PUBKEY,
        type: 1,
        advName: 'PeerOffload',
        lastAdvert: 1_700_000_000,
        advLat: 0,
        advLon: 0,
        flags: 0,
        outPathLen: 0,
        outPath: new Uint8Array(0),
      },
      {
        publicKey: PEER_PUBKEY_2,
        type: 1,
        advName: 'PeerOffload2',
        lastAdvert: 1_700_000_000,
        advLat: 0,
        advLon: 0,
        flags: 0,
        outPathLen: 0,
        outPath: new Uint8Array(0),
      },
      {
        publicKey: SELF_PUBKEY,
        type: 1,
        advName: 'SelfRadio',
        lastAdvert: 1_700_000_000,
        advLat: 0,
        advLon: 0,
        flags: 0,
        outPathLen: 0,
        outPath: new Uint8Array(0),
      },
    ]);

    const controller = new AbortController();
    let removeCalls = 0;
    removeContactMock.mockImplementation(() => {
      removeCalls += 1;
      if (removeCalls >= 1) {
        controller.abort();
      }
      return Promise.resolve();
    });

    const port = makeMockSerialPort();
    Object.defineProperty(navigator, 'serial', {
      configurable: true,
      value: { requestPort: vi.fn().mockResolvedValue(port) },
    });

    const { result } = renderHook(() => useMeshcoreRuntime());

    await act(async () => {
      await result.current.connect('serial');
    });

    await waitFor(() => {
      expect(result.current.state.status).toBe('configured');
    });

    removeContactMock.mockClear();
    removeCalls = 0;
    removeContactMock.mockImplementation(() => {
      removeCalls += 1;
      if (removeCalls >= 1) {
        controller.abort();
      }
      return Promise.resolve();
    });

    await act(async () => {
      await expect(
        result.current.offloadContactsFromRadio({ signal: controller.signal }),
      ).rejects.toSatisfy((e: unknown) => isMeshcoreOffloadAbortError(e));
    });

    expect(removeContactMock).toHaveBeenCalledTimes(1);
    expect(removeContactMock).toHaveBeenCalledWith(PEER_PUBKEY);
  });

  it('contacts-full runner reports zero removals when the follow-up refresh fails', async () => {
    const port = makeMockSerialPort();
    Object.defineProperty(navigator, 'serial', {
      configurable: true,
      value: { requestPort: vi.fn().mockResolvedValue(port) },
    });

    const { result } = renderHook(() => useMeshcoreRuntime());

    await act(async () => {
      await result.current.connect('serial');
    });

    await waitFor(() => {
      expect(result.current.state.status).toBe('configured');
    });

    // The radio refuses every removal, then the reconcile read fails. A count of zero keeps
    // the contacts-full debounce; an undefined result would reset it.
    removeContactMock.mockImplementation(() => {
      getContactsMock.mockRejectedValue(new Error('radio busy'));
      return Promise.reject(new Error('refused'));
    });
    const runner = offloadRunners.filter((entry): entry is OffloadRunner => entry !== null).at(-1);
    if (!runner) throw new Error('runtime registered no contacts-full offload runner');

    await act(async () => {
      await expect(runner()).resolves.toBe(0);
    });
    expect(removeContactMock).toHaveBeenCalledWith(PEER_PUBKEY);
  });

  it('saves radio contact syncs and offloads under the active mesh profile', async () => {
    const travelMc = meshProfileMtMcIdentityIds('travel').meshcore;
    setMeshProfileState({
      profiles: [
        { id: 'home', name: 'Home', notes: '', archived: false, createdAt: 1 },
        { id: 'travel', name: 'Travel', notes: '', archived: false, createdAt: 1 },
      ],
      activeProfileId: 'travel',
      loaded: true,
    });
    ensureMeshProfileIdentitiesForProfile('travel');
    try {
      const port = makeMockSerialPort();
      Object.defineProperty(navigator, 'serial', {
        configurable: true,
        value: { requestPort: vi.fn().mockResolvedValue(port) },
      });
      vi.mocked(window.electronAPI.db.saveMeshcoreContactsBatch).mockClear();
      const { result } = renderHook(() => useMeshcoreRuntime());
      await act(async () => {
        await result.current.connect('serial');
      });
      await waitFor(() => {
        expect(result.current.state.status).toBe('configured');
      });
      await act(async () => {
        await result.current.offloadContactsFromRadio();
      });

      const batchCalls = vi.mocked(window.electronAPI.db.saveMeshcoreContactsBatch).mock.calls;
      // Connect sync plus offload; every batch names the travel bucket, none falls back to Home.
      expect(batchCalls.length).toBeGreaterThanOrEqual(2);
      for (const call of batchCalls) expect(call[2]).toBe(travelMc);
      expect(window.electronAPI.db.markAllMeshcoreContactsOffRadio).toHaveBeenCalledWith(travelMc);
    } finally {
      setMeshProfileState({ profiles: [], activeProfileId: null, loaded: false });
    }
  });
});
