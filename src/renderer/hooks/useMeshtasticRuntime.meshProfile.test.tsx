/**
 * Meshtastic messages and nodes reach the bucket of the active mesh profile while no radio identity
 * is bound (after a disconnect), and the messages of another profile stay out of it.
 *
 * The runtime, the connection driver, the stores and the profile switch are the real ones. The radio
 * and main are simulated: main's `messages` rows are keyed by `identity_id` and its `nodes` rows are
 * shared by all profiles, as `database.ts` keeps them.
 */
import type { MeshDevice } from '@meshtastic/core';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';

import type { SavedMessage, SavedNode } from '@/shared/electron-api.types';
import { meshProfileMtMcIdentityIds } from '@/shared/meshProfileIdentityIds';

import * as connection from '../lib/connection';
import { getIdentityIdForProtocol } from '../lib/identityByProtocol';
import { ensureMeshProfileIdentitiesForProfile } from '../lib/meshProfiles/ensureMeshProfileIdentities';
import { setMeshProfileState } from '../lib/meshProfiles/meshProfileStore';
import { switchMeshProfile } from '../lib/meshProfiles/switchMeshProfile';
import { ensureOfflineProtocolIdentities } from '../lib/offlineProtocolIdentities';
import { MESHTASTIC_MQTT_SECRET_KEY, setSecureSecret } from '../lib/secureSecretStorage';
import { useMeshtasticRuntime } from '../runtime/useMeshtasticRuntime';
import { useIdentityStore } from '../stores/identityStore';
import { useMessageStore } from '../stores/messageStore';
import { useNodeStore } from '../stores/nodeStore';
import { setTakChannels } from '../stores/takChannelStore';
import { useTakRelayPrefsStore } from '../stores/takRelayPrefsStore';
import { setTakSinkActive } from '../stores/takSinkStore';
import { resetMeshtasticMqttElectronMocks } from '../vitestClearHelpers';

vi.mock('../lib/connection', () => ({
  createBleConnection: vi.fn(),
  createConnection: vi.fn(),
  getBlePeripheralIdFromMeshTransport: vi.fn().mockReturnValue(null),
  getSerialPortFromMeshTransport: vi.fn().mockReturnValue(null),
  reconnectSerial: vi.fn(),
  safeDisconnect: vi.fn().mockResolvedValue(undefined),
}));

const TRAVEL = 'travel-uuid-1';
const PROFILES = [
  { id: 'home', name: 'Home', createdAt: 1 },
  { id: TRAVEL, name: 'Travel', createdAt: 2 },
];
const HOME_ID = meshProfileMtMcIdentityIds('home').meshtastic;
const TRAVEL_ID = meshProfileMtMcIdentityIds(TRAVEL).meshtastic;
const HOME_MESHCORE_ID = meshProfileMtMcIdentityIds('home').meshcore;
const TRAVEL_MESHCORE_ID = meshProfileMtMcIdentityIds(TRAVEL).meshcore;

const SELF = 0x10000001;
const ALICE = 0x10000011;
const BOB = 0x10000022;
const DEVICE_CONFIGURED = 7;
/** Valid 16-byte AES-128 manual PSK line for MQTT-only publish in tests. */
const MQTT_PSK_LINE = 'LongFast@0=AAAAAAAAAAAAAAAAAAAAAA==';

/** Reports its node number and that it is configured when the app asks for its configuration. */
function radio(): MeshDevice {
  const listeners = new Map<PropertyKey, Set<(value: unknown) => void>>();
  const report = (name: string, value: unknown) => {
    for (const cb of [...(listeners.get(name) ?? [])]) cb(value);
  };
  const events = new Proxy({} as MeshDevice['events'], {
    get: (_target, name) => ({
      subscribe: (cb: (value: unknown) => void) => {
        const set = listeners.get(name) ?? new Set();
        listeners.set(name, set.add(cb));
        return () => set.delete(cb);
      },
    }),
  });
  const configure = () => {
    report('onMyNodeInfo', { myNodeNum: SELF });
    report('onDeviceStatus', DEVICE_CONFIGURED);
    return Promise.resolve();
  };
  return { configure, complete: vi.fn(), events, transport: {} } as unknown as MeshDevice;
}

/** `messages` has one bucket for each `identity_id`; `nodes` is one table for all profiles. */
class SqliteRows {
  private messages = new Map<string, SavedMessage[]>();
  nodes = new Map<number, SavedNode>();
  private nextId = 1;

  meshcoreContacts: Record<string, { node_id: number; hops_away: number }[]> = {};

  of(id: string): SavedMessage[] {
    const found = this.messages.get(id) ?? [];
    this.messages.set(id, found);
    return found;
  }

  addMessage(id: string, message: Partial<SavedMessage>): void {
    const at = this.nextId++;
    this.of(id).push({
      sender_id: ALICE,
      sender_name: 'Alice',
      payload: '',
      channel: 0,
      timestamp: 1_790_000_000_000 + at * 60_000,
      packetId: 1_000 + at,
      status: 'acked',
      error: null,
      emoji: null,
      replyId: null,
      to: undefined,
      mqttStatus: null,
      receivedVia: 'rf',
      ...message,
      id: at,
    });
  }

  addNode(node_id: number, long_name: string): void {
    this.nodes.set(node_id, { node_id, long_name, source: 'rf' } as SavedNode);
  }

  payloads(id: string): string[] {
    return this.of(id)
      .map((m) => m.payload)
      .sort();
  }

  install(): void {
    const { db } = window.electronAPI;
    vi.mocked(db.getMeshtasticIdentityHydration).mockImplementation((id) =>
      Promise.resolve({
        nodes: [...this.nodes.values()],
        // Main always returns the MeshCore contacts of Home here.
        meshcoreContacts: this.meshcoreContacts[HOME_MESHCORE_ID] ?? [],
        messages: [...this.of(id)].reverse(),
      } as never),
    );
    // Newest first, as SQLite returns them.
    vi.mocked(db.getMessages).mockImplementation((id) =>
      Promise.resolve([...this.of(id ?? HOME_ID)].reverse()),
    );
    vi.mocked(db.getNodes).mockImplementation(() => Promise.resolve([...this.nodes.values()]));
    vi.mocked(db.getMeshcoreContacts).mockImplementation((id) =>
      Promise.resolve(this.meshcoreContacts[id ?? HOME_MESHCORE_ID] ?? []),
    );
    vi.mocked(db.saveMessage).mockImplementation((message) => {
      const { identity_id, ...row } = message as Partial<SavedMessage> & { identity_id: string };
      const saved = this.of(identity_id).some(
        (m) => m.sender_id === row.sender_id && m.packetId === row.packetId,
      );
      if (!saved) this.addMessage(identity_id, row);
      return Promise.resolve();
    });
    vi.mocked(db.saveNode).mockImplementation((node) => {
      const row = { ...this.nodes.get(node.node_id), ...node } as unknown as SavedNode;
      this.nodes.set(node.node_id, row);
      return Promise.resolve();
    });
    vi.mocked(db.deleteNode).mockImplementation((id) => {
      this.nodes.delete(id);
      return Promise.resolve();
    });
  }
}

/** What the node list and Chat show: the store bucket that App resolves for the Meshtastic tab. */
const shownId = (): string => getIdentityIdForProtocol('meshtastic') ?? '';
const shownNames = (): string[] =>
  Object.values(useNodeStore.getState().nodes[shownId()] ?? {})
    .map((n) => n.longName ?? '')
    .sort();
const storeTexts = (id: string): string[] =>
  Object.values(useMessageStore.getState().messages[id] ?? {})
    .map((m) => m.payload)
    .sort();

describe('useMeshtasticRuntime with mesh profiles', () => {
  let sql: SqliteRows;
  let spies: MockInstance[];
  let unmount: (() => void) | undefined;
  let mqttStatus: Parameters<typeof window.electronAPI.mqtt.onStatus>[0];
  let mqttMessage: Parameters<typeof window.electronAPI.mqtt.onMessage>[0];
  let mqttNode: Parameters<typeof window.electronAPI.mqtt.onNodeUpdate>[0];
  let gattDisconnected: Parameters<typeof window.electronAPI.onGattDisconnected>[0];

  beforeEach(() => {
    localStorage.clear();
    resetMeshtasticMqttElectronMocks();
    useNodeStore.setState({ nodes: {} });
    useMessageStore.setState({ messages: {} });
    useIdentityStore.setState({ identities: {}, activeIdentityId: null });
    ensureOfflineProtocolIdentities();
    sql = new SqliteRows();
    sql.addNode(SELF, 'Self');
    sql.addNode(ALICE, 'Alice');
    sql.addNode(BOB, 'Bob');
    sql.addMessage(HOME_ID, { payload: 'home chat' });
    sql.addMessage(TRAVEL_ID, { payload: 'travel chat' });
    sql.install();
    vi.mocked(connection.createConnection).mockImplementation(() => Promise.resolve(radio()));
    vi.mocked(connection.createBleConnection).mockImplementation(() => Promise.resolve(radio()));
    vi.mocked(window.electronAPI.onGattDisconnected).mockImplementation((cb) => {
      gattDisconnected = cb;
      return () => {};
    });
    vi.mocked(window.electronAPI.mqtt.onStatus).mockImplementation((cb) => {
      mqttStatus = cb;
      return () => {};
    });
    vi.mocked(window.electronAPI.mqtt.onMessage).mockImplementation((cb) => {
      mqttMessage = cb;
      return () => {};
    });
    vi.mocked(window.electronAPI.mqtt.onNodeUpdate).mockImplementation((cb) => {
      mqttNode = cb;
      return () => {};
    });
    vi.mocked(window.electronAPI.meshProfiles.setActive).mockResolvedValue(undefined);
    spies = [
      vi.spyOn(console, 'warn').mockImplementation(() => {}),
      vi.spyOn(console, 'error').mockImplementation(() => {}),
    ];
  });

  afterEach(() => {
    unmount?.();
    unmount = undefined;
    for (const spy of spies) spy.mockRestore();
    setTakSinkActive(false);
    resetMeshtasticMqttElectronMocks();
    vi.mocked(window.electronAPI.onGattDisconnected).mockReturnValue(() => {});
    const { db } = window.electronAPI;
    vi.mocked(db.getMessages).mockResolvedValue([]);
    vi.mocked(db.getNodes).mockResolvedValue([]);
    vi.mocked(db.getMeshcoreContacts).mockResolvedValue([]);
    vi.mocked(db.saveMessage).mockResolvedValue(undefined);
    vi.mocked(db.saveNode).mockResolvedValue(undefined);
    vi.mocked(db.deleteNode).mockResolvedValue(undefined);
    setMeshProfileState({ profiles: [], activeProfileId: null, loaded: false });
  });

  interface Runtime {
    current: ReturnType<typeof useMeshtasticRuntime>;
  }

  const settle = () =>
    act(async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 20);
      });
    });

  /** Main reports the broker as connected; the channel key is the profile's own MQTT setting. */
  async function mqttConnects(): Promise<void> {
    await setSecureSecret(
      MESHTASTIC_MQTT_SECRET_KEY,
      JSON.stringify({ channelPsks: [MQTT_PSK_LINE] }),
    );
    act(() => {
      mqttStatus({ status: 'connected', protocol: 'meshtastic' } as never);
    });
    await settle();
  }

  async function mountOnHome({ mqtt = true } = {}): Promise<Runtime> {
    setMeshProfileState({ profiles: PROFILES, activeProfileId: 'home', loaded: true });
    ensureMeshProfileIdentitiesForProfile('home');
    const rendered = renderHook(() => useMeshtasticRuntime());
    unmount = rendered.unmount;
    await act(async () => {
      rendered.result.current.refreshNodesFromDb();
      rendered.result.current.refreshMessagesFromDb();
      await Promise.resolve();
    });
    await settle();
    if (mqtt) await mqttConnects();
    expect(storeTexts(HOME_ID)).toEqual(['home chat']);
    return rendered.result;
  }

  async function switchTo(profileId: string): Promise<void> {
    await act(() => switchMeshProfile(profileId));
    await mqttConnects();
  }

  async function connect(result: Runtime): Promise<void> {
    await act(() => result.current.connect('http', '10.0.0.7'));
    await waitFor(() => {
      expect(result.current.state.status).toBe('configured');
    });
    await settle();
  }

  async function disconnect(result: Runtime): Promise<void> {
    await act(() => result.current.disconnect());
    await settle();
    expect(result.current.state.status).toBe('disconnected');
  }

  async function afterDisconnect(result: Runtime): Promise<void> {
    await connect(result);
    await disconnect(result);
  }

  /** The Bluetooth link is lost and the radio is not back yet. */
  async function whileReconnecting(result: Runtime): Promise<void> {
    await act(() => result.current.connect('ble', undefined, 'aa:aa'));
    await waitFor(() => {
      expect(result.current.state.status).toBe('configured');
    });
    await settle();
    vi.mocked(connection.createBleConnection).mockImplementation(() => new Promise(() => {}));
    act(() => {
      gattDisconnected('meshtastic');
    });
    await settle();
    expect(result.current.state.status).toBe('reconnecting');
  }

  async function receive(payload: string, message: object = {}): Promise<void> {
    act(() => {
      mqttMessage({
        sender_id: BOB,
        sender_name: 'Bob',
        payload,
        channel: 0,
        timestamp: 1_790_000_900_000,
        packetId: 77_000,
        ...message,
      });
    });
    await settle();
  }

  describe.each(
    [
      { when: 'after the radio was disconnected', arrive: afterDisconnect },
      { when: 'while the app reconnects to the radio', arrive: whileReconnecting },
    ].flatMap((state) => [
      { ...state, profile: 'home', id: HOME_ID, saved: 'home chat' },
      { ...state, profile: TRAVEL, id: TRAVEL_ID, saved: 'travel chat' },
    ]),
  )('$when on $profile', ({ arrive, profile, id, saved }) => {
    async function arrived(): Promise<Runtime> {
      const result = await mountOnHome();
      if (profile !== 'home') await switchTo(profile);
      await arrive(result);
      expect(shownId()).toBe(id);
      return result;
    }

    it('shows a message that comes over MQTT, once, also after a reload and a connect', async () => {
      const result = await arrived();

      await receive('over mqtt');

      const both = ['over mqtt', saved].sort();
      expect({ saved: sql.payloads(id), received: storeTexts(id) }).toEqual({
        saved: both,
        received: both,
      });
      await act(async () => {
        result.current.refreshMessagesFromDb();
        await Promise.resolve();
      });
      await settle();
      expect(storeTexts(id)).toEqual(both);
      vi.mocked(connection.createBleConnection).mockImplementation(() => Promise.resolve(radio()));
      await connect(result);
      expect(storeTexts(id)).toEqual(both);
    });

    it('shows a node that is heard over MQTT', async () => {
      await arrived();

      act(() => {
        mqttNode({ node_id: 0x10000033, long_name: 'Carol', protocol: 'meshtastic' } as never);
      });
      await settle();

      expect(shownNames()).toContain('Carol');
    });

    it('takes a deleted node off the list', async () => {
      const result = await arrived();
      expect(shownNames()).toContain('Bob');

      await act(() => result.current.deleteNode(BOB));
      await settle();

      expect(shownNames()).not.toContain('Bob');
    });

    it('takes cleared nodes off the list on a refresh', async () => {
      const result = await arrived();
      sql.nodes.delete(BOB);

      await act(async () => {
        result.current.refreshNodesFromDb();
        await Promise.resolve();
      });
      await settle();

      expect(shownNames()).not.toContain('Bob');
    });
  });

  describe('over MQTT while the app reconnects to the radio', () => {
    const SAVED_PACKET = 0x77;
    const homeRows = () => Object.values(useMessageStore.getState().messages[HOME_ID] ?? {});
    const homeRow = (payload: string) => homeRows().find((m) => m.payload === payload);

    async function reconnecting(): Promise<Runtime> {
      sql.of(HOME_ID)[0].packetId = SAVED_PACKET;
      const result = await mountOnHome();
      await whileReconnecting(result);
      return result;
    }

    it('shows a sent message and that it was sent', async () => {
      const result = await reconnecting();

      act(() => {
        result.current.sendMessage('sent over mqtt');
      });
      await settle();

      expect(homeRows().map((m) => m.payload)).toEqual(['home chat', 'sent over mqtt']);
      expect(homeRow('sent over mqtt')?.mqttStatus).toBe('acked');
    });

    it('can answer a message', async () => {
      const result = await reconnecting();

      act(() => {
        result.current.sendMessage('answer', 0, undefined, SAVED_PACKET);
      });
      await settle();

      expect(homeRow('answer')?.replyTo).toBe(String(SAVED_PACKET));
    });

    it('can react to a message, and shows the reaction', async () => {
      const result = await reconnecting();

      await act(() => result.current.sendReaction('👍', SAVED_PACKET, 0));
      await settle();

      expect(homeRows().filter((m) => m.tapback)).toMatchObject([
        { payload: '👍', replyTo: String(SAVED_PACKET) },
      ]);
    });

    it('marks a message of the radio that comes again as heard both ways', async () => {
      await reconnecting();

      await receive('home chat', { sender_id: ALICE, packetId: SAVED_PACKET });

      expect(homeRows()).toMatchObject([{ payload: 'home chat', receivedVia: 'both' }]);
    });

    it('lists the sender of a message when it is a new node', async () => {
      await reconnecting();
      const before = Object.keys(useNodeStore.getState().nodes[HOME_ID] ?? {});

      await receive('hello', { sender_id: 0x10000044, sender_name: 'Dave' });

      expect(before).not.toContain(String(0x10000044));
      expect(Object.keys(useNodeStore.getState().nodes[HOME_ID] ?? {})).toContain(
        String(0x10000044),
      );
    });

    it('does not send a message to TAK before the radio is back', async () => {
      const { pushChatMessage } = window.electronAPI.tak;
      const key = '0123456789abcdef';
      await reconnecting();
      setTakChannels(HOME_ID, [
        { protocol: 'meshtastic', index: 0, key, name: 'LongFast', atakName: '#MT LongFast' },
      ]);
      useTakRelayPrefsStore.getState().setChannelMode(HOME_ID, 'selected');
      useTakRelayPrefsStore.getState().setChatChannel(HOME_ID, key, true);
      setTakSinkActive(true);
      vi.mocked(pushChatMessage).mockClear();
      // Past the time in which a message counts as the broker's backlog.
      const later = Date.now() + 60_000;
      const clock = vi.spyOn(Date, 'now').mockReturnValue(later);

      await receive('over mqtt', { timestamp: later });
      clock.mockRestore();

      expect(storeTexts(HOME_ID)).toContain('over mqtt');
      expect(pushChatMessage).not.toHaveBeenCalled();
    });
  });

  describe('after a connect that failed while MQTT is off', () => {
    async function afterFailedConnect(): Promise<Runtime> {
      const result = await mountOnHome({ mqtt: false });
      vi.mocked(connection.createConnection).mockRejectedValue(new Error('ECONNREFUSED'));
      await act(async () => {
        await result.current.connect('http', '10.0.0.7').catch(() => {});
      });
      await settle();
      expect(result.current.state.status).toBe('disconnected');
      return result;
    }

    it('takes a deleted node off the list', async () => {
      const result = await afterFailedConnect();

      await act(() => result.current.deleteNode(BOB));
      await settle();

      expect(shownNames()).not.toContain('Bob');
    });

    it('takes cleared nodes off the list on a refresh', async () => {
      const result = await afterFailedConnect();
      sql.nodes.delete(BOB);

      await act(async () => {
        result.current.refreshNodesFromDb();
        await Promise.resolve();
      });
      await settle();

      expect(shownNames()).not.toContain('Bob');
    });
  });

  describe('Home messages stay out of a travel profile', () => {
    it('after the travel radio connects, and after it disconnects', async () => {
      const result = await mountOnHome();
      await switchTo(TRAVEL);
      expect(storeTexts(TRAVEL_ID)).toEqual(['travel chat']);

      await connect(result);
      expect(storeTexts(TRAVEL_ID)).toEqual(['travel chat']);

      await disconnect(result);
      expect(storeTexts(TRAVEL_ID)).toEqual(['travel chat']);
      expect(result.current.messages.map((m) => m.payload)).toEqual(['travel chat']);
    });

    it('after the switch to an empty profile', async () => {
      sql.of(TRAVEL_ID).length = 0;
      const result = await mountOnHome();

      await switchTo(TRAVEL);

      expect(result.current.messages.map((m) => m.payload)).toEqual([]);
    });

    it('after the switch to an empty profile while the saved Home messages are read', async () => {
      sql.of(TRAVEL_ID).length = 0;
      const result = await mountOnHome();
      const homeRows = [...sql.of(HOME_ID)];
      let answer!: () => void;
      vi.mocked(window.electronAPI.db.getMessages).mockImplementationOnce(async () => {
        await new Promise<void>((resolve) => {
          answer = resolve;
        });
        return homeRows;
      });
      act(() => {
        result.current.refreshMessagesFromDb();
      });

      await switchTo(TRAVEL);
      answer();
      await settle();

      expect(result.current.messages.map((m) => m.payload)).toEqual([]);
    });

    it('and Home is exactly as it was after the switch back', async () => {
      const result = await mountOnHome();
      await switchTo(TRAVEL);
      await afterDisconnect(result);

      await switchTo('home');

      expect(shownId()).toBe(HOME_ID);
      expect(storeTexts(HOME_ID)).toEqual(['home chat']);
      expect(sql.payloads(HOME_ID)).toEqual(['home chat']);
    });
  });

  describe('the hops of a node that only MeshCore knows', () => {
    const shownHops = () =>
      Object.fromEntries(
        Object.values(useNodeStore.getState().nodes[shownId()] ?? {}).map((n) => [
          n.longName,
          n.hopsAway,
        ]),
      );

    beforeEach(() => {
      sql.meshcoreContacts = {
        [HOME_MESHCORE_ID]: [
          { node_id: ALICE, hops_away: 1 },
          { node_id: BOB, hops_away: 1 },
        ],
        [TRAVEL_MESHCORE_ID]: [{ node_id: ALICE, hops_away: 4 }],
      };
    });

    it('come from the profile in use after a switch', async () => {
      await mountOnHome();
      await switchTo(TRAVEL);
      expect(shownHops()).toMatchObject({ Alice: 4, Bob: undefined });

      await switchTo('home');
      expect(shownHops()).toMatchObject({ Alice: 1, Bob: 1 });
    });

    it('come from the profile in use after the nodes are read again', async () => {
      const result = await mountOnHome();
      await switchTo(TRAVEL);
      useNodeStore.setState({ nodes: {} });

      act(() => {
        result.current.refreshNodesFromDb();
      });
      await settle();

      expect(result.current.nodes.get(ALICE)?.hops_away).toBe(4);
      expect(result.current.nodes.get(BOB)?.hops_away).toBeUndefined();
    });
  });
});
