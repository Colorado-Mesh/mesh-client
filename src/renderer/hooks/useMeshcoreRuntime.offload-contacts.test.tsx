/**
 * Regression: offload must persist radio contact pubkeys to SQLite before removeContact.
 */
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { bytesToHex } from '@/shared/hexBytes';
import { meshProfileMtMcIdentityIds } from '@/shared/meshProfileIdentityIds';
import { touch } from '@/shared/touch';

import { getIdentityIdForProtocol } from '../lib/identityByProtocol';
import { getIdentityNode } from '../lib/identityStoreReads';
import { enqueueNodeWrite, flushNodeWrites } from '../lib/ingest/coalescedNodeWrites';
import type * as CapacityPush from '../lib/meshcore/meshcoreContactCapacityPush';
import {
  handleMeshcoreContactsFullPush,
  isMeshcoreAutoOffloadInFlight,
  isMeshcoreFirmwareContactsFullActive,
  maybeRequestMeshcoreAutoOffloadForError,
  requestMeshcoreAutoOffload,
  resetMeshcoreContactCapacityPushForTests,
  writeMeshcoreAutoOffloadWhenFull,
} from '../lib/meshcore/meshcoreContactCapacityPush';
import type * as PathUpdated from '../lib/meshcore/meshcorePathUpdatedRuntime';
import type * as RadioChatSync from '../lib/meshcore/meshcoreRadioChatSync';
import { isMeshcoreOffloadAbortError } from '../lib/meshcoreOffload';
import { pubkeyToNodeId } from '../lib/meshcoreUtils';
import { ensureMeshProfileIdentitiesForProfile } from '../lib/meshProfiles/ensureMeshProfileIdentities';
import { setMeshProfileState } from '../lib/meshProfiles/meshProfileStore';

type OffloadRunner = CapacityPush.MeshcoreContactsFullOffloadRunner;

const offloadRunners = vi.hoisted(() => [] as (OffloadRunner | null)[]);
/** The contact lists that were checked for a full radio: number of contacts, complete. */
const countChecks = vi.hoisted(() => [] as [number, boolean][]);

vi.mock('../lib/meshcore/meshcoreContactCapacityPush', async (importOriginal) => {
  const actual = await importOriginal<typeof CapacityPush>();
  return {
    ...actual,
    registerMeshcoreContactsFullOffloadRunner: (runner: OffloadRunner | null) => {
      offloadRunners.push(runner);
      actual.registerMeshcoreContactsFullOffloadRunner(runner);
    },
    maybeRequestMeshcoreAutoOffloadForCount: (count: number, complete: boolean) => {
      countChecks.push([count, complete]);
      return actual.maybeRequestMeshcoreAutoOffloadForCount(count, complete);
    },
  };
});

vi.mock('../lib/meshcore/meshcorePathUpdatedRuntime', async (importOriginal) => ({
  ...(await importOriginal<typeof PathUpdated>()),
  MESHCORE_PATH_UPDATED_CONTACTS_REBUILD_DEBOUNCE_MS: 20,
}));

vi.mock('../lib/meshcore/meshcoreRadioChatSync', async (importOriginal) => ({
  ...(await importOriginal<typeof RadioChatSync>()),
  readRadioChannels: () =>
    Promise.resolve([{ channelIdx: 0, name: 'Public', secret: new Uint8Array(16) }]),
}));

vi.mock('../components/Toast', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  pushAppToast: vi.fn(),
}));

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

/** Contact table size the radio reports; null on firmware that does not report it. */
const radioMax = vi.hoisted(() => ({ contacts: null as number | null }));
/** How many contacts of a list get lost on the way to the app. */
const lost = vi.hoisted(() => ({ contacts: 0 }));
/** Tells the app that the radio learned a route to a contact (code 0x81). */
const pathUpdated = vi.hoisted((): { push: (contact: { publicKey: Uint8Array }) => void } => ({
  push: () => {},
}));

const offloadCallOrder: string[] = [];
const getContactsMock = vi.fn();
const getSelfInfoMock = vi.fn();
const removeContactMock = vi.fn();

vi.mock('@liamcottle/meshcore.js', () => {
  class MockWebSerialConnection {
    constructor(port: unknown) {
      touch(port);
    }
    private listStart: (start: { count: number }) => void = () => {};
    on(event: string | number, cb: (data: never) => void) {
      if (event === 2) this.listStart = cb as typeof this.listStart;
      if (event === 129) pathUpdated.push = cb as typeof pathUpdated.push;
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
    getContacts = async () => {
      const contacts = (await getContactsMock()) as unknown[];
      this.listStart({ count: contacts.length });
      return contacts.slice(lost.contacts);
    };
    removeContact = removeContactMock;
    getChannels = vi
      .fn()
      .mockResolvedValue([{ channelIdx: 0, name: 'Public', secret: new Uint8Array(16) }]);
    deviceQuery = vi.fn().mockImplementation(() =>
      Promise.resolve({
        firmwareVer: 1,
        firmware_build_date: 'test',
        manufacturerModel: 'test',
        maxContacts: radioMax.contacts,
      }),
    );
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

import { pushAppToast } from '../components/Toast';
import i18n from '../lib/i18n';
import { useMeshcoreRuntime } from '../runtime/useMeshcoreRuntime';
import { upsertNode, useNodeStore } from '../stores/nodeStore';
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
      await expect(runner(() => true)).resolves.toBe(0);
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

/** `count` contacts as the radio lists them, without the own node. */
function radioContacts(count: number, flags: (index: number) => number = () => 0) {
  return Array.from({ length: count }, (_, i) => {
    const publicKey = new Uint8Array(32).fill(0x11);
    publicKey[0] = i & 0xff;
    publicKey[1] = (i >> 8) & 0xff;
    return {
      publicKey,
      type: 2,
      advName: `Repeater ${i}`,
      lastAdvert: 1_700_000_000,
      advLat: 0,
      advLon: 0,
      flags: flags(i),
      outPathLen: 0,
      outPath: new Uint8Array(0),
    };
  });
}

describe('automatic offload', () => {
  /** What the radio holds: a removal takes the contact out of the next list. */
  let onRadio: ReturnType<typeof radioContacts> = [];

  async function connectWith(contacts: ReturnType<typeof radioContacts>, max: number | null) {
    radioMax.contacts = max;
    // The radio fills up after the connect: a full list at connect starts an offload by itself.
    onRadio = [];
    Object.defineProperty(navigator, 'serial', {
      configurable: true,
      value: { requestPort: vi.fn().mockResolvedValue(makeMockSerialPort()) },
    });
    const { result } = renderHook(() => useMeshcoreRuntime());
    await act(async () => {
      await result.current.connect('serial');
    });
    await waitFor(() => {
      expect(result.current.state.status).toBe('configured');
    });
    onRadio = contacts;
    removeContactMock.mockClear();
    vi.mocked(pushAppToast).mockClear();
    return result;
  }

  async function offloadDone(start: () => void) {
    await act(async () => {
      start();
      await vi.waitFor(() => {
        expect(isMeshcoreAutoOffloadInFlight()).toBe(false);
      });
    });
  }

  beforeEach(() => {
    resetMeshcoreRuntimeElectronMocks();
    resetMeshcoreContactCapacityPushForTests();
    writeMeshcoreAutoOffloadWhenFull(true);
    useNodeStore.setState({ nodes: {} });
    getSelfInfoMock.mockResolvedValue({
      name: 'SelfRadio',
      publicKey: SELF_PUBKEY,
      type: 1,
      txPower: 22,
      radioFreq: 902_000_000,
    });
    getContactsMock.mockReset();
    getContactsMock.mockImplementation(() => Promise.resolve([...onRadio]));
    removeContactMock.mockReset();
    removeContactMock.mockImplementation((publicKey: Uint8Array) => {
      onRadio = onRadio.filter((c) => pubkeyToNodeId(c.publicKey) !== pubkeyToNodeId(publicKey));
      return Promise.resolve();
    });
    vi.mocked(window.electronAPI.db.saveMeshcoreContactsBatch).mockReset();
    vi.mocked(window.electronAPI.db.saveMeshcoreContactsBatch).mockImplementation((rows) =>
      Promise.resolve(rows.length),
    );
    vi.mocked(window.electronAPI.db.offloadAllMeshcoreContacts).mockClear();
    vi.mocked(window.electronAPI.db.markMeshcoreContactOffRadio).mockReset();
    vi.mocked(window.electronAPI.db.markMeshcoreContactOffRadio).mockResolvedValue({ changes: 1 });
    vi.mocked(window.electronAPI.db.getNodes).mockResolvedValue([]);
  });

  afterEach(() => {
    writeMeshcoreAutoOffloadWhenFull(false);
    resetMeshcoreContactCapacityPushForTests();
    radioMax.contacts = null;
    lost.contacts = 0;
  });

  /** The user stars one contact while the rows are saved, another one while the radio removes. */
  function starDuringOffload(app: Awaited<ReturnType<typeof connectWith>>, ids: number[]) {
    for (const nodeId of ids) upsertNode(getIdentityIdForProtocol('meshcore')!, { nodeId });
    const star = (nodeId: number) => app.current.setNodeFavorited(nodeId, true);
    vi.mocked(window.electronAPI.db.saveMeshcoreContactsBatch).mockImplementationOnce(
      async (rows) => {
        await star(ids[0]);
        return rows.length;
      },
    );
    const removeFromRadio = removeContactMock.getMockImplementation()!;
    removeContactMock.mockImplementationOnce(async (publicKey: Uint8Array) => {
      await star(ids[1]);
      await removeFromRadio(publicKey);
    });
  }

  it('removes nothing when the radio answers "table full" with 33 of 350 contacts', async () => {
    await connectWith(radioContacts(33), 350);

    await offloadDone(() => {
      maybeRequestMeshcoreAutoOffloadForError({ errCode: 3 });
    });

    expect(removeContactMock).not.toHaveBeenCalled();
    expect(onRadio).toHaveLength(33);
    // The list showed that the table is not full, so the panel must not say so.
    expect(isMeshcoreFirmwareContactsFullActive()).toBe(false);
    expect(pushAppToast).not.toHaveBeenCalled();
  });

  it('keeps favorites when the table is full, and marks only what left the radio', async () => {
    const contacts = radioContacts(95, (i) => (i === 3 ? 0x01 : i === 4 ? 0x02 : 0));
    const ids = contacts.map((c) => pubkeyToNodeId(c.publicKey));
    const starredInApp = ids[5];
    const refused = ids[6];
    await connectWith(contacts, 100);
    vi.mocked(window.electronAPI.db.getMeshcoreContacts).mockResolvedValue(
      contacts.map((c, i) => ({
        node_id: ids[i],
        public_key: bytesToHex(c.publicKey),
        adv_name: c.advName,
        contact_type: c.type,
        favorited: ids[i] === starredInApp ? 1 : 0,
      })),
    );
    const removeFromRadio = removeContactMock.getMockImplementation()!;
    removeContactMock.mockImplementation((publicKey: Uint8Array) =>
      pubkeyToNodeId(publicKey) === refused
        ? Promise.reject(new Error('refused'))
        : removeFromRadio(publicKey),
    );

    await offloadDone(() => {
      requestMeshcoreAutoOffload('firmware_full');
    });

    // Index 4 has another flag (telemetry), which does not make it a favorite.
    expect(onRadio.map((c) => pubkeyToNodeId(c.publicKey))).toEqual([
      ids[3],
      starredInApp,
      refused,
    ]);
    const marked = vi
      .mocked(window.electronAPI.db.markMeshcoreContactOffRadio)
      .mock.calls.map(([, hex]) => hex);
    expect(marked).toHaveLength(92);
    for (const kept of onRadio) expect(marked).not.toContain(bytesToHex(kept.publicKey));
    // That call marks every row, also those of the contacts that stay.
    expect(window.electronAPI.db.offloadAllMeshcoreContacts).not.toHaveBeenCalled();
    expect(pushAppToast).toHaveBeenLastCalledWith(
      i18n.t('radioPanel.offloadedContacts', { count: 92 }),
      'success',
    );
  });

  it('keeps a contact that is starred while the others are saved or removed', async () => {
    const contacts = radioContacts(95);
    const starred = [3, 4].map((i) => pubkeyToNodeId(contacts[i].publicKey));
    starDuringOffload(await connectWith(contacts, 100), starred);

    await offloadDone(() => {
      requestMeshcoreAutoOffload('firmware_full');
    });

    expect(onRadio.map((c) => pubkeyToNodeId(c.publicKey))).toEqual(starred);
    expect(pushAppToast).toHaveBeenLastCalledWith(
      i18n.t('radioPanel.offloadedContacts', { count: 93 }),
      'success',
    );
  });

  it.each([
    { when: 'before', flush: () => Promise.resolve() },
    { when: 'after', flush: () => flushNodeWrites() },
  ])('keeps a contact that is starred $when an older update of it is stored', async ({ flush }) => {
    const contacts = radioContacts(95);
    const [first, heard] = contacts.map((c) => pubkeyToNodeId(c.publicKey));
    const app = await connectWith(contacts, 100);
    const identityId = getIdentityIdForProtocol('meshcore')!;
    upsertNode(identityId, { nodeId: heard });
    const removeFromRadio = removeContactMock.getMockImplementation()!;
    removeContactMock.mockImplementationOnce(async (publicKey: Uint8Array) => {
      expect(pubkeyToNodeId(publicKey)).toBe(first);
      // A packet of the contact waits to be stored when the user stars it.
      enqueueNodeWrite(identityId, { nodeId: heard, favorited: false, snr: 5 });
      await app.current.setNodeFavorited(heard, true);
      await flush();
      await removeFromRadio(publicKey);
    });

    await offloadDone(() => {
      requestMeshcoreAutoOffload('firmware_full');
    });
    await flushNodeWrites();

    expect(onRadio.map((c) => pubkeyToNodeId(c.publicKey))).toEqual([heard]);
    expect(getIdentityNode(identityId, heard)?.favorited).toBe(true);
  });

  it('removes nothing and goes on reporting a full radio when contacts get lost', async () => {
    await connectWith(radioContacts(95), 100);
    lost.contacts = 60;

    await offloadDone(() => {
      requestMeshcoreAutoOffload('firmware_full');
    });

    expect(onRadio).toHaveLength(95);
    expect(isMeshcoreFirmwareContactsFullActive()).toBe(true);
    expect(pushAppToast).not.toHaveBeenCalled();
  });

  it('runs as soon as a complete list shows the full radio', async () => {
    const app = await connectWith(radioContacts(95), 100);
    lost.contacts = 60;
    await offloadDone(() => {
      requestMeshcoreAutoOffload('firmware_full');
    });
    lost.contacts = 0;

    await act(() => app.current.refreshContacts());

    await waitFor(() => {
      expect(onRadio).toEqual([]);
    });
  });

  it.each(
    [
      {
        source: 'a refresh',
        read: (app: Awaited<ReturnType<typeof connectWith>>) => app.current.refreshContacts(),
      },
      {
        source: 'a chat sync',
        read: (app: Awaited<ReturnType<typeof connectWith>>) => app.current.syncRadioChats(),
      },
      {
        source: 'a new connection',
        read: async (app: Awaited<ReturnType<typeof connectWith>>) => {
          await app.current.disconnect();
          await app.current.connect('serial');
        },
      },
      {
        source: 'a path update',
        read: () => {
          pathUpdated.push(onRadio[0]);
          return Promise.resolve();
        },
      },
    ].flatMap((list) => [
      { ...list, missing: 0, full: false },
      { ...list, missing: 1, full: true },
    ]),
  )(
    'the list of $source without $missing of its contacts leaves the full flag $full',
    async ({ read, missing, full }) => {
      writeMeshcoreAutoOffloadWhenFull(false);
      const app = await connectWith(radioContacts(33), 100);
      handleMeshcoreContactsFullPush();
      lost.contacts = missing;
      countChecks.length = 0;

      await act(() => read(app));

      await waitFor(() => {
        expect(countChecks).toEqual([[33 - missing, missing === 0]]);
      });
      expect(isMeshcoreFirmwareContactsFullActive()).toBe(full);
    },
  );

  it('keeps reporting a full radio when only favorites are on it', async () => {
    await connectWith(
      radioContacts(95, () => 0x01),
      100,
    );

    await offloadDone(() => {
      requestMeshcoreAutoOffload('firmware_full');
    });

    expect(removeContactMock).not.toHaveBeenCalled();
    expect(isMeshcoreFirmwareContactsFullActive()).toBe(true);
  });

  it('removes nothing when the favorites cannot be read', async () => {
    await connectWith(radioContacts(95), 100);
    vi.mocked(window.electronAPI.db.getMeshcoreContacts).mockRejectedValue(new Error('locked'));

    await offloadDone(() => {
      requestMeshcoreAutoOffload('firmware_full');
    });

    expect(removeContactMock).not.toHaveBeenCalled();
  });

  it('the Offload button still removes every contact, favorites too', async () => {
    const contacts = radioContacts(5, () => 0x01);
    const result = await connectWith(contacts, 350);
    starDuringOffload(
      result,
      [3, 4].map((i) => pubkeyToNodeId(contacts[i].publicKey)),
    );

    await act(async () => {
      await expect(result.current.offloadContactsFromRadio()).resolves.toBe(5);
    });

    expect(onRadio).toEqual([]);
  });
});
