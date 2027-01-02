/**
 * An automatic resend stays with the radio its message was written on, also while the next radio is
 * set up. These run the real runtime, driver, transport and @meshtastic/core. Only main's TCP bridge
 * and the radios are stand-ins.
 */
import { create, fromBinary, toBinary } from '@bufbuild/protobuf';
import { Mesh, Portnums } from '@meshtastic/protobufs';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';

import {
  resetAutoResendForTests,
  startAutoResend,
  useAutoResendStore,
} from '../lib/autoResend/autoResendController';
import { getIdentityIdForProtocol } from '../lib/identityByProtocol';
import { getIdentityChatMessages } from '../lib/identityStoreReads';
import { ensureOfflineProtocolIdentities } from '../lib/offlineProtocolIdentities';
import { MESHTASTIC_MQTT_SECRET_KEY, setSecureSecret } from '../lib/secureSecretStorage';
import { sendChatOnIdentity } from '../lib/sendChatOnIdentity';
import { useMeshtasticRuntime } from '../runtime/useMeshtasticRuntime';
import { useMessageStore } from '../stores/messageStore';
import { resetMeshtasticMqttElectronMocks } from '../vitestClearHelpers';

const CONTACT = 0x10000011;
const NODES: Record<string, number> = { 'radio-a': 0x1000000a, 'radio-b': 0x1000000b };

const ipc = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

type FromRadio = NonNullable<Parameters<typeof create<typeof Mesh.FromRadioSchema>>[1]>;
/** What these tests read of it. */
interface ToRadio {
  payloadVariant:
    | { case: 'wantConfigId'; value: number }
    | {
        case: 'packet';
        value: {
          id: number;
          payloadVariant: { case: string; value: { portnum: number; payload: Uint8Array } };
        };
      }
    | { case: undefined };
}

/** Main's one TCP session, and the radio at its other end. */
class MainTcpBridge {
  /** How long a radio takes until it says who it is. */
  setupMs = 1;
  /** How long main takes to close the link. */
  closeMs = 1;
  isReachable = true;
  readonly got: Record<string, string[]> = { 'radio-a': [], 'radio-b': [] };
  private host = '';
  private readonly dataListeners = new Set<(bytes: Uint8Array) => void>();
  private readonly closeListeners = new Set<() => void>();

  install(): void {
    const { tcp } = window.electronAPI.meshtastic;
    vi.mocked(tcp.connect).mockImplementation(async (host) => {
      await ipc(1);
      if (!this.isReachable) throw new Error(`connect ECONNREFUSED ${host}:4403`);
      this.host = host;
    });
    vi.mocked(tcp.disconnect).mockImplementation(async () => {
      await ipc(this.closeMs);
      this.host = '';
    });
    vi.mocked(tcp.write).mockImplementation(async (frame) => {
      await ipc(1);
      void this.radioReads(this.host, new Uint8Array(frame).subarray(4));
    });
    vi.mocked(tcp.onData).mockImplementation((cb) => {
      this.dataListeners.add(cb);
      return () => this.dataListeners.delete(cb);
    });
    vi.mocked(tcp.onDisconnected).mockImplementation((cb) => {
      this.closeListeners.add(cb);
      return () => this.closeListeners.delete(cb);
    });
  }

  drop(): void {
    this.host = '';
    for (const cb of [...this.closeListeners]) cb();
  }

  private async radioReads(host: string, bytes: Uint8Array): Promise<void> {
    const { payloadVariant } = fromBinary(Mesh.ToRadioSchema, bytes) as unknown as ToRadio;
    if (payloadVariant.case === 'wantConfigId') {
      await ipc(this.setupMs);
      const myNodeNum = NODES[host];
      this.radioSends(host, { payloadVariant: { case: 'myInfo', value: { myNodeNum } } });
      this.radioSends(host, {
        payloadVariant: { case: 'configCompleteId', value: payloadVariant.value },
      });
      return;
    }
    if (payloadVariant.case !== 'packet') return;
    const { id, payloadVariant: content } = payloadVariant.value;
    if (content.value.portnum !== Portnums.PortNum.TEXT_MESSAGE_APP) return;
    this.got[host].push(new TextDecoder().decode(content.value.payload));
    await ipc(50);
    // Nobody has acknowledged it.
    const routing = create(Mesh.RoutingSchema, {
      variant: { case: 'errorReason', value: Mesh.Routing_Error.MAX_RETRANSMIT },
    });
    this.radioSends(host, {
      payloadVariant: {
        case: 'packet',
        value: {
          from: NODES[host],
          to: NODES[host],
          payloadVariant: {
            case: 'decoded',
            value: {
              portnum: Portnums.PortNum.ROUTING_APP,
              payload: toBinary(Mesh.RoutingSchema, routing),
              requestId: id,
            },
          },
        },
      },
    });
  }

  private radioSends(host: string, message: FromRadio): void {
    if (host !== this.host) return;
    const bytes = toBinary(Mesh.FromRadioSchema, create(Mesh.FromRadioSchema, message));
    const frame = new Uint8Array([0x94, 0xc3, bytes.length >> 8, bytes.length & 0xff, ...bytes]);
    for (const cb of [...this.dataListeners]) cb(frame);
  }
}

describe('a Meshtastic message that is resent automatically', () => {
  let bridge: MainTcpBridge;
  let runtime: { current: ReturnType<typeof useMeshtasticRuntime> };
  let unmount: () => void;
  let stop: () => void;
  let spies: MockInstance[];

  beforeEach(() => {
    localStorage.clear();
    resetMeshtasticMqttElectronMocks();
    useMessageStore.setState({ messages: {} });
    ensureOfflineProtocolIdentities();
    bridge = new MainTcpBridge();
    bridge.install();
    spies = [
      vi.spyOn(console, 'warn').mockImplementation(() => {}),
      vi.spyOn(console, 'error').mockImplementation(() => {}),
    ];
    vi.useFakeTimers({ shouldAdvanceTime: true });
    ({ result: runtime, unmount } = renderHook(() => useMeshtasticRuntime()));
    stop = startAutoResend(
      (_protocol, args) => sendChatOnIdentity(identityId(), args),
      () => 'meshtastic',
    );
  });

  afterEach(async () => {
    stop();
    resetAutoResendForTests();
    await act(async () => {
      void runtime.current.disconnect();
      await vi.advanceTimersByTimeAsync(30_000);
    });
    unmount();
    vi.useRealTimers();
    for (const spy of spies) spy.mockRestore();
    const { tcp } = window.electronAPI.meshtastic;
    vi.mocked(tcp.connect).mockReset().mockResolvedValue(undefined);
    vi.mocked(tcp.disconnect).mockReset().mockResolvedValue(undefined);
    vi.mocked(tcp.write).mockReset().mockResolvedValue(undefined);
    vi.mocked(tcp.onData)
      .mockReset()
      .mockReturnValue(() => {});
    vi.mocked(tcp.onDisconnected)
      .mockReset()
      .mockReturnValue(() => {});
  });

  const identityId = () => getIdentityIdForProtocol('meshtastic') ?? '';
  const dm = () => getIdentityChatMessages(identityId()).find((m) => m.payload === 'later');

  async function advance(ms: number): Promise<void> {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  }

  /** React hands the connection state on only after each step. */
  async function advanceInSteps(seconds: number): Promise<void> {
    for (let i = 0; i < seconds * 10; i++) await advance(100);
  }

  async function start(work: () => Promise<unknown>): Promise<void> {
    await act(async () => {
      void work();
      await vi.advanceTimersByTimeAsync(0);
    });
  }

  /** Without channel keys typed in the MQTT panel: then only the radio knows the channels. */
  async function mqttConnects(): Promise<void> {
    act(() => {
      for (const [cb] of vi.mocked(window.electronAPI.mqtt.onStatus).mock.calls) {
        cb({ status: 'connected', protocol: 'meshtastic' } as never);
      }
    });
    await advance(0);
    expect(runtime.current.mqttStatus).toBe('connected');
  }

  async function failsOnRadioA(): Promise<void> {
    await start(() => runtime.current.connect('tcp', 'radio-a'));
    await advance(5_000);
    expect(runtime.current.state).toMatchObject({
      status: 'configured',
      myNodeNum: NODES['radio-a'],
    });
    sendChatOnIdentity(identityId(), { text: 'later', channelIndex: 0, destination: CONTACT });
    await advance(1_000);
    expect(bridge.got['radio-a']).toEqual(['later']);
    expect(dm()?.status).toBe('failed');
  }

  /** The radio is there `after` this time, and then takes 2 s until it says who it is. */
  async function fallsDueInSetup(after: number, connect: () => Promise<unknown>): Promise<void> {
    const [{ nextAt }] = Object.values(useAutoResendStore.getState().entries);
    bridge.setupMs = 2_000;
    while (Date.now() < nextAt - after - 1_000) await advance(nextAt - after - 1_000 - Date.now());
    await start(connect);
    while (Date.now() < nextAt + 1) await advance(nextAt + 1 - Date.now());
    expect(runtime.current.state.status).toBe('connecting');
  }

  it.each(['picks it', 'disconnects and picks it'])(
    'does not go out on another radio when it falls due after the user %s',
    async (how) => {
      await failsOnRadioA();
      if (how !== 'picks it') await start(() => runtime.current.disconnect());
      await fallsDueInSetup(0, () => runtime.current.connect('tcp', 'radio-b'));
      await advance(300_000);

      expect(runtime.current.state).toMatchObject({
        status: 'configured',
        myNodeNum: NODES['radio-b'],
      });
      expect(bridge.got).toEqual({ 'radio-a': ['later'], 'radio-b': [] });
      expect(dm()?.status).toBe('failed');
    },
  );

  it.each([
    [200, 'off', 1],
    [5_000, 'off', 1],
    [12_000, 'off', 1],
    [5_000, 'connected', 1],
    // It falls due while the lost link is still being closed.
    [200, 'off', 3_000],
    [200, 'connected', 3_000],
  ])(
    'goes out once the radio is back when its link was lost %i ms before it falls due (MQTT %s, closing takes %i ms)',
    async (before, mqtt, closeMs) => {
      await failsOnRadioA();
      bridge.closeMs = closeMs;
      if (mqtt === 'connected') await mqttConnects();
      const [{ nextAt }] = Object.values(useAutoResendStore.getState().entries);
      await advance(nextAt - before - 1 - Date.now());
      bridge.isReachable = false;
      await start(async () => {
        bridge.drop();
        await ipc(0);
      });
      await advanceInSteps(before / 1_000 + 20);
      expect(runtime.current.state.status).toBe('reconnecting');
      expect(dm()?.status).toBe('failed');

      bridge.isReachable = true;
      await advanceInSteps(60);
      expect(runtime.current.state.status).toBe('configured');
      expect(bridge.got['radio-a'].slice(0, 2)).toEqual(['later', 'later']);
    },
  );

  it.each(['the app has given up the radio', 'the user has disconnected'])(
    'does not go out over MQTT when only that is left because %s',
    async (why) => {
      // Without the radio, channel 0 is this one.
      await setSecureSecret(
        MESHTASTIC_MQTT_SECRET_KEY,
        JSON.stringify({ channelPsks: ['LongFast@0=AAAAAAAAAAAAAAAAAAAAAA=='] }),
      );
      await failsOnRadioA();
      bridge.isReachable = false;
      await start(async () => {
        if (why === 'the user has disconnected') await runtime.current.disconnect();
        else bridge.drop();
      });
      await advance(100);
      await mqttConnects();
      await advanceInSteps(100);
      expect(runtime.current.state.status).toBe('disconnected');
      const { publish } = window.electronAPI.mqtt;
      expect(publish).not.toHaveBeenCalled();
      expect(useAutoResendStore.getState().entries).toEqual({});
      expect(dm()?.status).toBe('failed');

      // MQTT takes a message that the user sends now.
      sendChatOnIdentity(identityId(), { text: 'now', channelIndex: 0, destination: CONTACT });
      await advance(1_000);
      expect(publish).toHaveBeenCalledTimes(1);
      expect(publish).toHaveBeenCalledWith(
        expect.objectContaining({ text: 'now', channelName: 'LongFast' }),
      );
    },
  );

  it.each([500, 1_000, 2_500])(
    'goes out when the user connects the same radio and that link is lost after %i ms',
    async (lostAfter) => {
      await failsOnRadioA();
      await fallsDueInSetup(0, () => runtime.current.connect('tcp', 'radio-a'));
      await advance(Math.max(0, lostAfter - 1_000));
      bridge.drop();
      await advanceInSteps(90);

      expect(runtime.current.state.status).toBe('configured');
      expect(bridge.got['radio-a'].slice(0, 2)).toEqual(['later', 'later']);
    },
  );

  it.each(['the user connects again', 'the app reconnects'])(
    'goes out on the same radio when it falls due after %s',
    async (how) => {
      await failsOnRadioA();
      if (how === 'the app reconnects') {
        await fallsDueInSetup(2_000, async () => {
          bridge.drop();
          await ipc(0);
        });
      } else await fallsDueInSetup(0, () => runtime.current.connect('tcp', 'radio-a'));
      await advance(5_000);
      expect(bridge.got['radio-a']).toEqual(['later', 'later']);

      await advance(400_000);
      expect(bridge.got['radio-a']).toEqual(['later', 'later', 'later', 'later']);
    },
  );
});
