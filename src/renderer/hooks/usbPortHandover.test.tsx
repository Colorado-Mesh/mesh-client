/**
 * A USB connect that the user has cancelled or replaced can still open its port afterwards. That
 * port has to be free again for whoever connects to it next.
 *
 * Everything from the panel's hooks down to the three USB transports is real, including the classes
 * of meshcore.js and @meshtastic. Only the radios and their answers are simulated.
 */
import type * as MeshtasticCore from '@meshtastic/core';
import { act, renderHook } from '@testing-library/react';
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  type MockInstance,
  vi,
} from 'vitest';

import { MESH_PROFILE_DEFAULT_ID } from '@/shared/meshProfileIdentityIds';

import { setMeshProfileState } from '../lib/meshProfiles/meshProfileStore';
import { ensureOfflineProtocolIdentities } from '../lib/offlineProtocolIdentities';
import { ensureMeshcomProtocolLoaded } from '../lib/protocols/meshcomProtocolLoader';
import { routeSerialServiceDisconnect } from '../lib/serialDisconnectRouter';
import { getSerialOpenHold, listAnyInAppSerialHolders } from '../lib/serialPortClaim';
import { LAST_SERIAL_PORT_KEY } from '../lib/serialPortSignature';
import { UsbRadio } from '../lib/usbRadioTestHelpers';
import { useMeshcomRuntime } from '../runtime/useMeshcomRuntime';
import { useMeshcoreRuntime } from '../runtime/useMeshcoreRuntime';
import { useMeshtasticRuntime } from '../runtime/useMeshtasticRuntime';
import { useProtocolConnect, useProtocolDisconnect } from './useProtocolConnection';

vi.mock('@liamcottle/meshcore.js', async (importOriginal) => {
  const real = await importOriginal<{ Connection: { prototype: object } }>();
  const empty = () => Promise.resolve([]);
  const ok = () => Promise.resolve();
  Object.assign(real.Connection.prototype, {
    async getSelfInfo(this: { serialPort?: UsbRadio }) {
      if (this.serialPort) {
        this.serialPort.asked += 1;
        await this.serialPort.answer;
      }
      return { publicKey: new Uint8Array(32).fill(7), name: 'Radio', type: 1, radioFreq: 910525 };
    },
    getContacts: empty,
    getWaitingMessages: empty,
    getChannels: () =>
      Promise.resolve([{ channelIdx: 0, name: 'Public', secret: new Uint8Array(16) }]),
    syncNextMessage: () => Promise.resolve(null),
    sendFloodAdvert: ok,
    syncDeviceTime: ok,
    getBatteryVoltage: () => Promise.resolve({ batteryMilliVolts: 4200 }),
    deviceQuery: () => Promise.resolve({ firmwareVer: 3 }),
    exportPrivateKey: () => Promise.resolve(new Uint8Array(64)),
  });
  return { ...real };
});

vi.mock('@meshtastic/core', async (importOriginal) => {
  const real = await importOriginal<typeof MeshtasticCore>();
  const DEVICE_CONFIGURED = 7;
  Object.assign(real.MeshDevice.prototype, {
    configure(this: { updateDeviceStatus: (status: number) => void }) {
      this.updateDeviceStatus(DEVICE_CONFIGURED);
      return Promise.resolve(0);
    },
  });
  return { ...real };
});

type Protocol = 'meshtastic' | 'meshcore' | 'meshcom';

// MeshCom finds a saved radio by a port id, which these ports do not have. Its automatic connects and
// reconnects over USB are in useMeshcomRuntime.replaced-connect.test.ts.
describe('a USB port after a connect that was cancelled or replaced', () => {
  let radio1: UsbRadio;
  let radio2: UsbRadio;
  /** The radio the user clicks in the port picker, once. Without a user, it does not open. */
  let choice: UsbRadio | null;
  let granted: Set<UsbRadio>;
  let app: { current: ReturnType<typeof useApp> };
  let unmount: () => void;
  let spies: MockInstance[];

  function useApp() {
    return {
      meshtastic: useMeshtasticRuntime(),
      meshcore: useMeshcoreRuntime(),
      meshcom: useMeshcomRuntime(),
      connect: useProtocolConnect(),
      disconnect: useProtocolDisconnect(),
    };
  }

  beforeAll(async () => {
    // Loaded on first use. That takes real time, which the fake clock does not wait for.
    await import('../lib/meshcom/meshcomDeviceCommands');
    await import('../lib/meshcom/refreshMeshcomDeviceSettings');
    await import('../lib/meshcom/meshcomOperatorCallsign');
    await import('./openMeshComTransport');
    await ensureMeshcomProtocolLoaded();
  });

  beforeEach(async () => {
    localStorage.clear();
    // Left from an earlier use of a USB radio.
    localStorage.setItem(LAST_SERIAL_PORT_KEY, 'an earlier port');
    radio1 = new UsbRadio('radio 1', 0x1001);
    radio2 = new UsbRadio('radio 2', 0x1002);
    choice = null;
    granted = new Set();
    Object.defineProperty(navigator, 'serial', {
      configurable: true,
      value: {
        getPorts: () => Promise.resolve([...granted]),
        requestPort: async () => {
          const picked = choice;
          if (!picked) throw new DOMException('Must be handling a user gesture.', 'SecurityError');
          choice = null;
          await new Promise((resolve) => setTimeout(resolve, 1_500));
          granted.add(picked);
          // The panel keeps the id that Electron has for the port. The port itself has none.
          localStorage.setItem(LAST_SERIAL_PORT_KEY, picked.name);
          return picked;
        },
      },
    });
    const { meshcore, meshtastic, meshcom } = window.electronAPI;
    spies = [
      vi.spyOn(console, 'error').mockImplementation(() => {}),
      vi.spyOn(console, 'warn').mockImplementation(() => {}),
      vi.spyOn(console, 'debug').mockImplementation(() => {}),
      vi.spyOn(meshcore.tcp, 'connect').mockResolvedValue(undefined),
      vi.spyOn(meshtastic.tcp, 'connect').mockResolvedValue(undefined),
      vi.spyOn(meshcom.tcp, 'connect').mockResolvedValue(undefined),
    ];
    ensureOfflineProtocolIdentities();
    // With a mesh profile loaded, as in the app, all radios of a protocol have one identity.
    setMeshProfileState({ activeProfileId: MESH_PROFILE_DEFAULT_ID, loaded: true });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    ({ result: app, unmount } = renderHook(useApp));
    await advance(100);
  });

  afterEach(async () => {
    radio1.stopAnswering()();
    await advance(20_000);
    for (const protocol of ['meshtastic', 'meshcore', 'meshcom'] as const) {
      await disconnect(protocol);
    }
    await advance(5_000);
    unmount();
    vi.useRealTimers();
    setMeshProfileState({ activeProfileId: null, loaded: false });
    for (const spy of spies) spy.mockRestore();
  });

  async function advance(ms: number): Promise<void> {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  }

  async function runUntil(done: () => boolean): Promise<void> {
    for (let i = 0; i < 400 && !done(); i++) await advance(100);
    expect(done()).toBe(true);
  }

  async function start(run: () => Promise<unknown>): Promise<() => string> {
    let settled = 'pending';
    await act(async () => {
      void run().then(
        () => (settled = 'connected'),
        (e: unknown) => (settled = `failed: ${String(e)}`),
      );
      await vi.advanceTimersByTimeAsync(0);
    });
    return () => settled;
  }

  function overUsb(protocol: Protocol, radio: UsbRadio) {
    choice = radio;
    return start(() => app.current.connect(protocol, 'serial'));
  }

  /** The app connects to the radio it used last, without a port picker. */
  function automatic(protocol: Protocol) {
    const savedPortId = localStorage.getItem(LAST_SERIAL_PORT_KEY);
    return start(() => app.current[protocol].connectAutomatic('serial', undefined, savedPortId));
  }

  function overTcp(protocol: Protocol) {
    return start(() =>
      app.current.connect(protocol, protocol === 'meshcore' ? 'http' : 'tcp', '10.0.0.8'),
    );
  }

  async function disconnect(protocol: Protocol): Promise<void> {
    await act(async () => {
      await app.current.disconnect(protocol);
    });
  }

  /** The user does not wait for it. */
  async function cancel(protocol: Protocol): Promise<void> {
    await start(() => app.current.disconnect(protocol));
  }

  async function connectTo(protocol: Protocol, radio: UsbRadio): Promise<void> {
    const connect = await overUsb(protocol, radio);
    await runUntil(() => connect() !== 'pending');
    expect(connect()).toBe('connected');
    await advance(3_000);
  }

  /**
   * Starts a USB connect to `radio1` that hangs until the returned function lets it go on. MeshCore
   * has opened the port by then and waits for the radio. The others wait for the port itself.
   */
  async function startSlowConnect(
    protocol: Protocol,
    how: 'first' | 'automatic' | 'reconnect' = 'first',
  ): Promise<() => Promise<void>> {
    if (how !== 'first') await connectTo(protocol, radio1);
    if (how === 'automatic') {
      await disconnect(protocol);
      await advance(3_000);
    }
    const asked = radio1.asked;
    const resume = protocol === 'meshcore' ? radio1.stopAnswering() : () => {};
    if (protocol !== 'meshcore') radio1.openMs = 4_000;
    if (how === 'first') await overUsb(protocol, radio1);
    else if (how === 'automatic') {
      await automatic(protocol);
    } else {
      act(() => {
        radio1.unplug();
      });
    }
    await runUntil(() =>
      protocol === 'meshcore' ? radio1.asked > asked : radio1.state === 'opening',
    );
    return async () => {
      resume();
      await runUntil(() => radio1.state !== 'opening');
      radio1.openMs = 50;
    };
  }

  describe.each(['meshtastic', 'meshcore', 'meshcom'] as const)('%s', (protocol) => {
    const other = protocol === 'meshtastic' ? 'meshcore' : 'meshtastic';
    const ways = protocol === 'meshcom' ? (['first'] as const) : (['first', 'automatic'] as const);

    const again = [
      ...ways.map((older) => ({ older, newer: 'picked' })),
      ...(protocol === 'meshcom' ? [] : ways.map((older) => ({ older, newer: 'automatic' }))),
    ];
    it.each(again)(
      'connects to the same radio again, $newer, after a cancelled $older connect',
      async ({ older, newer }) => {
        const goOn = await startSlowConnect(protocol, older);
        await cancel(protocol);

        const connect =
          newer === 'picked' ? await overUsb(protocol, radio1) : await automatic(protocol);
        await goOn();
        await runUntil(() => connect() !== 'pending');
        await advance(8_000);

        expect(connect()).toBe('connected');
        expect(app.current[protocol].state.status).toBe('configured');
        expect(radio1.state).toBe('open');
        expect(getSerialOpenHold(protocol)).toBe(radio1);
      },
    );

    it.each(
      [...ways, 'reconnect' as const].filter((how) => protocol !== 'meshcom' || how === 'first'),
    )(
      'leaves no port open when the user goes on to another radio during a %s connect',
      async (how) => {
        const goOn = await startSlowConnect(protocol, how);
        await cancel(protocol);

        const second = await overUsb(protocol, radio2);
        await goOn();
        await runUntil(() => second() !== 'pending');
        await advance(8_000);

        expect(second()).toBe('connected');
        expect(radio1.state).toBe('closed');
        expect(radio2.state).toBe('open');
        expect(getSerialOpenHold(protocol)).toBe(radio2);
      },
    );

    it.each(['cancelled', 'replaced by TCP'])(
      `lets ${other} take the port of a connect that was %s`,
      async (end) => {
        const goOn = await startSlowConnect(protocol);
        await cancel(protocol);
        const overNetwork = end === 'cancelled' ? null : await overTcp(protocol);

        const takes = await overUsb(other, radio1);
        await goOn();
        await runUntil(() => takes() !== 'pending');
        await advance(8_000);

        // The radio the user has picked since stays in use.
        if (overNetwork) await runUntil(() => overNetwork() !== 'pending');
        expect(overNetwork?.() ?? 'connected').toBe('connected');
        expect(takes()).toBe('connected');
        expect(app.current[other].state.status).toBe('configured');
        expect(radio1.state).toBe('open');
        expect(getSerialOpenHold(protocol)).toBeNull();
        expect(app.current[protocol].state.status).toBe(
          overNetwork ? 'configured' : 'disconnected',
        );
      },
    );

    if (protocol !== 'meshcom') {
      it('opens a radio once again when its cable was pulled', async () => {
        await connectTo(protocol, radio1);
        const opened = vi.spyOn(radio1, 'open');

        act(() => {
          radio1.unplug();
          routeSerialServiceDisconnect(radio1.asPort());
        });
        await advance(60_000);

        expect(opened).toHaveBeenCalledOnce();
        expect(app.current[protocol].state.status).toBe('configured');
        expect(getSerialOpenHold(protocol)).toBe(radio1);
      });

      it(`leaves the radio to ${other} when the user picks it there during a failing reconnect`, async () => {
        const goOn = await startSlowConnect(protocol, 'reconnect');
        const takes = await overUsb(other, radio1);
        await advance(300);
        act(() => {
          radio1.unplug();
          routeSerialServiceDisconnect(radio1.asPort());
        });
        await advance(200);
        await goOn();
        await runUntil(() => takes() !== 'pending');
        await advance(30_000);

        expect(takes()).toBe('connected');
        expect(app.current[other].state.status).toBe('configured');
        expect(app.current[protocol].state.status).toBe('disconnected');
        expect(getSerialOpenHold(other)).toBe(radio1);
      });
    }

    it('keeps a TCP link when the radio of the connect it replaced is unplugged', async () => {
      const goOn = await startSlowConnect(protocol);
      await cancel(protocol);
      const overNetwork = await overTcp(protocol);
      await goOn();
      await runUntil(() => overNetwork() !== 'pending');
      await advance(8_000);
      expect(radio1.state).toBe('closed');
      expect(listAnyInAppSerialHolders(other)).not.toContain(protocol);

      const seen = new Set<string>();
      act(() => {
        routeSerialServiceDisconnect(radio1.asPort());
      });
      for (let i = 0; i < 50; i++) {
        seen.add(app.current[protocol].state.status);
        await advance(100);
      }

      expect([...seen]).toEqual(['configured']);
    });
  });
});
