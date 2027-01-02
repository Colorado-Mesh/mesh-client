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

import { latchHiddenProtocolStop } from '../lib/hiddenProtocolStop';
import { saveLastConnection } from '../lib/lastConnectionStorage';
import { setMeshProfileState } from '../lib/meshProfiles/meshProfileStore';
import { disconnectRfAndClearChannelsForMeshProfileSwitch } from '../lib/meshProfiles/meshProfileSwitchTeardown';
import { ensureOfflineProtocolIdentities } from '../lib/offlineProtocolIdentities';
import { notePickedPortId } from '../lib/pickedSerialPorts';
import {
  beginProtocolSerialRfAutoConnectAttempt,
  endProtocolSerialRfAutoConnectAttempt,
} from '../lib/protocolRfAutoConnectGate';
import { ensureMeshcomProtocolLoaded } from '../lib/protocols/meshcomProtocolLoader';
import { rfMaxReconnectAttemptsForTransport } from '../lib/rfReconnectShared';
import { resetSerialDeliveryHealthForTests } from '../lib/serialDeliveryHealth';
import {
  getRegisteredSerialDisconnectTargets,
  routeSerialServiceDisconnect,
} from '../lib/serialDisconnectRouter';
import {
  getLastClaimedSerialPort,
  getSerialOpenHold,
  listAnyInAppSerialHolders,
  resetSerialClaimStateForTests,
} from '../lib/serialPortClaim';
import {
  LAST_SERIAL_PORT_KEY,
  persistSerialPortIdentity,
  saveLastSerialPortSignature,
} from '../lib/serialPortSignature';
import { getMeshcomSession } from '../lib/sessions/meshcomSession';
import { getMeshcoreSession } from '../lib/sessions/meshcoreSession';
import { getMeshtasticSession } from '../lib/sessions/meshtasticSession';
import { UsbRadio } from '../lib/usbRadioTestHelpers';
import { useMeshcomRuntime } from '../runtime/useMeshcomRuntime';
import { useMeshcoreRuntime } from '../runtime/useMeshcoreRuntime';
import { useMeshtasticRuntime } from '../runtime/useMeshtasticRuntime';
import { usePowerRecovery } from './usePowerRecovery';
import { useProtocolConnect, useProtocolDisconnect } from './useProtocolConnection';

vi.mock('@liamcottle/meshcore.js', async (importOriginal) => {
  const real = await importOriginal<{ Connection: { prototype: object } }>();
  const empty = () => Promise.resolve([]);
  const ok = () => Promise.resolve();
  Object.assign(real.Connection.prototype, {
    async getSelfInfo(this: { serialPort?: UsbRadio }, timeoutMs = 2 ** 31 - 1) {
      if (this.serialPort) {
        this.serialPort.asked += 1;
        const silence = new Promise<never>((_, reject) => {
          setTimeout(reject, timeoutMs);
        });
        await (this.serialPort.understands('meshcore')
          ? Promise.race([this.serialPort.answer, silence])
          : silence);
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
  const askTheRadio = real.MeshDevice.prototype.configure;
  Object.assign(real.MeshDevice.prototype, {
    configure(this: MeshtasticCore.MeshDevice) {
      const radio = getSerialOpenHold('meshtastic') as unknown as UsbRadio | null;
      // Without an answer, the library takes it for done after a minute.
      if (radio && !radio.understands('meshtastic')) return askTheRadio.call(this);
      this.events.onMyNodeInfo.dispatch({ myNodeNum: 0x1234 });
      this.updateDeviceStatus(real.Types.DeviceStatusEnum.DeviceConfigured);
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
  let sleep: () => void;
  let wake: () => void;
  let granted: Set<UsbRadio>;
  let app: { current: ReturnType<typeof useApp> };
  let unmount: () => void;
  let spies: MockInstance[];

  function useApp() {
    const meshtastic = useMeshtasticRuntime();
    const meshcore = useMeshcoreRuntime();
    const meshcom = useMeshcomRuntime();
    const reticulum = { onPowerSuspend: () => {}, onPowerResume: () => {} };
    usePowerRecovery({ callbacksByProtocol: { meshtastic, meshcore, meshcom, reticulum } });
    return {
      meshtastic,
      meshcore,
      meshcom,
      connect: useProtocolConnect(),
      disconnect: useProtocolDisconnect(),
    };
  }

  /** Goes on from test to test: an unplug right after another one is ignored, by the time of both. */
  let clock = Date.now();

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
    resetSerialClaimStateForTests();
    // A wake in the test before this one makes the app reopen each link that is quiet for long.
    resetSerialDeliveryHealthForTests();
    // Left from an earlier use of a USB radio.
    localStorage.setItem(LAST_SERIAL_PORT_KEY, 'an earlier port');
    radio1 = new UsbRadio('radio 1', 0x1001);
    radio2 = new UsbRadio('radio 2', 0x1002);
    choice = null;
    granted = new Set();
    Object.defineProperty(navigator, 'serial', {
      configurable: true,
      value: {
        getPorts: () => Promise.resolve([...granted].filter((radio) => !radio.forgotten)),
        requestPort: async () => {
          const picked = choice;
          if (!picked) throw new DOMException('Must be handling a user gesture.', 'SecurityError');
          choice = null;
          await new Promise((resolve) => setTimeout(resolve, 1_500));
          granted.add(picked);
          picked.forgotten = false;
          // The panel keeps the id that Electron has for the port. The port itself has none.
          localStorage.setItem(LAST_SERIAL_PORT_KEY, picked.name);
          notePickedPortId(picked.name);
          return picked;
        },
      },
    });
    const { meshcore, meshtastic, meshcom } = window.electronAPI;
    spies = [
      vi.spyOn(window.electronAPI, 'onPowerSuspend').mockImplementation((listener) => {
        sleep = listener;
        return () => {};
      }),
      vi.spyOn(window.electronAPI, 'onPowerResume').mockImplementation((listener) => {
        wake = listener;
        return () => {};
      }),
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
    vi.useFakeTimers({ shouldAdvanceTime: true, now: clock });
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
    clock = Date.now();
    vi.useRealTimers();
    setMeshProfileState({ activeProfileId: null, loaded: false });
    for (const spy of spies) spy.mockRestore();
  });

  async function advance(ms: number): Promise<void> {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  }

  async function runUntil(done: () => boolean, steps = 400): Promise<void> {
    for (let i = 0; i < steps && !done(); i++) await advance(100);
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

  /** The app connects to the radio it used last, or the user clicks on a saved one. */
  function automatic(protocol: Protocol, savedPortId = localStorage.getItem(LAST_SERIAL_PORT_KEY)) {
    return start(() => app.current[protocol].connectAutomatic('serial', undefined, savedPortId));
  }

  /** As useProtocolRfAutoConnect does it. Nobody has chosen the radio for this protocol now. */
  function atAppStart(
    protocol: Protocol,
    savedPortId = localStorage.getItem(LAST_SERIAL_PORT_KEY),
  ) {
    return start(async () => {
      const attempt = beginProtocolSerialRfAutoConnectAttempt(protocol);
      try {
        await app.current[protocol].connectAutomatic('serial', undefined, savedPortId);
      } finally {
        endProtocolSerialRfAutoConnectAttempt(protocol, attempt);
      }
    });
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

  function pullCable(radio = radio1): void {
    act(() => {
      radio.unplug();
      routeSerialServiceDisconnect(radio.asPort());
    });
  }

  async function sleepAndWake(whileAsleep = () => {}): Promise<void> {
    act(() => {
      sleep();
    });
    await advance(2_000);
    whileAsleep();
    // Short enough that no watchdog misses the radios, which never send anything by themselves.
    await advance(10_000);
    act(() => {
      wake();
    });
    await advance(0);
  }

  /** The radio was used with these before the app started, and its port does not open then. */
  async function failAtAppStart(...protocols: Protocol[]): Promise<void> {
    granted.add(radio1);
    persistSerialPortIdentity(radio1.asPort());
    radio1.broken = true;
    for (const protocol of protocols) {
      saveLastConnection(protocol, { type: 'serial', serialPortId: radio1.name });
      const connect = await atAppStart(protocol);
      await runUntil(() => connect() !== 'pending');
      expect(connect()).toContain('failed');
    }
    radio1.broken = false;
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

  // Each of these protocols opens its last USB radio again by itself.
  it.each(['meshtastic', 'meshcore'] as const)(
    'the first USB radio %s was ever connected to is opened again after its link was lost',
    async (protocol) => {
      localStorage.removeItem(LAST_SERIAL_PORT_KEY);
      await connectTo(protocol, radio1);

      act(() => {
        radio1.unplug();
        routeSerialServiceDisconnect(radio1.asPort());
      });
      await runUntil(() => app.current[protocol].state.status === 'reconnecting');
      await advance(30_000);

      expect(app.current[protocol].state.status).toBe('configured');
      expect(getSerialOpenHold(protocol)).toBe(radio1);
    },
  );

  it.each(['meshtastic', 'meshcore', 'meshcom'] as const)(
    'a %s radio that is picked twice after a wake stays connected',
    async (protocol) => {
      await connectTo(protocol, radio1);
      act(() => {
        sleep();
      });
      await advance(10_000);
      act(() => {
        wake();
      });
      await advance(30_000);

      // The app checks the links that are opened now. The check of the first one fails after the
      // second is open. That one's own, to which the radio gives no answer, would take longer.
      await connectTo(protocol, radio1);
      await connectTo(protocol, radio1);
      const used: unknown[] = [];
      for (let i = 0; i < 12; i++) {
        await advance(500);
        used.push(getSerialOpenHold(protocol));
      }

      expect(new Set(used)).toEqual(new Set([radio1]));
      expect(app.current[protocol].state.status).toBe('configured');
    },
  );

  it.each(['meshtastic', 'meshcore', 'meshcom'] as const)(
    '%s keeps its last USB port until the user disconnects it or uses another connection',
    async (protocol) => {
      const other = protocol === 'meshcore' ? 'meshtastic' : 'meshcore';
      const keeps = () => getRegisteredSerialDisconnectTargets().get(protocol)?.keepsLastPort?.();
      // MeshCom only finds a radio again by this id.
      Object.assign(radio1, { portId: 'radio 1' });
      expect(keeps()).toBe(false);

      await connectTo(protocol, radio1);
      expect(keeps()).toBe(true);
      radio1.broken = true;
      pullCable();
      await runUntil(() => app.current[protocol].state.status === 'reconnecting');
      expect(keeps()).toBe(true);
      // Its attempts are used up.
      await runUntil(() => app.current[protocol].state.status === 'disconnected', 6_000);
      expect(keeps()).toBe(true);

      radio1.broken = false;
      await connectTo(protocol, radio1);
      radio1.openMs = 4_000;
      pullCable();
      await runUntil(() => radio1.state === 'opening');
      // At once, also when its port takes a while to close.
      await cancel(protocol);
      expect(radio1.state).toBe('opening');
      expect(keeps()).toBe(false);

      radio1.openMs = 50;
      await advance(8_000);
      await connectTo(protocol, radio1);
      await connectTo(other, radio1);
      expect(keeps()).toBe(false);

      await connectTo(protocol, radio1);
      const overNetwork = await overTcp(protocol);
      await runUntil(() => overNetwork() !== 'pending');
      expect(keeps()).toBe(false);
    },
  );

  it('Meshtastic waits on for a radio that does not answer it and that no other protocol uses', async () => {
    radio1.firmware = 'meshcore';
    const connect = await overUsb('meshtastic', radio1);
    await advance(45_000);

    expect(connect()).toBe('pending');
    expect(getSerialOpenHold('meshtastic')).toBe(radio1);
  });

  it('MeshCore leaves a radio that does not answer it', async () => {
    radio1.firmware = 'meshtastic';
    const connect = await overUsb('meshcore', radio1);
    await runUntil(() => connect() !== 'pending');

    expect(connect()).toContain('serialNoAnswer');
    expect(radio1.state).toBe('closed');
    expect(getSerialOpenHold('meshcore')).toBeNull();
  });

  it.each([
    { protocol: 'meshtastic', link: 'the user connected' },
    { protocol: 'meshtastic', link: 'the app opened at its start' },
    { protocol: 'meshtastic', link: 'the app opened again after a lost link' },
    { protocol: 'meshcore', link: 'the user connected' },
    { protocol: 'meshcore', link: 'the app opened at its start' },
    { protocol: 'meshcore', link: 'the app opened again after a lost link' },
  ] as const)(
    '$protocol opens a radio that $link again when it is plugged in after the last attempt',
    async ({ protocol, link }) => {
      if (link === 'the app opened at its start') {
        granted.add(radio1);
        persistSerialPortIdentity(radio1.asPort());
        const atStart = await automatic(protocol);
        await runUntil(() => atStart() !== 'pending');
        await advance(3_000);
      } else {
        await connectTo(protocol, radio1);
      }
      if (link === 'the app opened again after a lost link') {
        pullCable();
        await advance(10_000);
      }
      expect(app.current[protocol].state.status).toBe('configured');
      granted.delete(radio1);
      pullCable();
      await runUntil(() => app.current[protocol].state.status === 'disconnected', 6_000);
      await advance(7_000);

      granted.add(radio1);
      await advance(20_000);

      expect(app.current[protocol].state.status).toBe('configured');
      expect(getSerialOpenHold(protocol)).toBe(radio1);
    },
  );

  it.each(['meshtastic', 'meshcore', 'meshcom'] as const)(
    '%s gives up the permission for a lost radio when it stops looking for it',
    async (protocol) => {
      Object.assign(radio1, { portId: 'radio 1' });
      await connectTo(protocol, radio1);
      radio1.broken = true;
      pullCable();
      await runUntil(() => app.current[protocol].state.status === 'disconnected', 6_000);
      expect(radio1.forgotten).toBe(false);

      await advance(61_000);

      expect(radio1.forgotten).toBe(true);
    },
  );

  it('MeshCom keeps the link that it opened again while the check of the lost one runs', async () => {
    Object.assign(radio1, { portId: 'radio 1' });
    await connectTo('meshcom', radio1);
    const opened = vi.spyOn(radio1, 'open');
    await sleepAndWake();
    await runUntil(() => opened.mock.calls.length === 1);
    await advance(300);
    // Opening its port restarts the board.
    granted.delete(radio1);
    pullCable();
    await advance(700);
    granted.add(radio1);
    await runUntil(() => opened.mock.calls.length === 2);
    await advance(60_000);

    expect(opened).toHaveBeenCalledTimes(2);
    expect(app.current.meshcom.state.status).toBe('configured');
  });

  describe.each([
    { first: 'meshtastic', second: 'meshcore' },
    { first: 'meshtastic', second: 'meshcom' },
    { first: 'meshcore', second: 'meshtastic' },
    { first: 'meshcore', second: 'meshcom' },
  ] as const)('a radio that goes from $first to $second', ({ first, second }) => {
    /** Who has the radio at any time in the next `ms`. */
    async function usersDuring(ms: number): Promise<Protocol[]> {
      const users = new Set<Protocol>();
      for (let passed = 0; passed < ms; passed += 500) {
        await advance(500);
        for (const p of [first, second]) if (getSerialOpenHold(p) != null) users.add(p);
      }
      return [...users];
    }

    const overview = () => ({
      [first]: app.current[first].state.status,
      [second]: app.current[second].state.status,
      usedBy: [first, second].filter((p) => getSerialOpenHold(p) != null),
      radio: radio1.state,
    });
    const staysWithSecond = {
      [first]: 'disconnected',
      [second]: 'configured',
      usedBy: [second],
      radio: 'open',
    };

    it(`stays there when it is picked between two attempts of ${first} to reopen it`, async () => {
      await connectTo(first, radio1);
      pullCable();
      await runUntil(() => app.current[first].state.status === 'reconnecting');

      await connectTo(second, radio1);
      await advance(90_000);

      expect(overview()).toEqual(staysWithSecond);
    });

    it(`stays there when it has got a new port since ${first} lost it`, async () => {
      await connectTo(first, radio1);
      granted.delete(radio1);
      pullCable();
      await runUntil(() => app.current[first].state.status === 'reconnecting');

      // Plugged in again, the browser makes another port of it.
      radio1 = new UsbRadio('radio 1', 0x1001);
      await connectTo(second, radio1);
      await advance(90_000);

      expect(overview()).toEqual(staysWithSecond);
    });

    it(`is not for ${first} when it has got a new port during sleep`, async () => {
      await failAtAppStart(first);
      await connectTo(second, radio1);

      await sleepAndWake(() => {
        granted.delete(radio1);
        pullCable();
        radio1 = new UsbRadio('radio 1', 0x1001);
        granted.add(radio1);
      });
      await advance(60_000);

      expect(getSerialOpenHold(first)).toBeNull();
    });

    it(`stays there when ${first} still looks for it after its last attempt`, async () => {
      await connectTo(first, radio1);
      radio1.broken = true;
      pullCable();
      await runUntil(() => app.current[first].state.status === 'disconnected', 6_000);
      radio1.broken = false;

      await connectTo(second, radio1);
      await advance(90_000);

      expect(overview()).toEqual(staysWithSecond);
    });

    it(`stays there when it is picked during the last attempt of ${first} to reopen it`, async () => {
      await connectTo(first, radio1);
      radio1.broken = true;
      radio1.openMs = 500;
      const opened = vi.spyOn(radio1, 'open');
      const attempts = rfMaxReconnectAttemptsForTransport('serial');
      pullCable();
      await runUntil(() => opened.mock.calls.length === attempts, 6_000);

      const connect = await overUsb(second, radio1);
      await runUntil(() => opened.mock.calls.length > attempts);
      radio1.broken = false;
      await runUntil(() => connect() !== 'pending');
      expect(connect()).toBe('connected');
      await advance(90_000);

      expect(overview()).toEqual(staysWithSecond);
    });

    it(`stays there after a wake when ${first} could not open it at app start`, async () => {
      await failAtAppStart(first);
      await connectTo(second, radio1);

      await sleepAndWake();
      // All have had their turn by then. MeshCom gives up its USB radio in its own, the last one.
      const users = await usersDuring(second === 'meshcom' ? 23_000 : 30_000);

      expect(users).toEqual([second]);
      expect(overview()).toEqual(staysWithSecond);
      await sleepAndWake();
      expect(await usersDuring(90_000)).not.toContain(first);
    });

    it(`is opened again by ${first} when the connect of ${second} fails`, async () => {
      await connectTo(first, radio1);
      radio1.broken = true;
      pullCable();
      await runUntil(() => app.current[first].state.status === 'reconnecting');

      const connect = await overUsb(second, radio1);
      await runUntil(() => connect() !== 'pending');
      expect(connect()).toContain('failed');
      radio1.broken = false;
      await advance(90_000);

      expect(overview()).toMatchObject({ [first]: 'configured', usedBy: [first] });
    });

    it(`is opened again by ${first} when the user cancels the connect of ${second}`, async () => {
      await connectTo(first, radio1);
      radio1.broken = true;
      pullCable();
      await runUntil(() => app.current[first].state.status === 'reconnecting');

      radio1.openMs = 3_000;
      radio1.broken = false;
      await overUsb(second, radio1);
      await runUntil(() => radio1.state === 'opening');
      await advance(2_000);
      await cancel(second);
      radio1.openMs = 50;
      await advance(90_000);

      expect(overview()).toMatchObject({ [first]: 'configured', usedBy: [first] });
    });

    it(`is opened by ${first} after a wake when its search was over before ${second} had it`, async () => {
      await connectTo(first, radio1);
      radio1.broken = true;
      pullCable();
      await runUntil(() => app.current[first].state.status === 'disconnected', 6_000);
      await advance(90_000);
      radio1.broken = false;
      await connectTo(second, radio1);
      await disconnect(second);

      await sleepAndWake();

      expect(await usersDuring(30_000)).toEqual([first]);
    });

    if (second === 'meshcore') {
      it('stays there when it takes a while to answer', async () => {
        await connectTo(first, radio1);
        radio1.broken = true;
        pullCable();
        await runUntil(() => app.current[first].state.status === 'reconnecting');
        radio1.broken = false;

        const answer = radio1.stopAnswering();
        const connect = await overUsb(second, radio1);
        await runUntil(() => radio1.asked > 0);
        await advance(4_500);
        answer();
        await runUntil(() => connect() !== 'pending');
        expect(connect()).toBe('connected');
        await advance(90_000);

        expect(overview()).toEqual(staysWithSecond);
      });

      it(`is opened again by ${first} when it does not answer ${second}`, async () => {
        radio1.firmware = first;
        await connectTo(first, radio1);
        radio1.broken = true;
        pullCable();
        await runUntil(() => app.current[first].state.status === 'reconnecting');
        radio1.broken = false;

        const connect = await overUsb(second, radio1);
        await runUntil(() => connect() !== 'pending');
        expect(connect()).toContain('serialNoAnswer');
        await advance(90_000);

        expect(overview()).toMatchObject({ [first]: 'configured', usedBy: [first] });
      });
    }

    if (second !== 'meshcom') {
      it('is opened again by the one that had it when its link was lost during sleep', async () => {
        await failAtAppStart(first);
        await connectTo(second, radio1);

        await sleepAndWake(pullCable);
        const users = await usersDuring(30_000);

        expect(users).toEqual([second]);
        expect(overview()).toEqual(staysWithSecond);
      });
    }

    it(`is opened again by ${first} once the user has disconnected ${second}`, async () => {
      await failAtAppStart(first);
      await connectTo(second, radio1);
      await disconnect(second);

      await sleepAndWake();

      expect(await usersDuring(30_000)).toEqual([first]);
    });

    it(`goes back to ${first} when the user picks it there`, async () => {
      await connectTo(first, radio1);
      await connectTo(second, radio1);
      await connectTo(first, radio1);

      pullCable();
      await advance(90_000);

      expect(overview()).toEqual({
        [first]: 'configured',
        [second]: 'disconnected',
        usedBy: [first],
        radio: 'open',
      });
    });
  });

  describe.each([
    { first: 'meshtastic', second: 'meshcore', models: 'two models', productId: 0x1002 },
    { first: 'meshcore', second: 'meshtastic', models: 'two models', productId: 0x1002 },
    { first: 'meshtastic', second: 'meshcore', models: 'the same model', productId: 0x1001 },
    { first: 'meshcore', second: 'meshtastic', models: 'the same model', productId: 0x1001 },
  ] as const)('two radios of $models, $first and then $second', ({ first, second, productId }) => {
    const radios = () => ({
      [first]: `${app.current[first].state.status} ${radio1.state}`,
      [second]: `${app.current[second].state.status} ${radio2.state}`,
      isOwnRadio: getSerialOpenHold(first) === radio1 && getSerialOpenHold(second) === radio2,
    });
    const bothWork = {
      [first]: 'configured open',
      [second]: 'configured open',
      isOwnRadio: true,
    };

    beforeEach(async () => {
      radio2 = new UsbRadio('radio 2', productId);
      await connectTo(first, radio1);
      await connectTo(second, radio2);
      expect(radios()).toEqual(bothWork);
    });

    it.each([
      { during: 'nothing happened', lost: () => [] },
      { during: 'both links were lost', lost: () => [radio1, radio2] },
      { during: 'the first link was lost', lost: () => [radio1] },
      { during: 'the second link was lost', lost: () => [radio2] },
    ])('both work after each wake when $during in the sleep', async ({ lost }) => {
      for (let wakes = 0; wakes < 2; wakes++) {
        await sleepAndWake(() => {
          for (const radio of lost()) pullCable(radio);
        });
        await advance(40_000);

        expect(radios()).toEqual(bothWork);
      }
    });

    it('an unplug ends only the link of its own radio, also when that got a new port', async () => {
      granted.delete(radio2);
      pullCable(radio2);
      await advance(5_000);
      radio2 = new UsbRadio('radio 2', productId);
      granted.add(radio2);
      await advance(40_000);
      expect(radios()).toEqual(bothWork);

      const opened = vi.spyOn(radio1, 'open');
      act(() => {
        routeSerialServiceDisconnect(radio2.asPort());
      });
      await advance(1_000);
      expect(app.current[first].state.status).toBe('configured');
      expect(app.current[second].state.status).toBe('reconnecting');

      await advance(20_000);
      expect(radios()).toEqual(bothWork);
      expect(opened).not.toHaveBeenCalled();
    });

    it('the first one can open the radio that the user chooses from the saved ones', async () => {
      Object.assign(radio1, { portId: radio1.name });
      Object.assign(radio2, { portId: radio2.name });
      await disconnect(first);
      await disconnect(second);
      const connect = await start(() =>
        app.current[first].connectAutomatic('serial', undefined, radio2.name),
      );
      await runUntil(() => connect() !== 'pending');

      expect(connect()).toBe('connected');
      expect(getSerialOpenHold(first)).toBe(radio2);
    });

    it.each(['first', 'second'])(
      'both work after the cable of the %s was pulled',
      async (which) => {
        const radio = which === 'first' ? radio1 : radio2;
        const other = which === 'first' ? radio2 : radio1;
        const opened = vi.spyOn(other, 'open');
        granted.delete(radio);
        pullCable(radio);
        await advance(20_000);
        granted.add(radio);
        await advance(40_000);

        expect(radios()).toEqual(bothWork);
        expect(opened).not.toHaveBeenCalled();
      },
    );

    it.each(['first', 'second'])(
      'the %s gets its radio back after a sleep that changed its port, with the other one unplugged',
      async (which) => {
        const [stays, leaves] = which === 'first' ? [radio1, radio2] : [radio2, radio1];
        const [protocol, other] = which === 'first' ? [first, second] : [second, first];
        granted.delete(leaves);
        pullCable(leaves);
        await advance(3_000);
        const again = new UsbRadio(stays.name, which === 'first' ? 0x1001 : productId);
        await sleepAndWake(() => {
          granted.delete(stays);
          pullCable(stays);
          granted.add(again);
        });
        await advance(20_000);
        expect(getSerialOpenHold(protocol)).toBe(again);
        expect(getSerialOpenHold(other)).toBeNull();

        granted.add(leaves);
        await advance(60_000);
        expect(getSerialOpenHold(protocol)).toBe(again);
        expect(getSerialOpenHold(other)).toBe(leaves);
      },
    );

    it.each(['first', 'second'])(
      'both work when the %s is plugged in again after the last attempt to open it',
      async (which) => {
        const radio = which === 'first' ? radio1 : radio2;
        const protocol = which === 'first' ? first : second;
        granted.delete(radio);
        pullCable(radio);
        await runUntil(() => app.current[protocol].state.status === 'disconnected', 6_000);
        await advance(7_000);
        granted.add(radio);
        await advance(20_000);

        expect(app.current[protocol].state.status).toBe('configured');
        // The other one is "stale" by now: these radios never send anything by themselves.
        expect(radios()).toMatchObject({
          [first]: expect.stringContaining(' open'),
          [second]: expect.stringContaining(' open'),
          isOwnRadio: true,
        });
      },
    );
  });

  describe.each([
    { first: 'meshtastic', second: 'meshcore' },
    { first: 'meshcore', second: 'meshtastic' },
  ] as const)('after a restart, with a radio of $first and one of $second', ({ first, second }) => {
    /** The app starts again. Nothing is left but what it has saved. */
    async function restart(): Promise<void> {
      for (const protocol of [first, second]) await disconnect(protocol);
      await advance(3_000);
      resetSerialClaimStateForTests();
      radio1 = new UsbRadio(radio1.name, 0x1001);
      radio2 = new UsbRadio(radio2.name, 0x1002);
      granted = new Set([radio1, radio2]);
    }

    async function startApp(order: readonly Protocol[] = [first, second]): Promise<void> {
      for (const protocol of order) {
        const connect = await atAppStart(protocol);
        await runUntil(() => connect() !== 'pending');
      }
      await advance(3_000);
    }

    async function expectClickOpensRadioOfSecond(): Promise<void> {
      const row = await automatic(second, 'a port that an older version saved');
      await runUntil(() => row() !== 'pending');

      expect(row()).toBe('connected');
      expect(getSerialOpenHold(second)).toBe(radio2);
    }

    beforeEach(async () => {
      for (const [protocol, radio] of [
        [first, radio1],
        [second, radio2],
      ] as const) {
        saveLastConnection(protocol, { type: 'serial', serialPortId: radio.name });
        await connectTo(protocol, radio);
      }
      await restart();
    });

    it('each protocol opens its own radio', async () => {
      await startApp();

      expect(getSerialOpenHold(first)).toBe(radio1);
      expect(getSerialOpenHold(second)).toBe(radio2);
    });

    it('what an older version saved for all protocols still opens the last radio', async () => {
      for (const protocol of [first, second]) {
        localStorage.removeItem(`mesh-client:lastSerialPortSignature:${protocol}`);
      }

      const connect = await atAppStart(second);
      await runUntil(() => connect() !== 'pending');
      await advance(3_000);

      expect(getSerialOpenHold(second)).toBe(radio2);
    });

    it('each protocol opens its own radio, also when another one was flashed since', async () => {
      const flashed = new UsbRadio('radio 3', 0x1003);
      granted.add(flashed);
      persistSerialPortIdentity(flashed.asPort());

      await startApp();

      expect(getSerialOpenHold(first)).toBe(radio1);
      expect(getSerialOpenHold(second)).toBe(radio2);
      expect(flashed.state).toBe('closed');
    });

    it(`${first} opens its own radio after a wake when that was unplugged at app start`, async () => {
      granted.delete(radio1);
      const connect = await atAppStart(first);
      await runUntil(() => connect() !== 'pending');
      expect(connect()).toContain('failed');
      granted.add(radio1);

      await sleepAndWake();
      await runUntil(() => getSerialOpenHold(first) !== null);

      expect(getSerialOpenHold(first)).toBe(radio1);
    });

    it.each(['', ', also when its link was lost since'])(
      `a click on the saved radio of ${second} opens that, not the one that ${first} has opened%s`,
      async (since) => {
        await startApp([second, first]);
        if (since) {
          pullCable(radio1);
          await advance(30_000);
        }
        expect(getSerialOpenHold(first)).toBe(radio1);

        await expectClickOpensRadioOfSecond();

        expect(getSerialOpenHold(first)).toBe(radio1);
      },
    );

    it(`a click on a saved radio opens the one that ${second} has opened again since`, async () => {
      await startApp();
      await connectTo(first, new UsbRadio('radio 3', 0x1003));
      pullCable(radio2);
      await advance(30_000);
      await disconnect(second);

      await expectClickOpensRadioOfSecond();
    });

    it('an unplug of the radio that was picked last ends no link of another one', async () => {
      const last = new UsbRadio('radio 3', 0x1003);
      granted.add(last);
      persistSerialPortIdentity(last.asPort());
      await startApp();
      const opens = [radio1, radio2].map((radio) => vi.spyOn(radio, 'open'));

      granted.delete(last);
      pullCable(last);
      await advance(10_000);

      for (const open of opens) expect(open).not.toHaveBeenCalled();
      expect(getSerialOpenHold(first)).toBe(radio1);
      expect(getSerialOpenHold(second)).toBe(radio2);
    });

    it.each(['is still unplugged', 'is plugged in again'])(
      `a click on the saved radio of ${second} opens that when the app gave up on the one of ${first}, which %s`,
      async (now) => {
        await startApp();
        granted.delete(radio1);
        pullCable(radio1);
        await runUntil(() => app.current[first].state.status === 'disconnected', 6_000);
        await advance(7_000);
        if (now === 'is plugged in again') {
          granted.add(radio1);
          await runUntil(() => getSerialOpenHold(first) === radio1);
        }

        await expectClickOpensRadioOfSecond();
      },
    );

    it.each(['', ', on a board that MeshCom has too'])(
      `a click on the saved radio of ${second} opens that when ${first} gave up before it had connected%s`,
      async (what) => {
        if (what) saveLastSerialPortSignature(radio1.asPort(), 'meshcom');
        await atAppStart(first);
        await advance(300);
        granted.delete(radio1);
        pullCable(radio1);
        await runUntil(() => app.current[first].state.serialNeedsReselect === true, 6_000);

        await expectClickOpensRadioOfSecond();
      },
    );

    it(`a click on the saved radio of ${first} opens that, not the one that was picked last`, async () => {
      const row = await automatic(first, radio1.name);
      await runUntil(() => row() !== 'pending');

      expect(row()).toBe('connected');
      expect(getSerialOpenHold(first)).toBe(radio1);
    });

    it(`a click on the saved radio of ${first} opens no other one when that is unplugged`, async () => {
      granted.delete(radio1);

      const row = await automatic(first, radio1.name);
      await runUntil(() => row() !== 'pending');

      expect(row()).toContain('No matching previously used serial device');
    });

    it(`a click on the saved radio of ${first} opens the port picker when there is one more of the kind`, async () => {
      const twin = new UsbRadio('radio 3', 0x1001);
      granted.add(twin);
      choice = twin;

      const row = await automatic(first, radio1.name);
      await runUntil(() => row() !== 'pending');

      expect(row()).toBe('connected');
      expect(getSerialOpenHold(first)).toBe(twin);
    });
  });

  it.each([
    { protocol: 'meshtastic', last: 'gave no answer' },
    { protocol: 'meshtastic', last: 'was cancelled' },
    { protocol: 'meshcore', last: 'gave no answer' },
    { protocol: 'meshcore', last: 'was cancelled' },
    { protocol: 'meshcore', last: 'did not open' },
  ] as const)(
    'a click on a saved radio opens the one picked last for $protocol, which $last',
    async ({ protocol, last }) => {
      await connectTo(protocol, radio1);
      if (last === 'did not open') radio2.broken = true;
      else radio2.firmware = 'another one';
      const connect = await overUsb(protocol, radio2);
      await runUntil(() => radio2.state === 'open' || connect() !== 'pending');
      await advance(last === 'was cancelled' ? 1_000 : 45_000);
      // Meshtastic waits without an end.
      if (connect() === 'pending') await disconnect(protocol);
      radio2.broken = false;
      radio2.firmware = null;

      const row = await automatic(protocol);
      await runUntil(() => row() !== 'pending');

      expect(row()).toBe('connected');
      expect(getSerialOpenHold(protocol)).toBe(radio2);
    },
  );

  it.each(['meshtastic', 'meshcore'] as const)(
    'a click on a saved radio opens the one picked last for %s after a wake, although it did not open',
    async (protocol) => {
      await connectTo(protocol, radio1);
      radio2.broken = true;
      const connect = await overUsb(protocol, radio2);
      await runUntil(() => connect() !== 'pending');
      expect(connect()).toContain('failed');
      radio2.broken = false;
      // At a wake, MeshCore connects after Meshtastic.
      if (protocol === 'meshcore') await connectTo('meshtastic', new UsbRadio('radio 3', 0x1003));

      await sleepAndWake();
      await runUntil(() => getSerialOpenHold(protocol) !== null);
      await advance(3_000);
      const row = await automatic(protocol, radio2.name);
      await runUntil(() => row() !== 'pending');

      expect(row()).toBe('connected');
      expect(getSerialOpenHold(protocol)).toBe(radio2);
    },
  );

  it('a click on a saved radio opens the one that worked when the app opened none after a wake', async () => {
    await connectTo('meshtastic', radio1);
    radio2.broken = true;
    const connect = await overUsb('meshtastic', radio2);
    await runUntil(() => connect() !== 'pending');
    expect(connect()).toContain('failed');
    await sleepAndWake();
    granted.clear();
    await advance(60_000);
    expect(getSerialOpenHold('meshtastic')).toBeNull();
    granted = new Set([radio1, radio2]);
    radio2.broken = false;

    const row = await automatic('meshtastic', radio1.name);
    await runUntil(() => row() !== 'pending');

    expect(row()).toBe('connected');
    expect(getSerialOpenHold('meshtastic')).toBe(radio1);
  });

  it.each([
    { lender: 'meshcore', taker: 'meshtastic', user: 'meshtastic' },
    { lender: 'meshtastic', taker: 'meshcom', user: 'meshcore' },
  ] as const)(
    'a click on a saved radio of $user does not open the one that $lender got back from $taker',
    async ({ lender, taker, user }) => {
      await connectTo(lender, radio1);
      if (user === taker) await connectTo(user, radio2);
      radio1.broken = true;
      const connect = await overUsb(taker, radio1);
      await runUntil(() => connect() !== 'pending');
      expect(connect()).toContain('failed');
      radio1.broken = false;
      await runUntil(() => getSerialOpenHold(lender) === radio1);
      if (user !== taker) {
        await connectTo(user, radio2);
        pullCable(radio1);
        await advance(30_000);
      }

      const row = await automatic(user, radio2.name);
      await runUntil(() => row() !== 'pending');

      expect(row()).toBe('connected');
      expect(getSerialOpenHold(user)).toBe(radio2);
    },
  );

  it.each([
    { protocol: 'meshtastic', last: 'did not open' },
    { protocol: 'meshcore', last: 'did not open' },
    { protocol: 'meshcore', last: 'gave no answer' },
  ] as const)(
    '$protocol finds its radio on a new port when another one of the same model $last',
    async ({ protocol, last }) => {
      radio2 = new UsbRadio('radio 2', radio1.getInfo().usbProductId);
      await connectTo(protocol, radio1);
      if (last === 'did not open') radio2.broken = true;
      else radio2.firmware = 'another one';
      const connect = await overUsb(protocol, radio2);
      await runUntil(() => connect() !== 'pending');
      expect(connect()).toContain('failed');
      radio2.broken = false;
      radio2.firmware = null;
      await advance(1_000);

      const again = new UsbRadio('radio 1 again', radio1.getInfo().usbProductId);
      await sleepAndWake(() => {
        granted.delete(radio1);
        pullCable();
        granted.add(again);
      });
      await runUntil(() => getSerialOpenHold(protocol) !== null);

      expect(getSerialOpenHold(protocol)).toBe(again);
    },
  );

  it.each(['meshtastic', 'meshcore'] as const)(
    '%s finds its radio after its new port did not open once',
    async (protocol) => {
      await connectTo(protocol, radio1);
      granted.delete(radio1);
      pullCable();
      const again = new UsbRadio('radio 1 again', radio1.getInfo().usbProductId);
      again.broken = true;
      const connect = await overUsb(protocol, again);
      await runUntil(() => connect() !== 'pending');
      expect(connect()).toContain('failed');
      again.broken = false;

      await sleepAndWake();
      await runUntil(() => getSerialOpenHold(protocol) !== null);

      expect(getSerialOpenHold(protocol)).toBe(again);
    },
  );

  it('the name of a MeshCore radio is saved for its own port, not for the one picked last', async () => {
    saveLastConnection('meshcore', { type: 'serial', serialPortId: radio1.name });
    await connectTo('meshcore', radio1);
    await connectTo('meshtastic', radio2);
    localStorage.removeItem('mesh-client:serialPortNodeNames');

    pullCable(radio1);
    await advance(30_000);

    expect(getSerialOpenHold('meshcore')).toBe(radio1);
    expect(JSON.parse(localStorage.getItem('mesh-client:serialPortNodeNames') ?? '{}')).toEqual({
      [radio1.name]: 'Radio',
    });
  });

  describe.each(['meshtastic', 'meshcore'] as const)('a radio with %s firmware', (firmware) => {
    const other = firmware === 'meshtastic' ? 'meshcore' : 'meshtastic';

    beforeEach(() => {
      radio1.firmware = firmware;
    });

    async function expectItsOwnProtocol(): Promise<void> {
      expect({
        status: app.current[firmware].state.status,
        usedBy: (['meshtastic', 'meshcore'] as const).filter((p) => getSerialOpenHold(p) != null),
      }).toEqual({ status: 'configured', usedBy: [firmware] });
      return Promise.resolve();
    }

    it('goes to its own protocol after each wake when both have it saved', async () => {
      await failAtAppStart('meshtastic', 'meshcore');

      for (let wakes = 0; wakes < 2; wakes++) {
        await sleepAndWake();
        await advance(60_000);
        await expectItsOwnProtocol();
      }
    });

    it('goes to its own protocol when it is off for some time after the wake', async () => {
      await failAtAppStart('meshtastic', 'meshcore');

      radio1.broken = true;
      await sleepAndWake();
      await advance(15_000);
      radio1.broken = false;
      await advance(90_000);

      await expectItsOwnProtocol();
    });

    if (firmware === 'meshtastic') {
      it(`goes to it after a wake, although the user tried ${other} since`, async () => {
        await failAtAppStart(firmware);
        const connect = await overUsb(other, radio1);
        await runUntil(() => connect() !== 'pending');
        expect(connect()).toContain('serialNoAnswer');

        await sleepAndWake();
        await advance(60_000);

        await expectItsOwnProtocol();
      });
    }
  });

  describe.each(['picker is closed', 'port does not open'])(
    'after a disconnect, and a later connect that fails because the %s',
    (why) => {
      it.each([
        ['meshtastic', 'meshcore'],
        ['meshtastic', 'meshcom'],
        ['meshcore', 'meshtastic'],
        ['meshcore', 'meshcom'],
      ] as const)('%s gets its radio back from %s', async (waiting, other) => {
        await failAtAppStart(waiting);
        await connectTo(other, radio1);
        await disconnect(other);
        await advance(1_000);

        radio1.broken = why === 'port does not open';
        choice = why === 'picker is closed' ? null : radio1;
        const again = await start(() => app.current.connect(other, 'serial'));
        await runUntil(() => again() !== 'pending');
        expect(again()).toContain('failed');
        radio1.broken = false;
        // So that the other one gets no answer, if it opens the port by itself after the wake.
        radio1.firmware = waiting;

        await sleepAndWake();
        await advance(60_000);

        // Meshtastic opens it anew now and then, as the simulated radio ignores its link checks.
        await runUntil(() => app.current[waiting].state.status === 'configured');
        expect(getSerialOpenHold(waiting)).toBe(radio1);
      });
    },
  );

  describe('a MeshCore radio that is opened for Meshtastic, and does not answer that', () => {
    async function loseMeshcore(): Promise<void> {
      radio1.firmware = 'meshcore';
      await connectTo('meshcore', radio1);
      radio1.broken = true;
      pullCable();
      await runUntil(() => app.current.meshcore.state.status === 'reconnecting');
      radio1.broken = false;
    }

    async function expectMeshcoreHasIt(): Promise<void> {
      await advance(90_000);
      expect(app.current.meshcore.state.status).toBe('configured');
      expect(getSerialOpenHold('meshcore')).toBe(radio1);
    }

    it.each([
      ['is disconnected', () => disconnect('meshtastic')],
      ['goes to another radio', () => overTcp('meshtastic')],
      ['stays as it is', () => Promise.resolve()],
    ] as const)('goes back to MeshCore when Meshtastic %s', async (_, leave) => {
      await loseMeshcore();
      await overUsb('meshtastic', radio1);
      await advance(10_000);
      // MeshCore has tried to open it by now. The radio can still answer Meshtastic.
      expect(getSerialOpenHold('meshtastic')).toBe(radio1);

      await leave();

      await expectMeshcoreHasIt();
    });

    it.each(['picked', 'saved'] as const)(
      'goes back to MeshCore after a wake, when Meshtastic has the %s port open',
      async (how) => {
        await failAtAppStart('meshcore');
        radio1.firmware = 'meshcore';
        if (how === 'picked') await overUsb('meshtastic', radio1);
        else await automatic('meshtastic');
        await advance(5_000);
        expect(getSerialOpenHold('meshtastic')).toBe(radio1);

        await sleepAndWake();

        await expectMeshcoreHasIt();
      },
    );
  });

  it.each([
    { protocol: 'meshtastic', other: 'meshcore', afterWake: 2_500 },
    { protocol: 'meshcore', other: 'meshtastic', afterWake: 10_500 },
  ] as const)(
    '$protocol keeps the radio of $other that is picked for it while its own wake begins',
    async ({ protocol, other, afterWake }) => {
      await connectTo(other, radio1);
      await sleepAndWake(() => {
        pullCable();
      });
      await advance(afterWake);
      await overUsb(protocol, radio1);
      await advance(60_000);

      expect(getSerialOpenHold(protocol)).toBe(radio1);
    },
  );

  describe('the second try of an automatic connect', () => {
    it('does not take the radio from the protocol that it has answered since', async () => {
      radio1.firmware = 'meshtastic';
      await connectTo('meshtastic', radio1);
      radio1.broken = true;
      pullCable();
      await runUntil(() => app.current.meshtastic.state.status === 'reconnecting');
      radio1.broken = false;

      // No answer for 5 s, then a break of 2 s. Meshtastic gets its radio in between.
      const connect = await automatic('meshcore');
      await runUntil(() => connect() !== 'pending');
      expect(connect()).toContain('failed');
      await advance(30_000);

      expect(getSerialOpenHold('meshtastic')).toBe(radio1);
    });

    it.each([
      { firmware: 'meshcore', gets: 'meshcore' },
      { firmware: 'meshtastic', gets: 'meshtastic' },
    ] as const)(
      'leaves a $firmware radio to $gets, when the port did not open for Meshtastic at first',
      async ({ firmware, gets }) => {
        granted.add(radio1);
        persistSerialPortIdentity(radio1.asPort());
        radio1.firmware = firmware;
        radio1.broken = true;
        await atAppStart('meshtastic');
        await advance(500);
        radio1.broken = false;
        await atAppStart('meshcore');
        await advance(30_000);

        expect(getSerialOpenHold(gets)).toBe(radio1);
      },
    );

    it.each([
      { protocol: 'meshtastic', picked: 'meshcore', first: 'did not open', failed: 1_000 },
      { protocol: 'meshtastic', picked: 'meshcom', first: 'did not open', failed: 1_000 },
      { protocol: 'meshcore', picked: 'meshtastic', first: 'did not open', failed: 1_000 },
      { protocol: 'meshcore', picked: 'meshcom', first: 'did not open', failed: 1_000 },
      { protocol: 'meshcore', picked: 'meshtastic', first: 'did not answer', failed: 6_000 },
    ] as const)(
      'of $protocol leaves a radio that $first to $picked when the picker is open for that by then',
      async ({ protocol, picked, first, failed }) => {
        granted.add(radio1);
        persistSerialPortIdentity(radio1.asPort());
        if (first === 'did not open') radio1.broken = true;
        else radio1.firmware = picked;
        const connect = await automatic(protocol);
        await advance(failed);
        radio1.broken = false;
        const pick = await overUsb(picked, radio1);
        await runUntil(() => pick() !== 'pending' && connect() !== 'pending');
        await advance(20_000);

        expect(pick()).toBe('connected');
        expect(getSerialOpenHold(picked)).toBe(radio1);
        expect(app.current[picked].state.status).toBe('configured');
        expect(app.current[protocol].state.status).toBe('disconnected');
        // The user learns why the first try failed.
        expect(connect()).toContain('failed');
        expect(connect()).not.toContain('Another protocol');
      },
    );
  });

  describe.each([
    { first: 'meshtastic', second: 'meshcore', third: 'meshcom' },
    { first: 'meshcore', second: 'meshtastic', third: 'meshcom' },
  ] as const)(
    'a radio in use for $first that an automatic connect of $second cannot open',
    ({ first, second, third }) => {
      let connect: () => string;

      beforeEach(async () => {
        await connectTo(second, radio1);
        await connectTo(first, radio1);
        radio1.broken = true;
        connect = await automatic(second);
        await runUntil(() => radio1.state === 'closed');
      });

      function expectFirstError(): void {
        expect(connect()).toContain('failed');
        expect(connect()).not.toContain('Another protocol');
      }

      it(`goes back to ${first} once after the second try`, async () => {
        await advance(1_000);
        expect(connect()).toBe('pending');
        await runUntil(() => connect() !== 'pending');
        radio1.broken = false;
        const opened = vi.spyOn(radio1, 'open');
        await advance(60_000);

        expectFirstError();
        expect(opened).toHaveBeenCalledTimes(1);
        expect(app.current[first].state.status).toBe('configured');
        expect(app.current[second].state.status).toBe('disconnected');
        expect(getSerialOpenHold(first)).toBe(radio1);
      });

      it.each([first, third])(
        'stays with %s when the user picks it before that',
        async (picked) => {
          await advance(1_000);
          radio1.broken = false;
          await connectTo(picked, radio1);
          const opened = vi.spyOn(radio1, 'open');
          await runUntil(() => connect() !== 'pending');
          await advance(60_000);
          expect(opened).not.toHaveBeenCalled();
          expect(getSerialOpenHold(picked)).toBe(radio1);
          expect(app.current[picked].state.status).toBe('configured');
          await sleepAndWake();
          await advance(60_000);

          expectFirstError();
          if (picked === 'meshcom') {
            // It asks for the port then. Nobody else opens it.
            expect(opened).not.toHaveBeenCalled();
            expect(app.current.meshcom.state).toMatchObject({
              status: 'disconnected',
              serialNeedsReselect: true,
            });
          } else {
            expect(getSerialOpenHold(picked)).toBe(radio1);
            expect(app.current[picked].state.status).toBe('configured');
          }
          expect(app.current[second].state.status).toBe('disconnected');
          if (picked === third) expect(app.current[first].state.status).toBe('disconnected');
        },
      );
    },
  );

  describe('two boards of the same kind', () => {
    beforeEach(() => {
      radio2 = new UsbRadio('radio 2', 0x1001);
    });

    it.each([
      ['meshtastic', 'meshcore'],
      ['meshcore', 'meshtastic'],
    ] as const)(
      '%s, which waits for its own, leaves the one of %s alone',
      async (waiting, other) => {
        await failAtAppStart(waiting);
        await connectTo(other, radio2);

        await sleepAndWake();
        await advance(60_000);

        expect(app.current[other].state.status).toBe('configured');
        expect(getSerialOpenHold(other)).toBe(radio2);
      },
    );

    it.each(['meshtastic', 'meshcore'] as const)(
      '%s opens its own again once the one that MeshCom used is unplugged',
      async (protocol) => {
        await failAtAppStart(protocol);
        await connectTo('meshcom', radio2);
        pullCable(radio2);
        granted.delete(radio2);
        await advance(5_000);

        await sleepAndWake();
        await advance(60_000);

        expect(app.current[protocol].state.status).toBe('configured');
        expect(getSerialOpenHold(protocol)).toBe(radio1);
      },
    );

    it.each([
      ['meshtastic', 'meshcore'],
      ['meshcore', 'meshtastic'],
      ['meshtastic', 'meshcom'],
      ['meshcore', 'meshcom'],
    ] as const)(
      '%s, which the app gave up on, does not open the one of %s after a restart',
      async (gone, other) => {
        await connectTo(gone, radio1);
        await connectTo(other, radio2);
        granted.delete(radio1);
        pullCable(radio1);
        await runUntil(() => app.current[gone].state.serialNeedsReselect === true, 6_000);
        await disconnect(other);
        await advance(3_000);
        resetSerialClaimStateForTests();

        const connect = await atAppStart(gone, radio1.name);
        await runUntil(() => connect() !== 'pending');

        expect(connect()).toContain('failed');
        expect(radio2.state).toBe('closed');
      },
    );

    it.each([
      ['meshtastic', 'meshcore'],
      ['meshcore', 'meshtastic'],
      ['meshtastic', 'meshcom'],
      ['meshcore', 'meshcom'],
    ] as const)(
      'a click on the saved radio of %s, which the app gave up on, leaves the one of %s alone',
      async (gone, other) => {
        await connectTo(gone, radio1);
        await connectTo(other, radio2);
        granted.delete(radio1);
        pullCable(radio1);
        await runUntil(() => app.current[gone].state.serialNeedsReselect === true, 6_000);

        const row = await automatic(gone, radio1.name);
        await runUntil(() => row() !== 'pending');

        expect(row()).toContain('failed');
        expect(getSerialOpenHold(other)).toBe(radio2);
      },
    );
  });

  it.each([
    { waiting: 'meshtastic', other: 'meshcore' },
    { waiting: 'meshtastic', other: 'meshcom' },
    { waiting: 'meshcore', other: 'meshtastic' },
    { waiting: 'meshcore', other: 'meshcom' },
  ] as const)(
    '$waiting gets its radio back once the user has hidden $other',
    async ({ waiting, other }) => {
      const sessions = {
        meshtastic: getMeshtasticSession,
        meshcore: getMeshcoreSession,
        meshcom: getMeshcomSession,
      };
      await failAtAppStart(waiting);
      await connectTo(other, radio1);
      sessions[other]().latchExplicitDisconnect?.();

      await sleepAndWake();
      await advance(waiting === 'meshtastic' ? 11_000 : 23_000);

      expect(getSerialOpenHold(waiting)).toBe(radio1);
    },
  );

  it.each(['meshcore', 'meshcom'] as const)(
    'the permission stays when the search of Meshtastic ends while the port opens for %s',
    async (protocol) => {
      await connectTo('meshtastic', radio1);
      radio1.broken = true;
      pullCable();
      await runUntil(() => app.current.meshtastic.state.status === 'disconnected', 6_000);
      radio1.broken = false;
      radio1.openMs = 1_000;
      await advance(58_000);
      await overUsb(protocol, radio1);
      await advance(15_000);

      expect(getSerialOpenHold(protocol)).toBe(radio1);
      expect(radio1.forgotten).toBe(false);
    },
  );

  it.each(
    (['meshtastic', 'meshcore', 'meshcom'] as const).flatMap((protocol) => [
      { protocol, searched: 20_000 },
      // The search would end before the recovery starts.
      { protocol, searched: 50_000 },
    ]),
  )(
    '$protocol keeps the radio that a wake brings back $searched ms after the last attempt',
    async ({ protocol, searched }) => {
      Object.assign(radio1, { portId: 'radio 1' });
      await connectTo(protocol, radio1);
      radio1.broken = true;
      act(() => {
        radio1.unplug();
      });
      await runUntil(() => app.current[protocol].state.status === 'disconnected', 6_000);
      await advance(searched);
      radio1.broken = false;
      await sleepAndWake();
      await runUntil(() => getSerialOpenHold(protocol) !== null);
      const opened = vi.spyOn(radio1, 'open');
      await advance(8_000);
      expect(opened).not.toHaveBeenCalled();
      await advance(60_000);

      expect(radio1.forgotten).toBe(false);
      expect(getSerialOpenHold(protocol)).toBe(radio1);
    },
  );

  it.each(['meshtastic', 'meshcore', 'meshcom'] as const)(
    '%s keeps the radio that a wake brings back when the app was not told of the sleep',
    async (protocol) => {
      Object.assign(radio1, { portId: 'radio 1' });
      await connectTo(protocol, radio1);
      radio1.broken = true;
      act(() => {
        radio1.unplug();
      });
      await runUntil(() => app.current[protocol].state.status === 'disconnected', 6_000);
      await advance(20_000);
      radio1.broken = false;
      act(() => {
        wake();
      });
      await advance(68_000);

      expect(radio1.forgotten).toBe(false);
      expect(getSerialOpenHold(protocol)).toBe(radio1);
    },
  );

  it('MeshCore keeps the radio that a wake brings back when its last attempt ran during the sleep', async () => {
    await connectTo('meshcore', radio1);
    radio1.broken = true;
    const opened = vi.spyOn(radio1, 'open');
    act(() => {
      radio1.unplug();
    });
    const attempts = rfMaxReconnectAttemptsForTransport('serial');
    await runUntil(() => opened.mock.calls.length === attempts - 1, 6_000);
    radio1.broken = false;
    const answer = radio1.stopAnswering();
    await runUntil(() => opened.mock.calls.length === attempts && radio1.state === 'open', 6_000);
    act(() => {
      sleep();
    });
    await advance(500);
    act(() => {
      wake();
    });
    // The search starts now, and the recovery 12 seconds later.
    pullCable();
    answer();
    await advance(90_000);

    expect(radio1.forgotten).toBe(false);
    expect(getSerialOpenHold('meshcore')).toBe(radio1);
  });

  describe.each(['meshtastic', 'meshcore'] as const)(
    'a radio of %s that the user picked for MeshCom by mistake',
    (waiting) => {
      const leaves: Record<string, () => Promise<void>> = {
        'was cancelled': async () => {
          const goOn = await startSlowConnect('meshcom');
          await cancel('meshcom');
          await goOn();
          await advance(3_000);
          expect(radio1.state).toBe('closed');
        },
        'was replaced by one over TCP': async () => {
          await connectTo('meshcom', radio1);
          const tcp = await overTcp('meshcom');
          await runUntil(() => tcp() !== 'pending');
          expect(tcp()).toBe('connected');
        },
        'was replaced by this one': async () => {
          await connectTo('meshcom', radio1);
        },
      };

      it.each(Object.keys(leaves))(
        'is opened after a wake when that connect %s and the next one finds no port',
        async (leave) => {
          radio1.firmware = waiting;
          await failAtAppStart(waiting);
          await leaves[leave]();
          choice = null;
          const next = await start(() => app.current.connect('meshcom', 'serial'));
          await runUntil(() => next() !== 'pending');
          expect(next()).toContain('failed');

          await sleepAndWake();
          await runUntil(() => getSerialOpenHold(waiting) !== null, 300);

          expect(getSerialOpenHold(waiting)).toBe(radio1);
        },
      );

      /** Its link is lost, and the radio is back. It tries to open it again after `ms`. */
      async function waitsForItsNextAttempt(ms: number): Promise<void> {
        radio1.firmware = waiting;
        await connectTo(waiting, radio1);
        radio1.broken = true;
        const opened = vi.spyOn(radio1, 'open');
        pullCable();
        await runUntil(() => opened.mock.calls.length === 4, 600);
        await advance(100);
        radio1.broken = false;
        // The fifth attempt comes 32 seconds after the fourth.
        await advance(31_900 - ms);
        expect(opened).toHaveBeenCalledTimes(4);
      }

      it('is opened again when the user disconnects MeshCom and picks another radio at once', async () => {
        await waitsForItsNextAttempt(9_000);
        await connectTo('meshcom', radio1);
        await advance(4_000);
        const close = radio1.close.bind(radio1);
        vi.spyOn(radio1, 'close').mockImplementationOnce(async () => {
          await new Promise((resolve) => setTimeout(resolve, 2_500));
          await close();
        });
        await cancel('meshcom');
        // The attempt waits for the port to close.
        await advance(1_500);
        const next = await overUsb('meshcom', radio2);
        await runUntil(() => next() !== 'pending');
        await advance(5_000);

        expect(getSerialOpenHold('meshcom')).toBe(radio2);
        expect(getSerialOpenHold(waiting)).toBe(radio1);
      });

      it('is opened again when the user cancels that connect and picks another radio at once', async () => {
        await waitsForItsNextAttempt(1_000);
        const goOn = await startSlowConnect('meshcom');
        await cancel('meshcom');
        await advance(300);
        const next = await overUsb('meshcom', radio2);
        await goOn();
        await runUntil(() => next() !== 'pending');
        await advance(5_000);

        expect(getSerialOpenHold('meshcom')).toBe(radio2);
        expect(getSerialOpenHold(waiting)).toBe(radio1);
      });
    },
  );

  it.each([
    { protocol: 'meshtastic', waiting: 'meshcore' },
    { protocol: 'meshcore', waiting: 'meshtastic' },
    { protocol: 'meshcom', waiting: 'meshtastic' },
    { protocol: 'meshcom', waiting: 'meshcore' },
  ] as const)(
    '$protocol keeps the radio picked last, and $waiting gets back the one picked by mistake',
    async ({ protocol, waiting }) => {
      radio1.firmware = waiting;
      radio2.firmware = protocol;
      await connectTo(waiting, radio1);
      radio1.broken = true;
      const opened = vi.spyOn(radio1, 'open');
      pullCable();
      await runUntil(() => opened.mock.calls.length === 4, 600);
      await advance(100);
      radio1.broken = false;
      // The next attempt comes while the first pick opens its port, and before the second pick.
      await advance(31_900 - 2_000);
      radio1.openMs = 4_000;
      await overUsb(protocol, radio1);
      await advance(2_500);
      await cancel(protocol);
      const next = await overUsb(protocol, radio2);
      await runUntil(() => next() !== 'pending');
      radio1.openMs = 50;
      await advance(5_000);

      expect(getSerialOpenHold(protocol)).toBe(radio2);
      await runUntil(() => getSerialOpenHold(waiting) === radio1.asPort());
      await advance(5_000);
      for (const connected of [protocol, waiting]) {
        expect(app.current[connected].state.status).toBe('configured');
      }
      expect(getSerialOpenHold(protocol)).toBe(radio2);
    },
  );

  it.each(['while the port opens', 'while the picker is open'])(
    'MeshCore gets its radio after a wake when the user cancels a connect of Meshtastic %s, and then the next one',
    async (when) => {
      radio1.firmware = 'meshcore';
      await connectTo('meshcore', radio1);
      radio1.broken = true;
      const opened = vi.spyOn(radio1, 'open');
      pullCable();
      await runUntil(() => opened.mock.calls.length === 4, 600);
      await advance(100);
      radio1.broken = false;
      radio1.openMs = 4_000;
      await overUsb('meshtastic', radio1);
      await advance(when === 'while the port opens' ? 2_500 : 500);
      await cancel('meshtastic');
      // No port is chosen this time.
      const next = await start(() => app.current.connect('meshtastic', 'serial'));
      await runUntil(() => next() !== 'pending');
      expect(next()).toContain('failed');
      radio1.openMs = 50;
      expect(getSerialOpenHold('meshcore')).toBeNull();

      await sleepAndWake();
      let isTaken = false;
      for (let i = 0; i < 200; i++) {
        await advance(100);
        isTaken ||= getSerialOpenHold('meshtastic') !== null;
      }

      expect(isTaken).toBe(false);
      expect(getSerialOpenHold('meshcore')).toBe(radio1);
    },
  );

  describe.each([
    { first: 'meshtastic', second: 'meshcore' },
    { first: 'meshtastic', second: 'meshcom' },
    { first: 'meshcore', second: 'meshtastic' },
    { first: 'meshcore', second: 'meshcom' },
  ] as const)('a radio in use for $first that is picked for $second', ({ first, second }) => {
    const users = () => ({
      [first]: app.current[first].state.status,
      [second]: app.current[second].state.status,
      radio1: (['meshtastic', 'meshcore', 'meshcom'] as const).filter(
        (p) => getSerialOpenHold(p) === radio1.asPort(),
      ),
    });
    const isBack = { [first]: 'configured', [second]: 'disconnected', radio1: [first] };

    /** `second` opens the radio, which gives it no answer. */
    async function openWithoutAnswer(): Promise<void> {
      radio1.firmware = first;
      await overUsb(second, radio1);
      await runUntil(() => getSerialOpenHold(second) !== null);
      await advance(1_000);
      expect(users()).toMatchObject({ [first]: 'disconnected', radio1: [second] });
    }

    /** From now on, the next close of its port takes a while. */
    function closeSlowly(): MockInstance {
      const close = radio1.close.bind(radio1);
      return vi.spyOn(radio1, 'close').mockImplementationOnce(async () => {
        await new Promise((resolve) => setTimeout(resolve, 2_500));
        await close();
      });
    }

    beforeEach(async () => {
      await connectTo(first, radio1);
    });

    it.each([0, 1_000, 3_000])(
      `goes back to ${first} when it does not open twice, %i ms apart`,
      async (pause) => {
        radio1.broken = true;
        for (let i = 0; i < 2; i++) {
          const connect = await overUsb(second, radio1);
          await runUntil(() => connect() !== 'pending');
          expect(connect()).toContain('failed');
          await advance(pause);
        }
        radio1.broken = false;
        await advance(60_000);

        expect(users()).toEqual(isBack);
      },
    );

    it.each([0, 1_000, 3_000])(
      `goes back to ${first} when the user cancels twice while it opens, %i ms apart`,
      async (pause) => {
        radio1.openMs = 3_000;
        for (let i = 0; i < 2; i++) {
          const connect = await overUsb(second, radio1);
          await runUntil(() => radio1.state === 'opening');
          await advance(1_000);
          await cancel(second);
          await runUntil(() => connect() !== 'pending');
          await advance(pause);
        }
        radio1.openMs = 50;
        await advance(60_000);

        expect(users()).toEqual(isBack);
      },
    );

    if (second !== 'meshcom') {
      it.each([0, 1_000, 3_000])(
        `goes back to ${first} when it gives ${second} no answer twice, %i ms apart`,
        async (pause) => {
          await openWithoutAnswer();
          await cancel(second);
          await advance(pause);
          await overUsb(second, radio1);
          await advance(100_000);

          expect(users()).toEqual(isBack);
        },
      );
    }

    it(`goes back to ${first} when its port does not open`, async () => {
      radio1.broken = true;
      const connect = await overUsb(second, radio1);
      await runUntil(() => connect() !== 'pending');
      expect(connect()).toContain('failed');
      radio1.broken = false;
      await advance(30_000);

      expect(users()).toEqual(isBack);
    });

    if (second !== 'meshcom') {
      it(`goes back to ${first} when it does not answer ${second}`, async () => {
        await openWithoutAnswer();
        await advance(60_000);

        expect(users()).toEqual(isBack);
      });

      it(`goes back to ${first}, and a wake opens the one that ${second} had before`, async () => {
        await connectTo(second, radio2);
        radio1.firmware = first;
        const connect = await overUsb(second, radio1);
        await advance(60_000);
        expect(connect()).toContain('serialNoAnswer');
        expect(users()).toEqual(isBack);

        await sleepAndWake();
        await advance(60_000);

        expect(users()).toEqual({ ...isBack, [second]: 'configured' });
        expect(getSerialOpenHold(second)).toBe(radio2);
      });

      it(`goes back to ${first} when it does not answer ${second} after a restart either`, async () => {
        await openWithoutAnswer();
        pullCable();
        await advance(90_000);

        expect(users()).toEqual(isBack);
      });

      it(`goes back to ${first} when the user cancels before it has answered ${second}`, async () => {
        await openWithoutAnswer();
        await cancel(second);
        await advance(10_000);

        expect(users()).toEqual(isBack);
      });

      it(`goes back to ${first} when the user picks another one before it has answered ${second}`, async () => {
        await openWithoutAnswer();
        await connectTo(second, radio2);
        await advance(7_000);

        expect(users()).toEqual({ ...isBack, [second]: 'configured' });
        expect(getSerialOpenHold(second)).toBe(radio2);
      });

      it(`is not for ${first} when the user connects that over TCP before it has answered ${second}`, async () => {
        await openWithoutAnswer();
        const overNetwork = await overTcp(first);
        await advance(60_000);

        expect(overNetwork()).toBe('connected');
        expect(users()[first]).toBe('configured');
        expect(getSerialOpenHold(first)).toBeNull();
      });

      it(`is for ${second} when it restarts there before its first answer`, async () => {
        await openWithoutAnswer();
        radio1.firmware = null;
        pullCable();
        await advance(60_000);

        expect(users()).toEqual({
          [first]: 'disconnected',
          [second]: 'configured',
          radio1: [second],
        });
      });

      it(`is not for ${first} while the user tries ${second} once more`, async () => {
        await openWithoutAnswer();
        await cancel(second);
        await advance(24_500);
        expect(users()).toEqual(isBack);

        // Half a minute after the first try, the second one still waits for an answer.
        await openWithoutAnswer();
        await advance(3_000);

        expect(users()).toMatchObject({ [first]: 'disconnected', radio1: [second] });
      });

      it(`is not for ${second} after that, when ${first} cannot open it any more`, async () => {
        await openWithoutAnswer();
        radio1.broken = true;
        const opened = vi.spyOn(radio1, 'open');
        await runUntil(() => opened.mock.calls.length > 0, 600);
        await disconnect(first);
        radio1.broken = false;
        await advance(30_000);

        expect(users()).toEqual({ [first]: 'disconnected', [second]: 'disconnected', radio1: [] });
      });
    }

    it.each(['cancels', 'picks another one'])(
      `goes back to ${first} when the user %s while it still closes`,
      async (how) => {
        const closed = closeSlowly();
        await overUsb(second, radio1);
        await runUntil(() => closed.mock.calls.length > 0);
        await advance(500);
        if (how === 'cancels') await cancel(second);
        else await overUsb(second, radio2);
        await advance(30_000);

        expect(users()).toMatchObject({ [first]: 'configured', radio1: [first] });
      },
    );

    it.each(['while the picker is open', 'while it still closes'])(
      `stays closed when the user disconnects ${first} %s`,
      async (when) => {
        saveLastConnection(first, { type: 'serial', serialPortId: radio1.name });
        closeSlowly();
        const isPicking = when === 'while the picker is open';
        let pick = () => {};
        if (isPicking) {
          const requestPort = navigator.serial!.requestPort.bind(navigator.serial);
          vi.spyOn(navigator.serial!, 'requestPort').mockImplementationOnce(async () => {
            await new Promise<void>((resolve) => (pick = resolve));
            return requestPort();
          });
        } else await cancel(first);
        radio1.broken = true;
        const connect = await overUsb(second, radio1);
        if (isPicking) await cancel(first);
        await advance(1_000);
        pick();
        await runUntil(() => connect() !== 'pending');
        radio1.broken = false;
        await disconnect(second);
        await sleepAndWake();
        await advance(30_000);

        expect(users()).toEqual({ [first]: 'disconnected', [second]: 'disconnected', radio1: [] });
      },
    );

    /** What the user does with `first` while the port is on its way to `second`. */
    const leave = {
      disconnects: () => start(() => app.current.disconnect(first)),
      'turns off': () =>
        start(() => {
          latchHiddenProtocolStop(first);
          return app.current.disconnect(first);
        }),
      'switches the mesh profile of': () => start(disconnectRfAndClearChannelsForMeshProfileSwitch),
      'connects over TCP': () => overTcp(first),
    };
    const ways = Object.keys(leave) as (keyof typeof leave)[];
    it.each(ways.flatMap((way) => ['', ' slowly'].map((slowly) => ({ way, slowly }))))(
      `is not opened when the user $way ${first} while it closes$slowly`,
      async ({ way, slowly }) => {
        const closed = slowly ? closeSlowly() : null;
        radio1.broken = true;
        const connect = await overUsb(second, radio1);
        if (closed) await runUntil(() => closed.mock.calls.length > 0);
        await advance(closed ? 500 : 1_600);
        const left = await leave[way]();
        await runUntil(() => connect() !== 'pending' && left() !== 'pending');
        radio1.broken = false;
        const opened = vi.spyOn(radio1, 'open');
        await advance(40_000);
        await disconnect(second);
        await sleepAndWake();
        await advance(30_000);

        expect(left()).toBe('connected');
        expect(opened).not.toHaveBeenCalled();
        expect(users()).toMatchObject({
          [first]: way === 'connects over TCP' ? 'configured' : 'disconnected',
          radio1: [],
        });
      },
    );

    it(`is not opened when ${first} goes on to another one, and it still closes`, async () => {
      radio1.broken = true;
      const connect = await overUsb(second, radio1);
      closeSlowly();
      const next = await overUsb(first, radio2);
      await runUntil(() => connect() !== 'pending' && next() !== 'pending');
      radio1.broken = false;
      const opened = vi.spyOn(radio2, 'open');
      await advance(30_000);

      expect(users()).toEqual({ [first]: 'configured', [second]: 'disconnected', radio1: [] });
      expect(getSerialOpenHold(first)).toBe(radio2);
      expect(opened).not.toHaveBeenCalled();
    });

    it(`is not opened when the user has turned off ${first} meanwhile`, async () => {
      radio1.openMs = 3_000;
      await overUsb(second, radio1);
      await runUntil(() => radio1.state === 'opening');
      latchHiddenProtocolStop(first);
      await cancel(second);
      radio1.openMs = 50;
      await advance(30_000);

      expect(users()).toEqual({ [first]: 'disconnected', [second]: 'disconnected', radio1: [] });
    });

    it(`goes back to ${first} when the user cancels while it opens`, async () => {
      radio1.openMs = 3_000;
      await overUsb(second, radio1);
      await runUntil(() => radio1.state === 'opening');
      await cancel(second);
      radio1.openMs = 50;
      await advance(30_000);

      expect(users()).toEqual(isBack);
    });

    it(`goes back to ${first} when the user picks another one for ${second} while it opens`, async () => {
      radio1.openMs = 3_000;
      await overUsb(second, radio1);
      await runUntil(() => radio1.state === 'opening');
      const connect = await overUsb(second, radio2);
      radio1.openMs = 50;
      await runUntil(() => connect() !== 'pending');
      expect(connect()).toBe('connected');
      await advance(30_000);

      expect(users()).toMatchObject({ [first]: 'configured', radio1: [first] });
      expect(getSerialOpenHold(second)).toBe(radio2);
    });

    it(`is not for ${first} while it opens, and not after it has answered ${second}`, async () => {
      radio1.openMs = 9_000;
      const connect = await overUsb(second, radio1);
      await runUntil(() => connect() !== 'pending');
      radio1.openMs = 50;
      expect(connect()).toBe('connected');
      await advance(5_000);
      expect(users()).toEqual({
        [first]: 'disconnected',
        [second]: 'configured',
        radio1: [second],
      });

      await disconnect(second);
      await sleepAndWake();
      await advance(30_000);

      expect(users().radio1).toEqual([]);
    });

    it(`stays with ${first} when the picker is closed`, async () => {
      const opened = vi.spyOn(radio1, 'open');
      choice = null;
      const connect = await start(() => app.current.connect(second, 'serial'));
      await runUntil(() => connect() !== 'pending');
      expect(connect()).toContain('failed');
      await advance(5_000);

      expect(users()).toEqual(isBack);
      expect(opened).not.toHaveBeenCalled();
    });

    it(`is not opened when the user has connected ${first} over TCP meanwhile`, async () => {
      radio1.openMs = 9_000;
      const connect = await overUsb(second, radio1);
      await runUntil(() => radio1.state === 'opening');
      const overNetwork = await overTcp(first);
      radio1.broken = true;
      await runUntil(() => connect() !== 'pending' && overNetwork() !== 'pending');
      radio1.broken = false;
      await advance(30_000);

      expect(overNetwork()).toBe('connected');
      expect(users()).toEqual({ [first]: 'configured', [second]: 'disconnected', radio1: [] });
    });
  });

  it('a radio of MeshCore that is picked for Meshtastic does not depend on MeshCom', async () => {
    await connectTo('meshcore', radio1);
    radio1.firmware = 'meshcore';
    await overUsb('meshtastic', radio1);
    await runUntil(() => getSerialOpenHold('meshtastic') !== null);

    radio2.broken = true;
    const connect = await overUsb('meshcom', radio2);
    await runUntil(() => connect() !== 'pending');
    expect(connect()).toContain('failed');
    await advance(1_000);
    expect(app.current.meshcore.state.status).toBe('disconnected');

    radio2.broken = false;
    await connectTo('meshcom', radio2);
    await cancel('meshtastic');
    await advance(10_000);

    expect(getSerialOpenHold('meshcore')).toBe(radio1);
    expect(app.current.meshcore.state.status).toBe('configured');
    expect(getSerialOpenHold('meshcom')).toBe(radio2);
  });

  describe.each(['meshtastic', 'meshcore'] as const)(
    'a radio in use for MeshCom that is picked for %s',
    (second) => {
      /** For 5 minutes, MeshCom does nothing. Any attempt would replace its state. */
      async function expectNothingOfMeshcom(): Promise<void> {
        const { state } = app.current.meshcom;
        expect(state).toMatchObject({
          status: 'disconnected',
          connectionLoss: false,
          serialNeedsReselect: false,
        });
        await advance(5 * 60_000);
        expect(app.current.meshcom.state).toBe(state);
      }

      const failures = {
        'its port does not open': async () => {
          radio1.broken = true;
          const connect = await overUsb(second, radio1);
          await runUntil(() => connect() !== 'pending');
          expect(connect()).toContain('failed');
          radio1.broken = false;
        },
        'the user cancels while it opens': async () => {
          radio1.openMs = 3_000;
          await overUsb(second, radio1);
          await runUntil(() => radio1.state === 'opening');
          await cancel(second);
          await runUntil(() => radio1.state === 'closed');
          radio1.openMs = 50;
        },
        'the user gives up waiting for its answer': async () => {
          radio1.firmware = 'meshcom';
          await overUsb(second, radio1);
          await runUntil(() => getSerialOpenHold(second) === radio1.asPort());
          await advance(45_000);
          await disconnect(second);
          radio1.firmware = null;
        },
      };
      const hows = Object.keys(failures) as (keyof typeof failures)[];

      beforeEach(async () => {
        // With an id, MeshCom could open the port again without the picker.
        Object.assign(radio1, { portId: radio1.name });
        await connectTo('meshcom', radio1);
      });

      it.each(hows)('is not opened again by MeshCom when %s', async (how) => {
        await failures[how]();
        const opened = vi.spyOn(radio1, 'open');
        await expectNothingOfMeshcom();

        expect(opened).not.toHaveBeenCalled();
      });

      it.each(hows)('nor when %s, and it is picked once more and then given up', async (how) => {
        await failures[how]();
        expect(app.current.meshcom.state.status).toBe('disconnected');
        await connectTo(second, radio1);
        await expectNothingOfMeshcom();

        await disconnect(second);
        const opened = vi.spyOn(radio1, 'open');
        await expectNothingOfMeshcom();

        expect(opened).not.toHaveBeenCalled();
      });
    },
  );

  it('MeshCom opens no radio after a wake when the port that was picked last did not open', async () => {
    await connectTo('meshcom', radio1);
    radio2.broken = true;
    const connect = await overUsb('meshcom', radio2);
    await runUntil(() => connect() !== 'pending');
    expect(connect()).toContain('failed');
    radio2.broken = false;
    const opened = [vi.spyOn(radio1, 'open'), vi.spyOn(radio2, 'open')];
    expect(getLastClaimedSerialPort('meshcom')).toBe(radio2);

    await sleepAndWake();
    await advance(60_000);

    for (const open of opened) expect(open).not.toHaveBeenCalled();
    expect(app.current.meshcom.state).toMatchObject({
      status: 'disconnected',
      serialNeedsReselect: true,
    });
  });

  describe.each(['meshtastic', 'meshcore'] as const)(
    'after %s could not open the radio that was picked for it',
    (protocol) => {
      async function failToOpen(radio: UsbRadio): Promise<void> {
        radio.broken = true;
        const connect = await overUsb(protocol, radio);
        await runUntil(() => connect() !== 'pending');
        expect(connect()).toContain('failed');
        radio.broken = false;
      }

      it('a wake opens the one that worked before', async () => {
        await connectTo(protocol, radio1);
        await failToOpen(radio2);
        await failToOpen(radio2);

        await sleepAndWake();
        await advance(60_000);

        expect(getSerialOpenHold(protocol)).toBe(radio1);
        expect(app.current[protocol].state.status).toBe('configured');
      });

      it.each([
        { link: 'works', opened: 'the one picked last' },
        { link: 'fails', opened: 'the one that worked before' },
      ])('a wake opens $opened after a TCP link that $link', async ({ link }) => {
        await connectTo(protocol, radio1);
        if (link === 'fails') {
          const { tcp } = window.electronAPI[protocol];
          vi.mocked(tcp.connect).mockRejectedValueOnce(new Error('ECONNREFUSED'));
        }
        const connect = await overTcp(protocol);
        await runUntil(() => connect() !== 'pending');
        expect(connect()).toContain(link === 'works' ? 'connected' : 'failed');
        await advance(5_000);
        await failToOpen(radio2);

        await sleepAndWake();
        await advance(60_000);

        expect(getSerialOpenHold(protocol)).toBe(link === 'works' ? radio2 : radio1);
      });

      it('a wake does not open one that the user has disconnected', async () => {
        await connectTo(protocol, radio1);
        await disconnect(protocol);
        await failToOpen(radio2);
        const opened = vi.spyOn(radio1, 'open');

        await sleepAndWake();
        await advance(60_000);

        expect(opened).not.toHaveBeenCalled();
        expect(getSerialOpenHold(protocol)).toBe(radio2);
      });
    },
  );

  it('a radio that restarts when it is opened for MeshCore is opened again, and not the older one', async () => {
    await connectTo('meshcore', radio1);
    const answer = radio2.stopAnswering();
    await overUsb('meshcore', radio2);
    await runUntil(() => radio2.asked > 0);
    pullCable(radio2);
    answer();
    await advance(60_000);

    expect(getSerialOpenHold('meshcore')).toBe(radio2);
    expect(app.current.meshcore.state.status).toBe('configured');
  });

  it('MeshCore gets its radio after a wake when Meshtastic opens it by mistake', async () => {
    radio1.firmware = 'meshtastic';
    radio2.firmware = 'meshcore';
    await connectTo('meshtastic', radio1);
    // Another program has it. From now on, the saved USB device is this one.
    radio2.broken = true;
    const connect = await overUsb('meshcore', radio2);
    await runUntil(() => connect() !== 'pending');
    expect(connect()).toContain('failed');
    radio2.broken = false;

    await sleepAndWake();
    await advance(120_000);

    expect(app.current.meshcore.state.status).toBe('configured');
    expect(getSerialOpenHold('meshcore')).toBe(radio2);
  });
});
