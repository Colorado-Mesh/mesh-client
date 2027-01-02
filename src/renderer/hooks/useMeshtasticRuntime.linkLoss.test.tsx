/**
 * What the app does when a Meshtastic link closes while the radio still owes it answers. Runs the
 * real runtime and the real @meshtastic/core on a simulated TCP radio.
 */
import { create, fromBinary, toBinary } from '@bufbuild/protobuf';
import { Protobuf } from '@meshtastic/core';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';

import { getIdentityIdForProtocol } from '../lib/identityByProtocol';
import { getIdentityChatMessages } from '../lib/identityStoreReads';
import { isMeshtasticSendCutOff } from '../lib/meshtastic/meshtasticApplyErrorMessage';
import { ensureOfflineProtocolIdentities } from '../lib/offlineProtocolIdentities';
import { sendChatOnIdentity } from '../lib/sendChatOnIdentity';
import { useMeshtasticRuntime } from '../runtime/useMeshtasticRuntime';
import { useMessageStore } from '../stores/messageStore';

const { Mesh, Portnums } = Protobuf;
const RADIO = 0x1000000a;
const CONTACT = 0x10000011;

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

/** The TCP side of `window.electronAPI.meshtastic` with one radio behind it. */
class SimulatedRadio {
  reachable = true;
  finishesSetup = true;
  acknowledges = true;
  /** When the app opened the link. */
  readonly opens: number[] = [];
  /** Texts that reached the radio. */
  readonly received: string[] = [];
  private open = false;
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
  }

  dropLink(): void {
    if (!this.open) return;
    this.open = false;
    for (const cb of [...this.onClosed]) cb();
  }

  private read(bytes: Uint8Array): void {
    const { payloadVariant } = fromBinary(Mesh.ToRadioSchema, bytes) as unknown as ToRadio;
    if (payloadVariant.case === 'wantConfigId') {
      this.write({ case: 'myInfo', value: { myNodeNum: RADIO } });
      if (!this.finishesSetup) return;
      this.write({ case: 'configCompleteId', value: payloadVariant.value });
    }
    if (payloadVariant.case !== 'packet') return;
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
  });

  const advance = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });

  /** Connects like the user does. Returns what is called when that connect fails. */
  async function connect() {
    ({ result: app, unmount } = renderHook(() => useMeshtasticRuntime()));
    const failure = vi.fn();
    void app.current.connect('tcp', 'radio').catch(failure);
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

  function messages(): Record<string, string | undefined> {
    const identityId = getIdentityIdForProtocol('meshtastic') ?? '';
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

  it('stays disconnected without an error when the user disconnects right after a connect', async () => {
    const failure = await connect();

    void app.current.disconnect();
    await advance(200_000);

    expect(app.current.state.status).toBe('disconnected');
    expect(radio.opens).toHaveLength(1);
    expect(failure).not.toHaveBeenCalled();
    expect(unhandled).not.toHaveBeenCalled();
  });

  describe('again, less than a minute after an automatic reconnect', () => {
    it('reconnects as soon as after the first loss', async () => {
      await connect();
      radio.reachable = false;
      radio.dropLink();
      await advance(20_000);
      radio.reachable = true;
      await advance(20_000);
      expect(app.current.state.status).toBe('configured');
      const opensBefore = radio.opens.length;
      expect(opensBefore).toBe(5);

      radio.dropLink();
      await advance(10);
      expect(app.current.state.status).toBe('reconnecting');

      await advance(2_500);
      expect(radio.opens).toHaveLength(opensBefore + 1);
      expect(app.current.state.status).toBe('configured');
      expect(unhandled).not.toHaveBeenCalled();
    });

    it('does not give up on a radio that connects each time', async () => {
      await connect();
      for (let loss = 1; loss <= 8; loss++) {
        radio.dropLink();
        await advance(40_000);
        expect([loss, app.current.state.status]).toEqual([loss, 'configured']);
      }
    });

    it('gives up on a radio that never finishes its setup', async () => {
      await connect();
      radio.finishesSetup = false;
      for (let second = 0; second < 120; second++) {
        radio.dropLink();
        await advance(1_000);
      }

      expect(app.current.state.status).toBe('disconnected');
      expect(radio.opens).toHaveLength(6);
    });
  });
});
