/**
 * MeshCore contacts and messages stay in the bucket of the active mesh profile while no radio
 * identity is bound (before a connect, after a disconnect, after a failed OpenHop reopen).
 *
 * The runtime, the connection driver, the stores and the profile switch are the real ones. Main is
 * simulated: its TCP bridge, and its SQLite rows keyed by `identity_id` as `database.ts` keeps them.
 */
import { act, renderHook } from '@testing-library/react';
import { useLayoutEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';

import { meshProfileMtMcIdentityIds } from '@/shared/meshProfileIdentityIds';
import { touch } from '@/shared/touch';

import { pushAppToast } from '../components/Toast';
import { hydrateIdentityStoresFromDb } from '../lib/hydrateIdentityStoresFromDb';
import i18n from '../lib/i18n';
import { getIdentityIdForProtocol } from '../lib/identityByProtocol';
import {
  isMeshcoreTcpOpenHopDeadAccepted,
  setMeshcoreTcpOpenHopDeadAccepted,
} from '../lib/meshcore/meshcoreTcpInitBurst';
import { resetMeshcoreColdStoreHydratedForTests } from '../lib/meshcoreColdStoreHydration';
import {
  isMeshcoreLocallyDeletedContact,
  resetMeshcoreLocallyDeletedContactsForTests,
} from '../lib/meshcoreLocallyDeletedContacts';
import { ensureMeshProfileIdentitiesForProfile } from '../lib/meshProfiles/ensureMeshProfileIdentities';
import { setMeshProfileState } from '../lib/meshProfiles/meshProfileStore';
import { bootstrapMeshProfiles, switchMeshProfile } from '../lib/meshProfiles/switchMeshProfile';
import { ensureOfflineProtocolIdentities } from '../lib/offlineProtocolIdentities';
import { meshcoreProtocol } from '../lib/protocols/MeshCoreProtocol';
import { resetStartupDbPruneForTests } from '../lib/startupDbPrune';
import { mockConsoleWarn } from '../lib/vitestConsoleMock';
import { useIdentityStore } from '../stores/identityStore';
import { useMessageStore } from '../stores/messageStore';
import { useNodeStore } from '../stores/nodeStore';
import { setTakChannels } from '../stores/takChannelStore';
import { useTakRelayPrefsStore } from '../stores/takRelayPrefsStore';
import { setTakSinkActive } from '../stores/takSinkStore';

const SELF_PUBKEY = new Uint8Array(32).fill(0x5a);

const rpc = vi.hoisted(() => ({
  selfKey: new Uint8Array(32),
  getContacts: (): Promise<unknown> => Promise.resolve([]),
  removeContact: (): Promise<unknown> => Promise.resolve(),
  waitingMessages: [] as unknown[],
}));

vi.mock('@liamcottle/meshcore.js', () => {
  class MockConnection {
    private handlers = new Map<string | number, Set<(...args: unknown[]) => void>>();

    on(event: string | number, cb: (...args: unknown[]) => void) {
      const set = this.handlers.get(event) ?? new Set();
      this.handlers.set(event, set.add(cb));
    }
    off(event: string | number, cb: (...args: unknown[]) => void) {
      this.handlers.get(event)?.delete(cb);
    }
    once(event: string | number, cb: (...args: unknown[]) => void) {
      const onceCb = (...args: unknown[]) => {
        this.off(event, onceCb);
        cb(...args);
      };
      this.on(event, onceCb);
    }
    emit(event: string | number, ...args: unknown[]) {
      for (const cb of [...(this.handlers.get(event) ?? [])]) cb(...args);
    }
    async close() {
      await Promise.resolve();
    }
    async onConnected() {
      await Promise.resolve();
    }
    onDisconnected() {
      this.emit('disconnected');
    }
    onDataReceived(bytes: Uint8Array) {
      touch(bytes);
    }
    getSelfInfo = () =>
      Promise.resolve({
        publicKey: rpc.selfKey,
        name: 'TCP test radio',
        type: 1,
        txPower: 20,
        maxTxPower: 22,
        advLat: 0,
        advLon: 0,
        radioFreq: 910525,
        radioBw: 62500,
        radioSf: 7,
        radioCr: 5,
      });
    getContacts = () => rpc.getContacts();
    removeContact = () => rpc.removeContact();
    resetPath = () => Promise.resolve();
    getChannels = () =>
      Promise.resolve([{ channelIdx: 0, name: 'Public', secret: new Uint8Array(16) }]);
    syncDeviceTime = () => Promise.resolve();
    syncNextMessage = () => Promise.resolve(null);
    getWaitingMessages = () => Promise.resolve(rpc.waitingMessages.splice(0));
    getBatteryVoltage = vi.fn().mockResolvedValue({ batteryMilliVolts: 4200 });
    sendFloodAdvert = vi.fn().mockResolvedValue(undefined);
    sendCommandSendChannelTxtMsg = async () => {
      await Promise.resolve();
      this.emit(0); // ResponseCodes.Ok
    };
    // No indexed channel reads: the init falls back to getChannels() above.
    sendToRadioFrame = vi
      .fn()
      .mockRejectedValue(new Error('Radio did not report a supported channel capacity'));
  }

  return {
    CayenneLpp: { parse: vi.fn().mockReturnValue([]) },
    Connection: MockConnection,
    SerialConnection: MockConnection,
    WebSerialConnection: MockConnection,
  };
});

vi.mock('../components/Toast', () => ({ pushAppToast: vi.fn() }));

import { useMeshcoreRuntime } from '../runtime/useMeshcoreRuntime';
import { resetMeshcoreRuntimeElectronMocks } from '../vitestClearHelpers';
import { MESHCORE_ROOM_MESSAGE_CHANNEL } from './meshcore/meshcoreHookPreamble';
import { useAppStartupDbPrune } from './useAppStartupDbPrune';

const TRAVEL = 'travel-uuid-1';
const PROFILES = [
  { id: 'home', name: 'Home', createdAt: 1 },
  { id: TRAVEL, name: 'Travel', createdAt: 2 },
];
const HOME_ID = meshProfileMtMcIdentityIds('home').meshcore;
const TRAVEL_ID = meshProfileMtMcIdentityIds(TRAVEL).meshcore;

const HOME_ONLY = 0x11;
const SHARED = 0x22;
const ROOM = 0x33;
const TRAVEL_ONLY = 0x44;
const REPEATER = 0x55;
const CHAT_CONTACT = 1;
const REPEATER_CONTACT = 2;
const ROOM_CONTACT = 3;

/** A public key whose node id (`pubkeyToNodeId`) is `id`. */
const keyHex = (id: number) => id.toString(16).padStart(2, '0') + '00'.repeat(31);

/** Main answers an invoke in a later turn, with the rows as they were when it read them. */
const fromMain = <T,>(value: T): Promise<T> =>
  new Promise((resolve) => {
    setTimeout(() => {
      resolve(value);
    }, 1);
  });

type SaveContact = Parameters<typeof window.electronAPI.db.saveMeshcoreContact>[0];
type SaveMessage = Parameters<typeof window.electronAPI.db.saveMeshcoreMessage>[0];
type ContactRow = Partial<SaveContact> & {
  node_id: number;
  contact_type: number;
  favorited?: number;
};
type MessageRow = SaveMessage & { id: number };

/** `meshcore_contacts` and `meshcore_messages`, one bucket for each `identity_id`. */
class ProfileRows {
  private rows = new Map<string, { contacts: ContactRow[]; messages: MessageRow[] }>();
  private nextId = 1;

  of(id: string): { contacts: ContactRow[]; messages: MessageRow[] } {
    const found = this.rows.get(id) ?? { contacts: [], messages: [] };
    this.rows.set(id, found);
    return found;
  }

  addContact(id: string, node_id: number, adv_name: string, contact_type = CHAT_CONTACT): void {
    this.of(id).contacts.push({
      node_id,
      public_key: keyHex(node_id),
      adv_name,
      contact_type,
      last_advert: 1_790_000_000,
      adv_lat: null,
      adv_lon: null,
      favorited: 0,
      nickname: null,
      hops_away: null,
      on_radio: 1,
    });
  }

  addMessage(id: string, message: Partial<SaveMessage> & { payload: string }): void {
    const row = {
      sender_id: SHARED,
      sender_name: 'Shared',
      channel_idx: 0,
      status: 'acked',
      packet_id: null,
      emoji: null,
      reply_id: null,
      to_node: null,
      received_via: 'rf',
      ...message,
    };
    this.of(id).messages.push({
      ...row,
      timestamp: message.timestamp ?? 1_790_000_000_000 + this.nextId * 60_000,
      id: this.nextId++,
    });
  }

  names(id: string): string[] {
    return this.of(id)
      .contacts.map((c) => c.nickname ?? c.adv_name ?? '')
      .sort();
  }

  payloads(id: string): string[] {
    return this.of(id)
      .messages.map((m) => m.payload)
      .sort();
  }

  install(): void {
    const { db } = window.electronAPI;
    vi.mocked(db.getMeshcoreIdentityHydration).mockImplementation((id) =>
      fromMain({
        contacts: [...this.of(id).contacts],
        nodes: [],
        hopHistory: [],
        messages: [...this.of(id).messages],
      }),
    );
    vi.mocked(db.getMeshcoreContacts).mockImplementation((id) =>
      fromMain([...this.of(id).contacts] as never),
    );
    vi.mocked(db.getMeshcoreMessagesForHydration).mockImplementation((id) =>
      fromMain([...this.of(id).messages]),
    );
    vi.mocked(db.getMeshcoreMessages).mockImplementation((id) =>
      fromMain([...this.of(id ?? HOME_ID).messages]),
    );
    vi.mocked(db.saveMeshcoreMessage).mockImplementation((message) => {
      const { messages } = this.of(message.identity_id ?? HOME_ID);
      const saved = messages.some(
        (m) => m.payload === message.payload && m.timestamp === message.timestamp,
      );
      if (!saved) messages.push({ ...message, id: this.nextId++ });
      return Promise.resolve();
    });
    vi.mocked(db.saveMeshcoreContact).mockImplementation((contact) => {
      const { contacts } = this.of(contact.identity_id);
      const saved = contacts.find((c) => c.node_id === contact.node_id);
      if (saved) contacts[contacts.indexOf(saved)] = { ...saved, ...contact };
      else contacts.push({ contact_type: CHAT_CONTACT, ...contact });
      return Promise.resolve();
    });
    // A Room contact takes its posts with it (`deleteMeshcoreContactOn`).
    vi.mocked(db.deleteMeshcoreContact).mockImplementation((id, nodeId) => {
      const bucket = this.of(id);
      const before = bucket.contacts.length;
      bucket.contacts = bucket.contacts.filter((c) => c.node_id !== nodeId);
      bucket.messages = bucket.messages.filter((m) => m.room_server_id !== nodeId);
      return Promise.resolve({ changes: before - bucket.contacts.length }) as never;
    });
    vi.mocked(db.clearMeshcoreContacts).mockImplementation((id) => {
      this.of(id).contacts = [];
      return Promise.resolve();
    });
    vi.mocked(db.clearMeshcoreRepeaters).mockImplementation((id) => {
      const bucket = this.of(id);
      bucket.contacts = bucket.contacts.filter((c) => c.contact_type !== REPEATER_CONTACT);
      return Promise.resolve();
    });
    vi.mocked(db.clearMeshcoreRooms).mockImplementation((id) => {
      const bucket = this.of(id);
      bucket.contacts = bucket.contacts.filter((c) => c.contact_type !== ROOM_CONTACT);
      bucket.messages = bucket.messages.filter((m) => m.room_server_id == null);
      return Promise.resolve();
    });
  }
}

/** The radio as main's TCP bridge (`src/main/ipc/tcp-bridge.ts`) presents it to the renderer. */
class TcpRadio {
  reachable = true;
  private up = false;
  private listeners = new Set<() => void>();

  install(): void {
    const { tcp } = window.electronAPI.meshcore;
    vi.mocked(tcp.connect).mockImplementation(() => {
      this.up = this.reachable;
      if (this.up) return Promise.resolve();
      // 'error' rejects the invoke; 'close' comes in a later turn of main's event loop.
      setTimeout(() => {
        this.reportClosed();
      }, 5);
      return Promise.reject(new Error('connect ECONNREFUSED 10.0.0.7:5000'));
    });
    // A close main asked for itself is never reported.
    vi.mocked(tcp.disconnect).mockResolvedValue(undefined);
    vi.mocked(tcp.write).mockResolvedValue(undefined);
    vi.mocked(tcp.onData).mockReturnValue(() => {});
    vi.mocked(tcp.onDisconnected).mockImplementation((cb) => {
      this.listeners.add(cb);
      return () => {
        this.listeners.delete(cb);
      };
    });
  }

  close(): void {
    if (!this.up) return;
    this.up = false;
    this.reportClosed();
  }

  private reportClosed(): void {
    for (const cb of [...this.listeners]) cb();
  }
}

/** What the node list and Chat show: the store bucket that App resolves for the MeshCore tab. */
const shownId = (): string => getIdentityIdForProtocol('meshcore') ?? '';
const storeNames = (id: string): string[] =>
  Object.values(useNodeStore.getState().nodes[id] ?? {})
    .map((n) => n.longName ?? '')
    .sort();
const storeTexts = (id: string): string[] =>
  Object.values(useMessageStore.getState().messages[id] ?? {})
    .map((m) => m.payload)
    .sort();

describe('useMeshcoreRuntime with mesh profiles', () => {
  let sql: ProfileRows;
  let radio: TcpRadio;
  let spies: MockInstance[];
  let unmount: (() => void) | undefined;
  let rerender: () => void;
  let receiveMqtt: Parameters<typeof window.electronAPI.mqtt.onMeshcoreChat>[0];

  beforeEach(() => {
    localStorage.clear();
    resetMeshcoreRuntimeElectronMocks();
    vi.mocked(pushAppToast).mockClear();
    resetMeshcoreLocallyDeletedContactsForTests();
    resetMeshcoreColdStoreHydratedForTests();
    setMeshcoreTcpOpenHopDeadAccepted(false);
    useNodeStore.setState({ nodes: {} });
    useMessageStore.setState({ messages: {} });
    useIdentityStore.setState({ identities: {}, activeIdentityId: null });
    ensureOfflineProtocolIdentities();
    rpc.selfKey = SELF_PUBKEY;
    rpc.getContacts = () => Promise.resolve([]);
    rpc.removeContact = () => Promise.resolve();
    sql = new ProfileRows();
    sql.addContact(HOME_ID, HOME_ONLY, 'HomeOnly');
    sql.addContact(HOME_ID, SHARED, 'Shared');
    sql.addContact(HOME_ID, ROOM, 'Room', ROOM_CONTACT);
    sql.addContact(HOME_ID, REPEATER, 'Repeater', REPEATER_CONTACT);
    sql.addMessage(HOME_ID, { payload: 'home chat' });
    sql.addContact(TRAVEL_ID, TRAVEL_ONLY, 'TravelOnly');
    sql.addContact(TRAVEL_ID, SHARED, 'Shared');
    sql.addContact(TRAVEL_ID, ROOM, 'Room', ROOM_CONTACT);
    sql.addContact(TRAVEL_ID, REPEATER, 'Repeater', REPEATER_CONTACT);
    sql.addMessage(TRAVEL_ID, { payload: 'travel chat' });
    for (const [id, payload] of [
      [HOME_ID, 'home post'],
      [TRAVEL_ID, 'travel post'],
    ]) {
      sql.addMessage(id, {
        payload,
        channel_idx: MESHCORE_ROOM_MESSAGE_CHANNEL,
        room_server_id: ROOM,
      });
    }
    sql.install();
    radio = new TcpRadio();
    radio.install();
    vi.mocked(window.electronAPI.mqtt.onMeshcoreChat).mockImplementation((cb) => {
      receiveMqtt = cb;
      return () => {};
    });
    vi.mocked(window.electronAPI.meshProfiles.setActive).mockResolvedValue(undefined);
    spies = [
      vi.spyOn(meshcoreProtocol, 'subscribe').mockReturnValue(() => {}),
      vi.spyOn(meshcoreProtocol, 'destroyDevice').mockResolvedValue(undefined),
      vi.spyOn(meshcoreProtocol, 'discoverSelf').mockResolvedValue({ publicKey: SELF_PUBKEY }),
      mockConsoleWarn().spy,
      vi.spyOn(console, 'error').mockImplementation(() => {}),
    ];
    // Fake clock that still moves with real time, so connect setup timers run normally.
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });

  afterEach(() => {
    unmount?.();
    unmount = undefined;
    vi.useRealTimers();
    for (const spy of spies) spy.mockRestore();
    vi.mocked(window.electronAPI.mqtt.onMeshcoreChat).mockReturnValue(() => {});
    vi.mocked(window.electronAPI.meshProfiles.list).mockResolvedValue([]);
    vi.mocked(window.electronAPI.appSettings.getAll).mockResolvedValue({});
    setMeshProfileState({ profiles: [], activeProfileId: null, loaded: false });
    setMeshcoreTcpOpenHopDeadAccepted(false);
    resetMeshcoreLocallyDeletedContactsForTests();
    resetStartupDbPruneForTests();
  });

  interface Runtime {
    current: ReturnType<typeof useMeshcoreRuntime>;
  }

  /** Let the clock run in one-second steps until `done`, for at most `seconds`. */
  async function runFor(seconds: number, done: () => boolean = () => false): Promise<void> {
    for (let i = 0; i < seconds && !done(); i++) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000);
      });
    }
  }

  /** Let real and simulated time pass until `done`. */
  async function until(done: () => boolean): Promise<void> {
    for (let i = 0; i < 200 && !done(); i++) {
      await act(async () => {
        await new Promise((resolve) => {
          setTimeout(resolve, 10);
        });
      });
    }
    expect(done()).toBe(true);
  }

  /** Start `work` and return how it ended, or 'pending'. */
  async function start(work: () => Promise<unknown>): Promise<() => string> {
    let outcome = 'pending';
    await act(async () => {
      void work().then(
        () => {
          outcome = 'done';
        },
        (e: unknown) => {
          outcome = String(e);
        },
      );
      await vi.advanceTimersByTimeAsync(0);
    });
    return () => outcome;
  }

  async function mountOnHome(): Promise<Runtime> {
    setMeshProfileState({ profiles: PROFILES, activeProfileId: 'home', loaded: true });
    ensureMeshProfileIdentitiesForProfile('home');
    const rendered = renderHook(() => useMeshcoreRuntime());
    unmount = rendered.unmount;
    rerender = rendered.rerender;
    await runFor(2);
    return rendered.result;
  }

  async function switchTo(profileId: string): Promise<void> {
    await act(() => switchMeshProfile(profileId));
    await runFor(2);
  }

  async function connect(result: Runtime): Promise<void> {
    const connected = await start(() => result.current.connect('tcp', '10.0.0.7:5000'));
    await runFor(60, () => connected() !== 'pending');
    await runFor(2);
    expect({ connect: connected(), status: result.current.state.status }).toEqual({
      connect: 'done',
      status: 'configured',
    });
  }

  async function disconnect(result: Runtime): Promise<void> {
    await act(() => result.current.disconnect());
    await runFor(2);
    expect(result.current.state.status).toBe('disconnected');
  }

  async function travelAfterDisconnect(): Promise<Runtime> {
    const result = await mountOnHome();
    await switchTo(TRAVEL);
    await connect(result);
    await disconnect(result);
    expect(shownId()).toBe(TRAVEL_ID);
    return result;
  }

  const HOME_NAMES = ['HomeOnly', 'Repeater', 'Room', 'Shared'];
  const HOME_TEXTS = ['home chat', 'home post'];
  const TRAVEL_NAMES = ['Repeater', 'Room', 'Shared', 'TravelOnly'];
  const TRAVEL_TEXTS = ['travel chat', 'travel post'];

  const contacts = () => ({
    home: { saved: sql.names(HOME_ID), shown: storeNames(HOME_ID) },
    travel: { saved: sql.names(TRAVEL_ID), shown: storeNames(TRAVEL_ID) },
  });
  const both = (names: string[]) => ({ saved: names, shown: names });
  const repeaterOnRadio = {
    publicKey: Uint8Array.from([REPEATER, ...new Array<number>(31).fill(0)]),
    type: REPEATER_CONTACT,
  };

  describe('after the travel radio was disconnected', () => {
    it.each<{ action: string; act: (runtime: Runtime['current']) => unknown; left: string[] }>([
      {
        action: 'deleting a contact',
        act: (runtime) => runtime.deleteNode(SHARED),
        left: ['Repeater', 'Room', 'TravelOnly'],
      },
      {
        action: 'clearing the repeaters',
        act: (runtime) => runtime.clearAllRepeaters(),
        left: ['Room', 'Shared', 'TravelOnly'],
      },
      {
        action: 'clearing the rooms',
        act: (runtime) => runtime.clearAllRooms(),
        left: ['Repeater', 'Shared', 'TravelOnly'],
      },
      {
        action: 'importing a contact',
        act: (runtime) => {
          vi.mocked(window.electronAPI.meshcore.openJsonFile).mockResolvedValueOnce(
            JSON.stringify([{ name: 'Imported', public_key: keyHex(0x77) }]),
          );
          return runtime.importContacts();
        },
        left: ['Imported', 'Repeater', 'Room', 'Shared', 'TravelOnly'],
      },
      {
        action: 'reloading what is saved',
        act: (runtime) =>
          Promise.all([runtime.refreshNodesFromDb(), runtime.refreshMessagesFromDb()]),
        left: ['Repeater', 'Room', 'Shared', 'TravelOnly'],
      },
    ])('$action changes only the travel contacts', async ({ act: change, left }) => {
      const result = await travelAfterDisconnect();

      await act(async () => {
        await change(result.current);
      });
      await runFor(1);

      expect(contacts()).toEqual({ home: both(HOME_NAMES), travel: both(left) });
      expect(pushAppToast).not.toHaveBeenCalled();
    });

    it('deleting a room takes its posts here, not those of the same room on Home', async () => {
      const result = await travelAfterDisconnect();

      await act(() => result.current.deleteNode(ROOM));
      await runFor(1);

      expect({ home: sql.payloads(HOME_ID), travel: sql.payloads(TRAVEL_ID) }).toEqual({
        home: HOME_TEXTS,
        travel: ['travel chat'],
      });
    });
  });

  it('clearing the repeaters while the radio is connected also takes them off the radio', async () => {
    const result = await mountOnHome();
    await connect(result);
    const removeContact = vi.fn(() => Promise.resolve());
    rpc.getContacts = () => Promise.resolve([repeaterOnRadio]);
    rpc.removeContact = removeContact;

    await act(() => result.current.clearAllRepeaters());

    expect(removeContact).toHaveBeenCalledOnce();
    expect(contacts().home).toEqual(both(['HomeOnly', 'Room', 'Shared']));
    expect(pushAppToast).not.toHaveBeenCalled();
  });

  describe('work of the travel profile that ends after the switch to Home', () => {
    let releases: (() => void)[] = [];
    // A switch that still waits would block the switches of the next test.
    afterEach(() => {
      for (const release of releases) release();
      releases = [];
    });

    /** What main or the radio answers is held back until `release`. */
    function held<T>(answer: () => Promise<T>): { read: () => Promise<T>; release: () => void } {
      let release!: () => void;
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      releases.push(release);
      return {
        read: async () => {
          const value = await answer();
          await released;
          return value;
        },
        release,
      };
    }

    /** Home as the panels show it, and as the runtime itself holds it. */
    const homeIsWhole = (result: Runtime) => {
      expect({
        contacts: contacts().home,
        messages: storeTexts(HOME_ID),
        runtimeNodes: [...result.current.getNodes().values()].map((n) => n.long_name).sort(),
        publicKeys: [...result.current.meshcorePubKeyHexByNodeId.keys()].sort(),
        travelMessagesInRuntime: result.current.messages
          .map((m) => m.payload)
          .filter((text) => TRAVEL_TEXTS.includes(text)),
      }).toEqual({
        contacts: both(HOME_NAMES),
        messages: HOME_TEXTS,
        runtimeNodes: HOME_NAMES,
        publicKeys: [HOME_ONLY, SHARED, ROOM, REPEATER],
        travelMessagesInRuntime: [],
      });
    };

    it.each<{
      action: string;
      act: (runtime: Runtime['current']) => Promise<void>;
      left: string[];
    }>([
      {
        action: 'deleting a contact',
        act: (runtime) => runtime.deleteNode(SHARED),
        left: ['Repeater', 'Room', 'TravelOnly'],
      },
      {
        action: 'clearing the repeaters',
        act: (runtime) => runtime.clearAllRepeaters(),
        left: ['Room', 'Shared', 'TravelOnly'],
      },
    ])(
      '$action, which the radio answers late, changes only travel',
      async ({ act: work, left }) => {
        const result = await mountOnHome();
        await switchTo(TRAVEL);
        await connect(result);
        rpc.getContacts = () => Promise.resolve([repeaterOnRadio]);
        const answer = held(() => Promise.resolve());
        rpc.removeContact = async () => {
          await answer.read();
          throw new Error('write after end');
        };
        const ended = await start(() => work(result.current));
        await runFor(1);

        await switchTo('home');
        expect(ended()).toBe('pending');
        answer.release();
        await runFor(1);

        expect(ended()).toBe('done');
        homeIsWhole(result);
        expect(contacts().travel).toEqual(both(left));
      },
    );

    it.each<{ late: string; radioIsLate: boolean }>([
      { late: 'the radio answers late', radioIsLate: true },
      { late: 'the database answers late', radioIsLate: false },
    ])('clearing all contacts, when $late, changes only travel', async ({ radioIsLate }) => {
      // The node id of SELF_PUBKEY is 0, and a clear then leaves out the radio.
      rpc.selfKey = Uint8Array.from([0x5a, ...new Array<number>(31).fill(0)]);
      const result = await mountOnHome();
      await switchTo(TRAVEL);
      await connect(result);
      const answer = held(() => Promise.resolve());
      if (radioIsLate) {
        rpc.getContacts = () => Promise.resolve([repeaterOnRadio]);
        rpc.removeContact = async () => {
          await answer.read();
          throw new Error('write after end');
        };
      } else {
        vi.mocked(window.electronAPI.db.clearMeshcoreContacts).mockImplementationOnce((id) => {
          sql.of(id).contacts = [];
          return answer.read();
        });
      }
      const ended = await start(() => result.current.clearAllMeshcoreContacts());

      await switchTo('home');
      expect(ended()).toBe('pending');
      answer.release();
      await runFor(1);

      expect(ended()).toBe('done');
      homeIsWhole(result);
      expect(sql.names(TRAVEL_ID)).toEqual([]);
    });

    it('a delete that the travel radio answers late leaves the contact on Home reachable', async () => {
      const result = await mountOnHome();
      await switchTo(TRAVEL);
      await connect(result);
      const answer = held(() => Promise.resolve());
      rpc.removeContact = answer.read;
      const ended = await start(() => result.current.deleteNode(SHARED));
      await switchTo('home');
      await connect(result);
      expect(ended()).toBe('pending');

      answer.release();
      await runFor(1);

      expect(ended()).toBe('done');
      // Refused for a contact without a key.
      expect(await act(() => result.current.resetContactPath(SHARED))).toBe(true);
      // Its sender is found by the start of that key.
      rpc.waitingMessages = [
        {
          contactMessage: {
            pubKeyPrefix: Uint8Array.from([SHARED, 0, 0, 0, 0, 0]),
            pathLen: 0,
            txtType: 0,
            senderTimestamp: Math.floor(Date.now() / 1000),
            text: 'direct message',
            snr: null,
          },
        },
      ];
      await act(() => result.current.syncWaitingMessages());
      const received = Object.values(useMessageStore.getState().messages[HOME_ID] ?? {});
      expect(received.find((m) => m.payload === 'direct message')?.from).toBe(SHARED);
    });

    it('a delete that could not be saved is taken back on travel, not on Home', async () => {
      const result = await mountOnHome();
      await act(() => result.current.deleteNode(SHARED));
      await switchTo(TRAVEL);
      const { db } = window.electronAPI;
      const failed = held(() => Promise.resolve());
      vi.mocked(db.deleteMeshcoreContact).mockImplementationOnce(async () => {
        await failed.read();
        throw new Error('database is locked');
      });
      const ended = await start(() => result.current.deleteNode(SHARED));

      await switchTo('home');
      expect(ended()).toBe('pending');
      failed.release();
      await runFor(1);
      const marked = { home: isMeshcoreLocallyDeletedContact(SHARED), travel: true };
      await switchTo(TRAVEL);
      marked.travel = isMeshcoreLocallyDeletedContact(SHARED);

      expect({ ended: ended(), marked }).toEqual({
        ended: 'done',
        marked: { home: true, travel: false },
      });
      expect(contacts().travel).toEqual(both(TRAVEL_NAMES));
    });

    it.each<{ what: string; reload: (runtime: Runtime['current']) => Promise<void> }>([
      { what: 'contacts', reload: (runtime) => runtime.refreshNodesFromDb() },
      { what: 'messages', reload: (runtime) => runtime.refreshMessagesFromDb() },
    ])('a reload of the saved $what puts nothing of travel into Home', async ({ reload }) => {
      // Known only from its message, so the reload of the messages adds it to the contacts.
      sql.of(TRAVEL_ID).messages[0].sender_id = 0x66;
      sql.of(TRAVEL_ID).messages[0].sender_name = 'Chatter';
      const result = await travelAfterDisconnect();
      const { db } = window.electronAPI;
      const contactRows = held(() => fromMain([...sql.of(TRAVEL_ID).contacts]));
      const messageRows = held(() => fromMain([...sql.of(TRAVEL_ID).messages]));
      vi.mocked(db.getMeshcoreContacts).mockImplementationOnce(contactRows.read);
      vi.mocked(db.getMeshcoreMessagesForHydration).mockImplementationOnce(messageRows.read);
      const ended = await start(() => reload(result.current));

      await switchTo('home');
      expect(ended()).toBe('pending');
      contactRows.release();
      messageRows.release();
      await runFor(1);

      expect(ended()).toBe('done');
      homeIsWhole(result);
    });

    it('clearing the repeaters, when the saved contacts come late, changes only what is saved of travel', async () => {
      // Kept there by a clear, but not on travel, where it is no favorite.
      sql.of(HOME_ID).contacts.find((c) => c.node_id === REPEATER)!.favorited = 1;
      const result = await mountOnHome();
      await switchTo(TRAVEL);
      await connect(result);
      const { db } = window.electronAPI;
      const contactRows = held(() => fromMain([...sql.of(TRAVEL_ID).contacts]));
      vi.mocked(db.getMeshcoreContacts).mockImplementationOnce(contactRows.read);
      const ended = await start(() => result.current.clearAllRepeaters());

      await switchTo('home');
      await connect(result);
      const removeFromHomeRadio = vi.fn(() => Promise.resolve());
      const noFavorite = Uint8Array.from([0x66, ...new Array<number>(31).fill(0)]);
      rpc.getContacts = () => Promise.resolve([{ ...repeaterOnRadio, publicKey: noFavorite }]);
      rpc.removeContact = removeFromHomeRadio;
      expect(ended()).toBe('pending');
      contactRows.release();
      await runFor(1);

      expect(ended()).toBe('done');
      expect(removeFromHomeRadio).not.toHaveBeenCalled();
      expect(contacts()).toEqual({
        home: both(HOME_NAMES),
        travel: both(['Room', 'Shared', 'TravelOnly']),
      });
      expect(result.current.getNodes().has(REPEATER)).toBe(true);
      // The travel radio still has the repeater.
      expect(pushAppToast).toHaveBeenCalledExactlyOnceWith(
        i18n.t('meshcore.errors.removeContactFailed'),
        'warning',
      );
    });

    it('an import, when the saved contacts come late, changes only what is saved of travel', async () => {
      const result = await travelAfterDisconnect();
      const { db, meshcore } = window.electronAPI;
      vi.mocked(meshcore.openJsonFile).mockResolvedValueOnce(
        JSON.stringify([
          { name: 'Imported', public_key: keyHex(0x77) },
          { name: 'Renamed', public_key: keyHex(SHARED) },
        ]),
      );
      const contactRows = held(() => fromMain([...sql.of(TRAVEL_ID).contacts]));
      vi.mocked(db.getMeshcoreContacts).mockImplementationOnce(contactRows.read);
      const importedAt = Math.floor(Date.now() / 1000);
      const ended = await start(() => result.current.importContacts());

      await switchTo('home');
      expect(ended()).toBe('pending');
      contactRows.release();
      await runFor(1);

      expect(ended()).toBe('done');
      homeIsWhole(result);
      expect(sql.names(TRAVEL_ID)).toEqual([
        'Imported',
        'Renamed',
        'Repeater',
        'Room',
        'TravelOnly',
      ]);
      // A known contact was not heard at the time of the import.
      const lastAdvert = (id: number) =>
        sql.of(TRAVEL_ID).contacts.find((c) => c.node_id === id)?.last_advert;
      expect(lastAdvert(SHARED)).toBe(1_790_000_000);
      expect(lastAdvert(0x77)).toBeGreaterThanOrEqual(importedAt);
    });

    it('a reload of the saved contacts after the switch shows what was added to Home', async () => {
      const result = await mountOnHome();
      await switchTo(TRAVEL);
      await switchTo('home');
      sql.addContact(HOME_ID, 0x77, 'Added');

      await act(() => result.current.refreshNodesFromDb());
      await runFor(1);

      expect(result.current.getNodes().get(0x77)?.long_name).toBe('Added');
    });

    it('a reload also shows what was added to Home when its radio connected during the switch', async () => {
      const result = await mountOnHome();
      await switchTo(TRAVEL);
      const meshtasticRows = held(() =>
        fromMain({ nodes: [], meshcoreContacts: [], messages: [] }),
      );
      vi.mocked(window.electronAPI.db.getMeshtasticIdentityHydration).mockImplementationOnce(
        meshtasticRows.read,
      );
      const switched = await start(() => switchMeshProfile('home'));
      await runFor(1);
      expect(shownId()).toBe(HOME_ID);
      await connect(result);
      expect(switched()).toBe('pending');
      meshtasticRows.release();
      await runFor(2);
      expect(switched()).toBe('done');
      sql.addContact(HOME_ID, 0x77, 'Added');

      await act(() => result.current.refreshNodesFromDb());
      await runFor(1);

      expect(result.current.getNodes().get(0x77)?.long_name).toBe('Added');
    });

    it('a reload of the saved contacts during the switch puts nothing of travel into Home', async () => {
      const result = await mountOnHome();
      await switchTo(TRAVEL);
      const { db } = window.electronAPI;
      // The Home contacts are loaded, but the runtime still holds those of travel.
      const meshtasticRows = held(() =>
        fromMain({ nodes: [], meshcoreContacts: [], messages: [] }),
      );
      vi.mocked(db.getMeshtasticIdentityHydration).mockImplementationOnce(meshtasticRows.read);
      const switched = await start(() => switchMeshProfile('home'));
      await runFor(1);
      expect(storeNames(shownId())).toEqual(HOME_NAMES);
      // As App does all the time. React then runs the state update of the reload at once.
      act(() => {
        rerender();
      });

      await act(() => result.current.refreshNodesFromDb());
      expect(switched()).toBe('pending');
      meshtasticRows.release();
      await runFor(2);

      expect(switched()).toBe('done');
      homeIsWhole(result);
    });
  });

  it('a contact deleted on travel before each profile had its own marks stays deleted', async () => {
    localStorage.setItem(
      'mesh-client:meshcoreLocallyDeletedContacts',
      JSON.stringify([TRAVEL_ONLY]),
    );
    sql.of(TRAVEL_ID).contacts = sql
      .of(TRAVEL_ID)
      .contacts.filter((c) => c.node_id !== TRAVEL_ONLY);
    sql.addMessage(TRAVEL_ID, {
      payload: 'older travel chat',
      sender_id: TRAVEL_ONLY,
      sender_name: 'TravelOnly',
    });
    await mountOnHome();

    await switchTo(TRAVEL);

    expect(contacts().travel).toEqual(both(['Repeater', 'Room', 'Shared']));
  });

  it('a contact deleted on travel is still there when the app starts on Home', async () => {
    const result = await travelAfterDisconnect();
    await act(() => result.current.deleteNode(SHARED));
    unmount?.();
    useNodeStore.setState({ nodes: {} });
    useMessageStore.setState({ messages: {} });
    resetMeshcoreColdStoreHydratedForTests();

    await mountOnHome();

    expect(contacts().home).toEqual(both(HOME_NAMES));
  });

  describe('Home contacts and messages stay out of a travel profile', () => {
    const travelOnly = (result: Runtime, empty = false) => {
      const names = empty ? [] : TRAVEL_NAMES;
      const texts = empty ? [] : TRAVEL_TEXTS;
      expect(shownId()).toBe(TRAVEL_ID);
      expect({
        nodes: storeNames(TRAVEL_ID),
        messages: storeTexts(TRAVEL_ID),
        runtimeNodes: [...result.current.nodes.values()].map((n) => n.long_name).sort(),
        // The list of the hook itself is empty after a disconnect; Chat reads the store.
        homeMessagesInRuntime: result.current.messages
          .map((m) => m.payload)
          .filter((text) => HOME_TEXTS.includes(text)),
      }).toEqual({ nodes: names, messages: texts, runtimeNodes: names, homeMessagesInRuntime: [] });
    };

    it('after a switch, before any radio is connected', async () => {
      const result = await mountOnHome();
      expect(storeNames(shownId())).toEqual(HOME_NAMES);

      await switchTo(TRAVEL);

      travelOnly(result);
    });

    it('and the public keys shown are those of the travel contacts', async () => {
      const result = await mountOnHome();

      await switchTo(TRAVEL);

      expect([...result.current.meshcorePubKeyHexByNodeId.keys()].sort()).toEqual(
        [TRAVEL_ONLY, SHARED, ROOM, REPEATER].sort(),
      );
    });

    it('and a name given on Home is not used for the contact on the travel radio', async () => {
      sql.of(HOME_ID).contacts.find((c) => c.node_id === SHARED)!.nickname = 'Named on Home';
      rpc.getContacts = () =>
        Promise.resolve([
          {
            publicKey: Uint8Array.from([SHARED, ...new Array<number>(31).fill(0)]),
            type: CHAT_CONTACT,
            flags: 0,
            outPathLen: 0,
            outPath: new Uint8Array(64),
            advName: 'Shared',
            lastAdvert: 1_790_000_000,
            advLat: 0,
            advLon: 0,
          },
        ]);
      const result = await mountOnHome();
      expect(storeNames(HOME_ID)).toContain('Named on Home');

      await switchTo(TRAVEL);
      await connect(result);

      expect(storeNames(TRAVEL_ID)).toEqual(TRAVEL_NAMES);
    });

    it('after the switch to an empty profile', async () => {
      sql.of(TRAVEL_ID).contacts = [];
      sql.of(TRAVEL_ID).messages = [];
      const result = await mountOnHome();

      await switchTo(TRAVEL);

      travelOnly(result, true);
    });

    it('after the travel radio connects', async () => {
      const result = await mountOnHome();
      await switchTo(TRAVEL);
      await connect(result);
      expect({ nodes: storeNames(TRAVEL_ID), messages: storeTexts(TRAVEL_ID) }).toEqual({
        nodes: TRAVEL_NAMES,
        messages: TRAVEL_TEXTS,
      });

      await disconnect(result);

      travelOnly(result);
    });

    it.each(
      [
        { profileLoads: 'after the saved contacts', homeShownFirst: true },
        { profileLoads: 'while the saved contacts load', homeShownFirst: false },
      ].flatMap((order) => [
        { ...order, travel: 'it', empty: false },
        { ...order, travel: 'an empty one', empty: true },
      ]),
    )('after a launch on $travel that loads $profileLoads', async ({ homeShownFirst, empty }) => {
      if (empty) {
        sql.of(TRAVEL_ID).contacts = [];
        sql.of(TRAVEL_ID).messages = [];
      }
      let loadProfile!: () => void;
      const profileLoaded = new Promise<void>((resolve) => {
        loadProfile = resolve;
      });
      vi.mocked(window.electronAPI.meshProfiles.list).mockImplementation(async () => {
        await profileLoaded;
        return PROFILES;
      });
      vi.mocked(window.electronAPI.appSettings.getAll).mockResolvedValue({
        'meshProfiles.activeId': TRAVEL,
      });
      let answerRead = () => {};
      if (!homeShownFirst) {
        const read = vi.mocked(window.electronAPI.db.getMeshcoreIdentityHydration);
        const answer = read.getMockImplementation()!;
        read.mockImplementationOnce(async (...args) => {
          await new Promise<void>((resolve) => {
            answerRead = resolve;
          });
          return answer(...args);
        });
      }
      // The order in App: the runtime, the profiles, the startup prune.
      const rendered = renderHook(() => {
        const runtime = useMeshcoreRuntime();
        useLayoutEffect(() => {
          ensureOfflineProtocolIdentities();
          void bootstrapMeshProfiles();
        }, []);
        useAppStartupDbPrune(onPruned);
        return runtime;
      });
      unmount = rendered.unmount;
      const read = vi.mocked(window.electronAPI.db.getMeshcoreIdentityHydration);
      await until(() => read.mock.calls.length > 0);
      expect(read.mock.calls[0][0]).toBe(HOME_ID);
      await until(() => !homeShownFirst || rendered.result.current.nodes.has(HOME_ONLY));

      loadProfile();
      await until(() => read.mock.calls.some(([id]) => id === TRAVEL_ID));
      await runFor(5);
      answerRead();
      await runFor(5);

      travelOnly(rendered.result, empty);

      sql.addContact(TRAVEL_ID, 0x77, 'Added');
      await act(() => rendered.result.current.refreshNodesFromDb());
      await runFor(1);
      expect(rendered.result.current.getNodes().get(0x77)?.long_name).toBe('Added');
    });

    it('and Home is exactly as it was after the switch back', async () => {
      const result = await mountOnHome();
      await switchTo(TRAVEL);
      await connect(result);
      await act(() => result.current.deleteNode(SHARED));

      await switchTo('home');

      expect({
        shown: shownId(),
        nodes: storeNames(shownId()),
        messages: storeTexts(shownId()),
        runtimeNodes: [...result.current.nodes.values()].map((n) => n.long_name).sort(),
      }).toEqual({
        shown: HOME_ID,
        nodes: HOME_NAMES,
        messages: HOME_TEXTS,
        runtimeNodes: HOME_NAMES,
      });
    });
  });

  describe('a channel message that comes over MQTT without a radio', () => {
    async function receive(text: string, senderName = 'Bob', senderNodeId = 0x42): Promise<void> {
      await act(async () => {
        receiveMqtt({ text, channelIdx: 0, senderName, senderNodeId, timestamp: Date.now() });
        await vi.advanceTimersByTimeAsync(0);
      });
      await runFor(1);
    }

    /** Chat has it once: now, after reloads from SQLite, and after the next connect. */
    async function expectShownOnce(result: Runtime, profileId: string): Promise<void> {
      const id = meshProfileMtMcIdentityIds(profileId).meshcore;
      const count = () => storeTexts(shownId()).filter((text) => text === 'over mqtt').length;
      const counts: Record<string, number> = { received: count() };
      for (const messagesMode of ['upsert', 'replace'] as const) {
        await act(() =>
          hydrateIdentityStoresFromDb('meshcore', id, {
            nodes: true,
            messages: true,
            messagesMode,
          }),
        );
        counts[messagesMode] = count();
      }
      radio.reachable = true;
      rpc.getContacts = () => Promise.resolve([]);
      await connect(result);
      counts.connected = count();
      expect({ id: shownId(), counts }).toEqual({
        id,
        counts: { received: 1, upsert: 1, replace: 1, connected: 1 },
      });
    }

    it('is in Chat after a launch on Home', async () => {
      const result = await mountOnHome();
      await receive('over mqtt');
      expect(contacts().home).toEqual(both(['Bob', ...HOME_NAMES]));
      await expectShownOnce(result, 'home');
    });

    it('is in Chat after a disconnect on a travel profile', async () => {
      const result = await travelAfterDisconnect();
      await receive('over mqtt');
      expect(storeTexts(HOME_ID)).not.toContain('over mqtt');
      await expectShownOnce(result, TRAVEL);
    });

    it('saves its sender in the travel contacts when only Home knows that contact', async () => {
      await mountOnHome();
      await switchTo(TRAVEL);

      await receive('over mqtt', 'HomeOnly', HOME_ONLY);

      expect(contacts().travel).toEqual(both(['HomeOnly', ...TRAVEL_NAMES]));
    });

    it('is not sent to TAK, as the radio channels of that profile are gone', async () => {
      const { pushChatMessage } = window.electronAPI.tak;
      const key = '1122334455667788';
      await travelAfterDisconnect();
      setTakChannels(TRAVEL_ID, [
        { protocol: 'meshcore', index: 0, key, name: 'Public', atakName: '#MC Public' },
      ]);
      useTakRelayPrefsStore.getState().setChannelMode(TRAVEL_ID, 'selected');
      useTakRelayPrefsStore.getState().setChatChannel(TRAVEL_ID, key, true);
      setTakSinkActive(true);
      vi.mocked(pushChatMessage).mockClear();

      await receive('over mqtt');

      setTakSinkActive(false);
      expect(pushChatMessage).not.toHaveBeenCalled();
    });

    it('is in Chat after an OpenHop reopen that failed', async () => {
      // OpenHop: the companion closes the socket itself during the setup.
      rpc.getContacts = () => {
        radio.close();
        return new Promise(() => {});
      };
      const result = await mountOnHome();
      await connect(result);
      expect(isMeshcoreTcpOpenHopDeadAccepted()).toBe(true);
      radio.reachable = false;
      const sent = await start(() => result.current.sendMessage('hello', 0));
      await runFor(60, () => sent() !== 'pending');
      expect({ sent: sent(), status: result.current.state.status }).toEqual({
        sent: expect.stringMatching(/Error/) as string,
        status: 'configured',
      });

      await receive('over mqtt');

      await expectShownOnce(result, 'home');
    });
  });
});

const onPruned = () => {};
