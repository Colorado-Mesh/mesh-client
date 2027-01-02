/**
 * What the app does when a Meshtastic link closes while the radio still owes it answers. Runs the
 * real runtime and the real @meshtastic/core on a simulated TCP, Bluetooth or USB radio.
 */
import { create, fromBinary, toBinary } from '@bufbuild/protobuf';
import { Protobuf } from '@meshtastic/core';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';

import { getIdentityIdForProtocol } from '../lib/identityByProtocol';
import { getIdentityChatMessages } from '../lib/identityStoreReads';
import { setMeshProfileState } from '../lib/meshProfiles/meshProfileStore';
import { switchMeshProfile } from '../lib/meshProfiles/switchMeshProfile';
import { isMeshtasticSendCutOff } from '../lib/meshtastic/meshtasticApplyErrorMessage';
import { ensureOfflineProtocolIdentities } from '../lib/offlineProtocolIdentities';
import { sendChatOnIdentity } from '../lib/sendChatOnIdentity';
import {
  isSerialPostWakeUntrusted,
  resetSerialDeliveryHealthForTests,
} from '../lib/serialDeliveryHealth';
import { UsbRadio } from '../lib/usbRadioTestHelpers';
import { useMeshtasticRuntime } from '../runtime/useMeshtasticRuntime';
import { useMessageStore } from '../stores/messageStore';

const { Channel, Mesh, Portnums } = Protobuf;
const RADIO = 0x1000000a;
const CONTACT = 0x10000011;
/** MQTT takes its messages too. */
const CHANNEL = {
  index: 0,
  role: Channel.Channel_Role.PRIMARY,
  settings: { name: 'LongFast', psk: new Uint8Array(16).fill(7), uplinkEnabled: true },
};

/** The parts of what the app writes that the radio reads. */
interface ToRadio {
  payloadVariant:
    | { case: 'wantConfigId'; value: number }
    | {
        case: 'packet';
        value: {
          id: number;
          payloadVariant:
            | { case: 'decoded'; value: { portnum: number; payload: Uint8Array } }
            | { case: 'encrypted' };
        };
      }
    | { case: 'heartbeat' };
}

/** The far end of a TCP, a Bluetooth and a USB link, with one radio behind it. */
class SimulatedRadio {
  reachable = true;
  closesDuringSetup = false;
  acknowledges = true;
  /** Sends its status after each request. */
  sendsStatus = false;
  /** When the app opened the link. */
  readonly opens: number[] = [];
  /** Texts that reached the radio. */
  readonly received: string[] = [];
  private open = false;
  private readonly usb = new UsbRadio('radio', 0x1001);
  private readonly onData = new Set<(bytes: Uint8Array) => void>();
  private readonly onClosed = new Set<() => void>();

  constructor() {
    const { tcp } = window.electronAPI.meshtastic;
    vi.mocked(tcp.connect).mockImplementation(() => {
      this.opens.push(Date.now());
      if (!this.reachable) return Promise.reject(new Error('connect ECONNREFUSED'));
      this.open = true;
      return Promise.resolve();
    });
    vi.mocked(tcp.disconnect).mockImplementation(() => {
      this.open = false;
      return Promise.resolve();
    });
    vi.mocked(tcp.write).mockImplementation((frame) => {
      if (!this.open) return Promise.reject(new Error('no active socket'));
      this.read(new Uint8Array(frame).subarray(4));
      return Promise.resolve();
    });
    vi.mocked(tcp.onData).mockImplementation((cb) => {
      this.onData.add(cb);
      return () => this.onData.delete(cb);
    });
    vi.mocked(tcp.onDisconnected).mockImplementation((cb) => {
      this.onClosed.add(cb);
      return () => this.onClosed.delete(cb);
    });
    const api = window.electronAPI;
    vi.mocked(api.connectGatt).mockImplementation(() => {
      this.opens.push(Date.now());
      this.open = true;
      return Promise.resolve({ ok: true });
    });
    vi.mocked(api.disconnectGatt).mockImplementation(() => {
      this.open = false;
      return Promise.resolve();
    });
    vi.mocked(api.isGattConnected).mockImplementation(() => Promise.resolve(this.open));
    vi.mocked(api.gattToRadio).mockImplementation((_session, bytes) => {
      if (!this.open) return Promise.reject(new Error('GATT server is disconnected'));
      this.read(new Uint8Array(bytes));
      return Promise.resolve();
    });
    vi.mocked(api.onGattFromRadio).mockImplementation((cb) => {
      const withoutHeader = (frame: Uint8Array) => {
        cb({ sessionId: 'meshtastic', bytes: frame.subarray(4) });
      };
      this.onData.add(withoutHeader);
      return () => this.onData.delete(withoutHeader);
    });
    vi.mocked(api.onGattDisconnected).mockImplementation((cb) => {
      const closed = () => {
        cb('meshtastic');
      };
      this.onClosed.add(closed);
      return () => this.onClosed.delete(closed);
    });
    const { usb } = this;
    const openPort = usb.open.bind(usb);
    usb.open = () => {
      this.opens.push(Date.now());
      if (!this.reachable) return Promise.reject(new DOMException('Failed', 'NetworkError'));
      this.open = true;
      return openPort();
    };
    usb.hear = (bytes) => {
      this.read(bytes.subarray(bytes.indexOf(0x94) + 4));
    };
    this.onData.add((frame) => {
      usb.send(frame);
    });
    Object.defineProperty(navigator, 'serial', {
      configurable: true,
      value: {
        getPorts: () => Promise.resolve(this.reachable ? [usb] : []),
        requestPort: () => Promise.resolve(usb),
      },
    });
  }

  dropLink(): void {
    if (!this.open) return;
    this.open = false;
    if (this.usb.state === 'open') this.usb.unplug();
    for (const cb of [...this.onClosed]) cb();
  }

  announceReboot(): void {
    this.write({ case: 'rebooted', value: true });
  }

  private read(bytes: Uint8Array): void {
    const { payloadVariant } = fromBinary(Mesh.ToRadioSchema, bytes) as unknown as ToRadio;
    if (payloadVariant.case === 'wantConfigId') {
      this.write({ case: 'myInfo', value: { myNodeNum: RADIO } });
      if (this.closesDuringSetup) {
        setTimeout(() => {
          this.dropLink();
        }, 50);
        return;
      }
      this.write({ case: 'channel', value: CHANNEL });
      this.write({ case: 'configCompleteId', value: payloadVariant.value });
    }
    if (payloadVariant.case !== 'packet') return;
    if (this.sendsStatus) this.write({ case: 'queueStatus', value: { free: 16, maxlen: 16 } });
    const { id, payloadVariant: content } = payloadVariant.value;
    if (content.case !== 'decoded') return;
    if (content.value.portnum !== Portnums.PortNum.TEXT_MESSAGE_APP) return;
    this.received.push(new TextDecoder().decode(content.value.payload));
    if (!this.acknowledges) return;
    const ack = create(Mesh.RoutingSchema, {
      variant: { case: 'errorReason', value: Mesh.Routing_Error.NONE },
    });
    this.write({
      case: 'packet',
      value: {
        from: CONTACT,
        to: RADIO,
        payloadVariant: {
          case: 'decoded',
          value: {
            portnum: Portnums.PortNum.ROUTING_APP,
            payload: toBinary(Mesh.RoutingSchema, ack),
            requestId: id,
          },
        },
      },
    });
  }

  private write(payloadVariant: { case: string; value: unknown }): void {
    const bytes = toBinary(Mesh.FromRadioSchema, create(Mesh.FromRadioSchema, { payloadVariant }));
    const frame = new Uint8Array([0x94, 0xc3, bytes.length >> 8, bytes.length & 0xff, ...bytes]);
    for (const cb of [...this.onData]) cb(frame);
  }
}

describe('useMeshtasticRuntime when the link closes', () => {
  let radio: SimulatedRadio;
  let app: { current: ReturnType<typeof useMeshtasticRuntime> };
  let unmount: () => void;
  let consoleSpies: MockInstance[];
  const unhandled = vi.fn();

  beforeEach(() => {
    localStorage.clear();
    resetSerialDeliveryHealthForTests();
    useMessageStore.setState({ messages: {} });
    ensureOfflineProtocolIdentities();
    consoleSpies = (['error', 'warn', 'log', 'debug', 'info', 'trace'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(() => {}),
    );
    unhandled.mockClear();
    process.on('unhandledRejection', unhandled);
    vi.useFakeTimers();
    radio = new SimulatedRadio();
  });

  afterEach(async () => {
    unmount();
    await advance(1_000);
    vi.useRealTimers();
    process.off('unhandledRejection', unhandled);
    for (const spy of consoleSpies) spy.mockRestore();
    setMeshProfileState({ profiles: [], activeProfileId: null, loaded: false });
  });

  const advance = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });

  /** Connects like the user does. Returns what is called when that connect fails. */
  async function connect(link: 'tcp' | 'ble' | 'serial' = 'tcp') {
    ({ result: app, unmount } = renderHook(() => useMeshtasticRuntime()));
    const failure = vi.fn();
    void app.current.connect(link, 'radio', 'radio').catch(failure);
    await advance(2_000);
    expect(app.current.state.status).toBe('configured');
    return failure;
  }

  async function send(text: string): Promise<void> {
    const identityId = getIdentityIdForProtocol('meshtastic') ?? '';
    act(() => {
      sendChatOnIdentity(identityId, { text, channelIndex: 0, destination: CONTACT });
    });
    await advance(0);
  }

  function messages(
    identityId = getIdentityIdForProtocol('meshtastic') ?? '',
  ): Record<string, string | undefined> {
    return Object.fromEntries(
      getIdentityChatMessages(identityId).map((message) => [message.payload, message.status]),
    );
  }

  describe.each([
    {
      how: 'is lost',
      close: () => {
        radio.dropLink();
      },
      status: 'reconnecting',
    },
    {
      how: 'is closed by the user',
      close: () => {
        void app.current.disconnect();
      },
      status: 'disconnected',
    },
  ])('and $how', ({ close, status }) => {
    it.each([
      { sent: 'not written yet', afterMs: 100, received: [] },
      { sent: 'written but not acknowledged', afterMs: 700, received: ['one', 'two'] },
    ])('fails messages that are $sent', async ({ afterMs, received }) => {
      await connect();
      radio.acknowledges = false;
      await send('one');
      await send('two');
      await advance(afterMs);
      expect(messages()).toEqual({ one: 'sending', two: 'sending' });
      expect(radio.received).toEqual(received);

      close();
      await advance(1_000);

      expect(messages()).toEqual({ one: 'failed', two: 'failed' });
      expect(app.current.state.status).toBe(status);
      expect(unhandled).not.toHaveBeenCalled();
    });

    it('keeps an acknowledged message acknowledged', async () => {
      await connect();
      await send('one');
      await advance(300);
      expect(messages()).toEqual({ one: 'acked' });

      close();
      await advance(90_000);

      expect(messages()).toEqual({ one: 'acked' });
    });

    it('ends a command that got no answer, and panels can tell that the link cut it off', async () => {
      await connect();
      const cutOff = vi.fn();
      void app.current.reboot(2).catch((err: unknown) => {
        cutOff(isMeshtasticSendCutOff(err));
      });
      await advance(700);
      expect(cutOff).not.toHaveBeenCalled();

      close();
      await advance(1_000);

      expect(cutOff.mock.calls).toEqual([[true]]);
    });
  });

  it.each([
    { reached: 'no message', afterMs: 100, expected: { one: 'failed', two: 'failed' } },
    { reached: 'the first message', afterMs: 300, expected: { one: 'acked', two: 'failed' } },
  ])(
    'ends messages that wait when the mesh profile changes: $reached reached the radio',
    async ({ afterMs, expected }) => {
      vi.mocked(window.electronAPI.meshProfiles.setActive).mockResolvedValue(undefined);
      setMeshProfileState({
        profiles: [
          { id: 'home', name: 'Home', createdAt: 1 },
          { id: 'travel', name: 'Travel', createdAt: 2 },
        ],
        activeProfileId: 'home',
        loaded: true,
      });
      await connect();
      await send('one');
      await send('two');
      await advance(afterMs);
      const home = getIdentityIdForProtocol('meshtastic') ?? '';
      expect(messages(home)).toEqual({ one: 'sending', two: 'sending' });
      const saveStatus = vi.mocked(window.electronAPI.db.updateMessageStatus);
      saveStatus.mockClear();

      const switched = switchMeshProfile('travel');
      await advance(1_000);
      // It ends with modules that load late. Fake time does not wait for them, a next switch does.
      await act(() => switched);

      expect(getIdentityIdForProtocol('meshtastic')).not.toBe(home);
      expect(messages(home)).toEqual(expected);
      expect(saveStatus.mock.calls.map(([id, , status]) => `${id} ${status}`).sort()).toEqual(
        Object.values(expected)
          .map((status) => `${home} ${status}`)
          .sort(),
      );
    },
  );

  it('ends a waiting message in the history in use when another one holds a copy', async () => {
    await connect();
    radio.acknowledges = false;
    await send('one');
    const identityId = getIdentityIdForProtocol('meshtastic') ?? '';
    act(() => {
      useMessageStore.setState(({ messages: histories }) => ({
        messages: { copy: histories[identityId], ...histories },
      }));
    });

    radio.dropLink();
    await advance(1_000);

    expect(messages()).toEqual({ one: 'failed' });
  });

  it('saves that a waiting message failed when the message list no longer holds it', async () => {
    await connect();
    radio.acknowledges = false;
    await send('one');
    const identityId = getIdentityIdForProtocol('meshtastic') ?? '';
    act(() => {
      useMessageStore.setState({ messages: {} });
    });
    const saveStatus = vi.mocked(window.electronAPI.db.updateMessageStatus);
    saveStatus.mockClear();

    radio.dropLink();
    await advance(1_000);

    expect(saveStatus.mock.calls.map(([id, , status]) => [id, status])).toEqual([
      [identityId, 'failed'],
    ]);
  });

  it('stays disconnected without an error when the user disconnects right after a connect', async () => {
    const failure = await connect();

    void app.current.disconnect();
    await advance(200_000);

    expect(app.current.state.status).toBe('disconnected');
    expect(radio.opens).toHaveLength(1);
    expect(failure).not.toHaveBeenCalled();
    expect(unhandled).not.toHaveBeenCalled();
  });

  // The setup call of the library still waits for most of the first minute of a link.
  it.each([
    { link: 'tcp', afterMs: 3_000 },
    { link: 'tcp', afterMs: 75_000 },
    { link: 'ble', afterMs: 3_000 },
    { link: 'serial', afterMs: 3_000 },
  ] as const)(
    'sends the first text over MQTT after the user disconnects $link, $afterMs ms after the connect',
    async ({ link, afterMs }) => {
      const { mqtt } = window.electronAPI;
      await connect(link);
      act(() => {
        vi.mocked(mqtt.onStatus).mock.lastCall?.[0]({
          status: 'connected',
          protocol: 'meshtastic',
        });
      });
      await advance(afterMs);
      vi.mocked(mqtt.publish).mockClear();

      void app.current.disconnect();
      await advance(1_000);
      expect(app.current.state.status).toBe('disconnected');
      await send('one');
      await advance(1_000);

      expect(vi.mocked(mqtt.publish).mock.calls.map(([{ text }]) => text)).toEqual(['one']);
    },
  );

  describe('again, after an automatic reconnect', () => {
    /** Loses the link. Returns how many seconds later the app opens the next one. */
    async function loseLink(): Promise<number> {
      const lostAt = Date.now();
      const opensBefore = radio.opens.length;
      radio.dropLink();
      while (radio.opens.length === opensBefore && Date.now() < lostAt + 90_000) await advance(500);
      return Math.round(((radio.opens[opensBefore] ?? Infinity) - lostAt) / 1_000);
    }

    it('waits longer each time the radio drops soon after its setup, but does not give up', async () => {
      await connect();
      const waits: number[] = [];
      for (let loss = 1; loss <= 8; loss++) {
        waits.push(await loseLink());
        await advance(20_000);
        expect([loss, app.current.state.status]).toEqual([loss, 'configured']);
      }

      expect(waits).toEqual([2, 4, 8, 16, 32, 32, 32, 32]);
      expect(unhandled).not.toHaveBeenCalled();
    });

    it('starts with the shortest wait again when the link had held for a minute', async () => {
      await connect();
      await loseLink();
      await advance(1_000);
      expect(await loseLink()).toBe(4);
      await advance(61_000);

      expect(await loseLink()).toBe(2);
    });

    it('does not give up either when it notices each loss late, as on Bluetooth', async () => {
      await connect('ble');
      await advance(60_000);
      for (let loss = 1; loss <= 10; loss++) {
        expect([loss, await loseLink()]).not.toEqual([loss, Infinity]);
        await advance(20_000);
      }
      const [, warn] = consoleSpies;
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('Reconnect attempt 1 failed'));
    });

    it.each([
      { link: 'tcp', announced: false, attempts: 5 },
      { link: 'tcp', announced: true, attempts: 5 },
      { link: 'ble', announced: false, attempts: 8 },
    ] as const)(
      'gives the radio all $attempts attempts after its last setup ($link, reboots announced: $announced)',
      async ({ link, announced, attempts }) => {
        await connect(link);
        for (let loss = 1; loss <= 4; loss++) {
          if (announced) radio.announceReboot();
          await loseLink();
          await advance(20_000);
          expect([loss, app.current.state.status]).toEqual([loss, 'configured']);
        }

        radio.closesDuringSetup = true;
        radio.dropLink();
        await advance(1_000);
        expect(app.current.state.reconnectAttempt).toBe(1);
        await advance(20 * 60_000);

        expect(app.current.state.status).toBe('disconnected');
        expect(radio.opens).toHaveLength(1 + 4 + attempts);
      },
    );

    it('opens a USB radio soon when its port returns after the last attempt', async () => {
      await connect('serial');
      for (let loss = 1; loss <= 3; loss++) {
        await loseLink();
        await advance(5_000);
        expect([loss, app.current.state.status]).toEqual([loss, 'configured']);
      }

      radio.reachable = false;
      radio.dropLink();
      for (let s = 0; s < 600 && !app.current.state.serialNeedsReselect; s++) await advance(1_000);
      expect(app.current.state.serialNeedsReselect).toBe(true);
      const opensBefore = radio.opens.length;
      radio.reachable = true;
      // The app looks for the port each 5 s, and waits 2 s before it opens it.
      await advance(8_000);

      expect(radio.opens).toHaveLength(opensBefore + 1);
    });
  });

  describe('over USB, after the computer has slept', () => {
    async function wake(): Promise<void> {
      await connect('serial');
      act(() => {
        app.current.onPowerResume();
      });
      expect(isSerialPostWakeUntrusted()).toBe(true);
      await advance(3_000);
      expect(app.current.state.status).toBe('configured');
      expect(radio.opens).toHaveLength(2);
    }

    it('keeps the link to a radio that answers', async () => {
      radio.sendsStatus = true;
      await wake();
      await advance(1_000);
      expect(isSerialPostWakeUntrusted()).toBe(false);

      await advance(70_000);
      expect(app.current.state.status).toBe('configured');
      expect(radio.opens).toHaveLength(2);
      expect(unhandled).not.toHaveBeenCalled();
    });

    it('opens the port again when nothing arrives after the setup', async () => {
      await wake();
      await advance(8_500);
      expect(app.current.state.status).toBe('configured');

      await advance(2_000);
      expect(app.current.state.status).toBe('reconnecting');
      expect(isSerialPostWakeUntrusted()).toBe(true);
      await advance(60_000);
      expect(radio.opens.length).toBeGreaterThan(2);
      expect(unhandled).not.toHaveBeenCalled();
    });

    it('gives up a port that never answers, and asks to pick it again', async () => {
      await wake();
      await advance(10 * 60_000);

      expect(app.current.state.status).toBe('disconnected');
      expect(app.current.state.serialNeedsReselect).toBe(true);
      expect(radio.opens).toHaveLength(1 + 8);
    });

    it('tries as often after a connect by the user during the check', async () => {
      await wake();
      void app.current.connect('serial').catch(unhandled);
      await advance(10 * 60_000);

      expect(app.current.state.status).toBe('disconnected');
      expect(radio.opens).toHaveLength(2 + 1 + 8);
    });

    it('ends the check at once when the link closes, because its request is rejected', async () => {
      await wake();
      radio.dropLink();
      await advance(1_000);

      const [, warn] = consoleSpies;
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('STALE FAILED'));
    });
  });
});
