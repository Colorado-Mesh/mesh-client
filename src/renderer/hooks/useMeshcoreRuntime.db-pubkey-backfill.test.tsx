/**
 * Regression: buildNodesFromContacts clears pubKeyMapRef and refills from getContacts() only.
 * Contacts persisted in SQLite (but omitted from a given device snapshot) must still backfill
 * pub keys so DM send can resolve the destination pubkey.
 */
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { touch } from '@/shared/touch';

import { pubkeyToNodeId } from '../lib/meshcoreUtils';

vi.spyOn(console, 'warn').mockImplementation(() => {});
vi.spyOn(console, 'error').mockImplementation(() => {});

const MOCK_ACK_CRC = 1;
const MOCK_PUBKEY_FILL_VALUE = 0xcd;
const MOCK_USB_VENDOR_ID = 0x1234;
const MOCK_USB_PRODUCT_ID = 0x5678;
const MOCK_LAST_ADVERT_TIMESTAMP = 1_700_000_000;

const sendTextMessageMock = vi.fn().mockResolvedValue({
  expectedAckCrc: MOCK_ACK_CRC,
  estTimeout: 30_000,
});
const sendCommandSendTxtMsgMock = vi.fn();
const getContactsMock = vi.fn().mockResolvedValue([]);
const getSelfInfoMock = vi.fn();

vi.mock('@liamcottle/meshcore.js', () => {
  class MockWebSerialConnection {
    private readonly listeners = new Map<string | number, Set<(...args: unknown[]) => void>>();
    constructor(port: unknown) {
      touch(port);
    }
    on(event: string | number, cb: (...args: unknown[]) => void) {
      touch(event);
      touch(cb);
      const set = this.listeners.get(event) ?? new Set();
      set.add(cb);
      this.listeners.set(event, set);
      return undefined;
    }
    off(event: string | number, cb: (...args: unknown[]) => void) {
      touch(event);
      touch(cb);
      this.listeners.get(event)?.delete(cb);
      return undefined;
    }
    once(event: string | number, cb: (...args: unknown[]) => void) {
      this.on(event, cb);
      return undefined;
    }
    emit(event: string | number, ...args: unknown[]) {
      touch(event);
      touch(args);
      for (const cb of [...(this.listeners.get(event) ?? [])]) cb(...args);
      return undefined;
    }
    close = vi.fn().mockResolvedValue(undefined);
    getSelfInfo = getSelfInfoMock;
    getContacts = async () => {
      const contacts = (await getContactsMock()) as unknown[];
      this.emit(2, { count: contacts.length });
      return contacts;
    };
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
    sendTextMessage = sendTextMessageMock;
    sendCommandSendTxtMsg = sendCommandSendTxtMsgMock.mockImplementation(() => {
      this.emit(6, { expectedAckCrc: MOCK_ACK_CRC, estTimeout: 30_000 });
      return Promise.resolve();
    });
    sendCommandSendChannelTxtMsg = vi.fn(() => {
      this.emit(0);
      return Promise.resolve();
    });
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

/** Pubkey whose XOR-folded node id is non-zero (matches import-contacts tests). */
const PEER_PUBKEY_HEX = '0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20';

function pubKeyBytesFromHex(hex: string): Uint8Array {
  const b = new Uint8Array(32);
  for (let i = 0; i < 32; i++) {
    b[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return b;
}

const PEER_NODE_ID = pubkeyToNodeId(pubKeyBytesFromHex(PEER_PUBKEY_HEX));
const SELF_PUBKEY = new Uint8Array(32).fill(MOCK_PUBKEY_FILL_VALUE);
const MY_NODE_ID = pubkeyToNodeId(SELF_PUBKEY);

function makeMockSerialPort() {
  return {
    open: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
    getInfo: vi
      .fn()
      .mockReturnValue({ usbVendorId: MOCK_USB_VENDOR_ID, usbProductId: MOCK_USB_PRODUCT_ID }),
  };
}

describe('useMeshcoreRuntime DB pubkey backfill for DM send', () => {
  beforeEach(() => {
    resetMeshcoreRuntimeElectronMocks();
    getContactsMock.mockClear();
    sendTextMessageMock.mockClear();
    sendCommandSendTxtMsgMock.mockClear();
    getSelfInfoMock.mockClear();
    getContactsMock.mockResolvedValue([]);
    sendTextMessageMock.mockResolvedValue({ expectedAckCrc: MOCK_ACK_CRC, estTimeout: 30_000 });
    getSelfInfoMock.mockResolvedValue({
      name: 'SelfRadio',
      publicKey: SELF_PUBKEY,
      type: 1,
      txPower: 22,
      radioFreq: 902_000_000,
    });
    vi.mocked(window.electronAPI.db.getMeshcoreMessagesForHydration).mockResolvedValue([]);
    vi.mocked(window.electronAPI.db.getMeshcoreContacts).mockResolvedValue([
      {
        node_id: PEER_NODE_ID,
        public_key: PEER_PUBKEY_HEX,
        adv_name: 'PeerFromDb',
        contact_type: 1,
        last_advert: MOCK_LAST_ADVERT_TIMESTAMP,
        adv_lat: null,
        adv_lon: null,
        last_snr: null,
        last_rssi: null,
        favorited: 0,
        nickname: null,
      },
    ]);
  });

  it('allows sendMessage DM when getContacts is empty but SQLite has a full pubkey', async () => {
    const port = makeMockSerialPort();
    Object.defineProperty(navigator, 'serial', {
      configurable: true,
      value: {
        requestPort: vi.fn().mockResolvedValue(port),
      },
    });

    const { result } = renderHook(() => useMeshcoreRuntime());

    await act(async () => {
      await result.current.connect('serial');
    });

    await waitFor(() => {
      expect(result.current.state.status).toBe('configured');
    });

    expect(result.current.nodes.has(PEER_NODE_ID)).toBe(true);

    await act(async () => {
      await result.current.sendMessage('hello-dm', 0, PEER_NODE_ID);
    });

    expect(sendCommandSendTxtMsgMock).toHaveBeenCalledTimes(1);
    const call0 = sendCommandSendTxtMsgMock.mock.calls[0];
    expect(call0).toBeDefined();
    expect(call0?.[4]).toBe('hello-dm');
    expect(call0?.[3]).toEqual(pubKeyBytesFromHex(PEER_PUBKEY_HEX));
    expect(call0?.[2]).toEqual(expect.any(Number));

    await waitFor(() => {
      expect(window.electronAPI.db.saveMeshcoreMessage).toHaveBeenCalled();
    });
    expect(vi.mocked(window.electronAPI.db.saveMeshcoreMessage)).toHaveBeenCalledWith(
      expect.objectContaining({
        channel_idx: -1,
        payload: 'hello-dm',
        to_node: PEER_NODE_ID,
      }),
    );
  });

  it('refreshContacts backfills pubkeys from SQLite when radio returns no contacts', async () => {
    const port = makeMockSerialPort();
    Object.defineProperty(navigator, 'serial', {
      configurable: true,
      value: {
        requestPort: vi.fn().mockResolvedValue(port),
      },
    });

    const { result } = renderHook(() => useMeshcoreRuntime());

    await act(async () => {
      await result.current.connect('serial');
    });

    await waitFor(() => {
      expect(result.current.state.status).toBe('configured');
    });

    sendTextMessageMock.mockClear();
    sendCommandSendTxtMsgMock.mockClear();
    vi.mocked(window.electronAPI.db.markAllMeshcoreContactsOffRadio).mockClear();

    await act(async () => {
      await result.current.refreshContacts();
    });

    expect(window.electronAPI.db.markAllMeshcoreContactsOffRadio).not.toHaveBeenCalled();
    expect(window.electronAPI.db.saveMeshcoreContactsBatch).toHaveBeenCalledWith(
      [],
      expect.any(String),
      expect.any(String),
    );
    expect(window.electronAPI.db.getMeshcoreContacts).toHaveBeenCalled();

    await act(async () => {
      await result.current.sendMessage('after-refresh-dm', 0, PEER_NODE_ID);
    });

    expect(sendCommandSendTxtMsgMock).toHaveBeenCalledTimes(1);
    expect(sendCommandSendTxtMsgMock.mock.calls[0]?.[3]).toEqual(
      pubKeyBytesFromHex(PEER_PUBKEY_HEX),
    );
  });
});

describe('useMeshcoreRuntime DM reply (wire + persistence)', () => {
  const contactRow = {
    node_id: PEER_NODE_ID,
    public_key: PEER_PUBKEY_HEX,
    adv_name: 'PeerFromDb',
    contact_type: 1,
    last_advert: MOCK_LAST_ADVERT_TIMESTAMP,
    adv_lat: null,
    adv_lon: null,
    last_snr: null,
    last_rssi: null,
    favorited: 0,
    nickname: null,
  };

  const dmParentFromPeer = {
    id: 1,
    sender_id: PEER_NODE_ID,
    sender_name: 'Alice',
    payload: 'parent line',
    channel_idx: -1,
    timestamp: 1_700_000_000_000,
    status: 'acked',
    packet_id: 77_777,
    emoji: null as number | null,
    reply_id: null as number | null,
    to_node: MY_NODE_ID,
    received_via: 'rf' as const,
  };

  function resetMocksAndBaseContacts(messagesFromDb: (typeof dmParentFromPeer)[]) {
    resetMeshcoreRuntimeElectronMocks();
    getContactsMock.mockClear();
    sendTextMessageMock.mockClear();
    sendCommandSendTxtMsgMock.mockClear();
    getSelfInfoMock.mockClear();
    getContactsMock.mockResolvedValue([]);
    sendTextMessageMock.mockResolvedValue({ expectedAckCrc: MOCK_ACK_CRC, estTimeout: 30_000 });
    getSelfInfoMock.mockResolvedValue({
      name: 'SelfRadio',
      publicKey: SELF_PUBKEY,
      type: 1,
      txPower: 22,
      radioFreq: 902_000_000,
    });
    vi.mocked(window.electronAPI.db.getMeshcoreIdentityHydration).mockResolvedValue({
      contacts: [contactRow],
      nodes: [],
      hopHistory: [],
      messages: messagesFromDb,
    });
    // Connect-time pubkey backfill still reads contacts via the dedicated IPC.
    vi.mocked(window.electronAPI.db.getMeshcoreContacts).mockResolvedValue([contactRow]);
  }

  it('prefixes DM text with @[sender_name] when replyId matches a hydrated DM parent', async () => {
    resetMocksAndBaseContacts([dmParentFromPeer]);
    const port = makeMockSerialPort();
    Object.defineProperty(navigator, 'serial', {
      configurable: true,
      value: {
        requestPort: vi.fn().mockResolvedValue(port),
      },
    });

    const { result } = renderHook(() => useMeshcoreRuntime());

    await waitFor(() => {
      expect(result.current.messages.length).toBe(1);
    });

    await act(async () => {
      await result.current.connect('serial');
    });

    await waitFor(() => {
      expect(result.current.state.status).toBe('configured');
    });

    await act(async () => {
      await result.current.sendMessage('hi', 0, PEER_NODE_ID, 77_777);
    });

    expect(sendCommandSendTxtMsgMock).toHaveBeenCalledWith(
      0,
      0,
      expect.any(Number),
      pubKeyBytesFromHex(PEER_PUBKEY_HEX),
      '@[Alice] hi',
    );

    await waitFor(() => {
      expect(
        vi.mocked(window.electronAPI.db.saveMeshcoreMessage).mock.calls.length,
      ).toBeGreaterThan(0);
    });
    expect(vi.mocked(window.electronAPI.db.saveMeshcoreMessage)).toHaveBeenCalledWith(
      expect.objectContaining({
        channel_idx: -1,
        reply_id: 77_777,
        payload: 'hi',
        to_node: PEER_NODE_ID,
      }),
    );
  });

  it('sends plain DM payload when replyId does not match any thread message', async () => {
    resetMocksAndBaseContacts([]);
    const port = makeMockSerialPort();
    Object.defineProperty(navigator, 'serial', {
      configurable: true,
      value: {
        requestPort: vi.fn().mockResolvedValue(port),
      },
    });

    const { result } = renderHook(() => useMeshcoreRuntime());

    await waitFor(() => {
      expect(window.electronAPI.db.getMeshcoreIdentityHydration).toHaveBeenCalled();
    });

    await act(async () => {
      await result.current.connect('serial');
    });

    await waitFor(() => {
      expect(result.current.state.status).toBe('configured');
    });

    await act(async () => {
      await result.current.sendMessage('hi', 0, PEER_NODE_ID, 99_999);
    });

    expect(sendCommandSendTxtMsgMock).toHaveBeenCalledWith(
      0,
      0,
      expect.any(Number),
      pubKeyBytesFromHex(PEER_PUBKEY_HEX),
      'hi',
    );

    await waitFor(() => {
      expect(
        vi.mocked(window.electronAPI.db.saveMeshcoreMessage).mock.calls.length,
      ).toBeGreaterThan(0);
    });
    expect(vi.mocked(window.electronAPI.db.saveMeshcoreMessage)).toHaveBeenCalledWith(
      expect.objectContaining({
        channel_idx: -1,
        reply_id: null,
        payload: 'hi',
      }),
    );
  });
});
