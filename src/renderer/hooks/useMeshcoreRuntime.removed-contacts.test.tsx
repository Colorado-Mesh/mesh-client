/**
 * Contacts that the user removes, against a simulated radio. The runtime, the marks and the stores
 * are the real ones; the radio and the rows of `meshcore_contacts` are simulated.
 */
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { bytesToHex } from '@/shared/hexBytes';
import { touch } from '@/shared/touch';

import { pushAppToast } from '../components/Toast';
import {
  buildMeshcoreDeviceBackupEnvelope,
  serializeDeviceBackupEnvelope,
} from '../lib/deviceBackup/buildDeviceBackup';
import { connectionDriver } from '../lib/drivers/ConnectionDriver';
import i18n from '../lib/i18n';
import { getIdentityIdForProtocol } from '../lib/identityByProtocol';
import { setMeshcoreContactOnRadio } from '../lib/meshcore/meshcoreContactOnRadio';
import { resetMeshcoreColdStoreHydratedForTests } from '../lib/meshcoreColdStoreHydration';
import {
  checkListedMeshcoreContact,
  isMeshcoreLocallyDeletedContact,
  markMeshcoreLocallyDeletedContact,
  meshcoreContactListOrigin,
  requestMeshcoreRadioRemove,
  resetMeshcoreLocallyDeletedContactsForTests,
} from '../lib/meshcoreLocallyDeletedContacts';
import { pubkeyToNodeId } from '../lib/meshcoreUtils';
import { ensureMeshProfileIdentitiesForProfile } from '../lib/meshProfiles/ensureMeshProfileIdentities';
import { setMeshProfileState } from '../lib/meshProfiles/meshProfileStore';
import { ensureOfflineProtocolIdentities } from '../lib/offlineProtocolIdentities';
import { sendChatOnIdentity } from '../lib/sendChatOnIdentity';
import { useMeshcoreRuntime } from '../runtime/useMeshcoreRuntime';
import { useIdentityStore } from '../stores/identityStore';
import { addMessage, useMessageStore } from '../stores/messageStore';
import { useNodeStore } from '../stores/nodeStore';
import { resetMeshcoreRuntimeElectronMocks } from '../vitestClearHelpers';

interface RadioContact {
  publicKey: Uint8Array;
  type: number;
  advName: string;
  lastAdvert: number;
  advLat: number;
  advLon: number;
  flags: number;
  outPathLen: number;
  outPath: Uint8Array;
}

/** A radio and the contacts in it, also while the app is not connected to it. */
class Radio {
  /** Keys that the app asked it to remove. */
  removeRequests: string[] = [];
  /** How it answers the next Remove; by default it removes the contact. */
  nextRemove: (() => Promise<void>) | null = null;
  /** The name of a contact that gets lost on the way to the app. */
  lost: string | null = null;
  /** Tells the connected app that the radio heard a contact in its list (code 0x80). */
  hear: (publicKey: Uint8Array) => void = () => {};
  contacts: RadioContact[];

  constructor(
    readonly selfKey: Uint8Array,
    ...contacts: RadioContact[]
  ) {
    this.contacts = contacts;
  }

  getContacts(): Promise<RadioContact[]> {
    return Promise.resolve(this.contacts.filter((c) => c.advName !== this.lost));
  }

  removeContact(publicKey: Uint8Array): Promise<void> {
    const hex = bytesToHex(publicKey);
    this.removeRequests.push(hex);
    const answer = this.nextRemove;
    this.nextRemove = null;
    if (answer) return answer();
    this.contacts = this.contacts.filter((c) => bytesToHex(c.publicKey) !== hex);
    return Promise.resolve();
  }

  addOrUpdateContact(contact: RadioContact): Promise<void> {
    const hex = bytesToHex(contact.publicKey);
    const at = this.contacts.findIndex((c) => bytesToHex(c.publicKey) === hex);
    if (at < 0) this.contacts.push(contact);
    else this.contacts[at] = contact;
    return Promise.resolve();
  }

  names(): string[] {
    return this.contacts.map((c) => c.advName);
  }
}

/** The radio on the cable. */
let plugged: Radio;

vi.mock('@liamcottle/meshcore.js', () => {
  class MockConnection {
    private handlers = new Map<string | number, Set<(...args: unknown[]) => void>>();

    constructor() {
      plugged.hear = (publicKey) => {
        this.emit(128, { publicKey });
      };
    }
    on(event: string | number, cb: (...args: unknown[]) => void) {
      this.handlers.set(event, (this.handlers.get(event) ?? new Set()).add(cb));
    }
    off(event: string | number, cb: (...args: unknown[]) => void) {
      this.handlers.get(event)?.delete(cb);
    }
    once(event: string | number, cb: (...args: unknown[]) => void) {
      this.on(event, cb);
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
      return undefined;
    }
    onDataReceived(bytes: Uint8Array) {
      touch(bytes);
    }
    getSelfInfo = () =>
      Promise.resolve({
        name: 'Radio',
        publicKey: plugged.selfKey,
        type: 1,
        txPower: 22,
        radioFreq: 902_000_000,
      });
    getContacts = () => {
      this.emit(2, { count: plugged.contacts.length });
      return plugged.getContacts();
    };
    removeContact = (publicKey: Uint8Array) => plugged.removeContact(publicKey);
    addOrUpdateContact = (publicKey: Uint8Array, type: number, flags: number, ...rest: never[]) => {
      const [outPathLen, outPath, advName, lastAdvert, advLat, advLon] = rest;
      const route = { outPathLen, outPath };
      const advert = { advName, lastAdvert, advLat, advLon };
      return plugged.addOrUpdateContact({ publicKey, type, flags, ...route, ...advert });
    };
    getChannels = () =>
      Promise.resolve([{ channelIdx: 0, name: 'Public', secret: new Uint8Array(16) }]);
    deviceQuery = () =>
      Promise.resolve({ firmwareVer: 1, firmware_build_date: 'test', manufacturerModel: 'test' });
    syncDeviceTime = () => Promise.resolve();
    getBatteryVoltage = () => Promise.resolve({ batteryMilliVolts: 4200 });
    /** Takes every direct message. */
    sendCommandSendTxtMsg = () => {
      this.emit(6, { result: 0, expectedAckCrc: 7, estTimeout: 1000 });
      return Promise.resolve();
    };
    /** Answers the channel reads: one channel. */
    sendToRadioFrame = (data: Uint8Array) => {
      if (data[0] === 22) this.emit('rx', Uint8Array.from([13, 14, 100, 1, 0, 0, 0, 0]));
      else if (data[0] === 31)
        this.emit(18, { channelIdx: data[1], name: 'Public', secret: new Uint8Array(16) });
      else return Promise.reject(new Error('not simulated'));
      return Promise.resolve();
    };
  }
  return {
    CayenneLpp: { parse: vi.fn().mockReturnValue([]) },
    Connection: MockConnection,
    SerialConnection: MockConnection,
    WebSerialConnection: MockConnection,
  };
});

vi.mock('../components/Toast', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  pushAppToast: vi.fn(),
}));

const key = (fill: number) => new Uint8Array(32).fill(fill, 0, 31);

const radioContact = (publicKey: Uint8Array, advName: string): RadioContact => ({
  publicKey,
  type: 2,
  advName,
  lastAdvert: 1_790_000_000,
  advLat: 0,
  advLon: 0,
  flags: 0,
  outPathLen: 0,
  outPath: new Uint8Array(0),
});

const HILL_KEY = key(0x21);
const HILL = pubkeyToNodeId(HILL_KEY);
const hill = () => radioContact(HILL_KEY, 'Hill');
const VALLEY_KEY = key(0x42);
const VALLEY = pubkeyToNodeId(VALLEY_KEY);
const valley = () => radioContact(VALLEY_KEY, 'Valley');

type SavedContact = Parameters<typeof window.electronAPI.db.saveMeshcoreContactsBatch>[0][number];

/** The rows of `meshcore_contacts`, as `database.ts` saves them. */
class ContactRows {
  rows = new Map<number, SavedContact>();

  install(): void {
    const { db } = window.electronAPI;
    const all = () => [...this.rows.values()];
    vi.mocked(db.getMeshcoreContacts).mockImplementation(() => Promise.resolve(all() as never));
    vi.mocked(db.getMeshcoreContactById).mockImplementation((_identityId, nodeId) =>
      Promise.resolve((this.rows.get(nodeId) ?? null) as never),
    );
    vi.mocked(db.getMeshcoreIdentityHydration).mockImplementation(() =>
      Promise.resolve({ contacts: all(), nodes: [], hopHistory: [], messages: [] } as never),
    );
    vi.mocked(db.markAllMeshcoreContactsOffRadio).mockImplementation(() => {
      this.offRadio(() => true);
      return Promise.resolve();
    });
    vi.mocked(db.saveMeshcoreContactsBatch).mockImplementation((rows, snapshotBefore) => {
      if (snapshotBefore)
        this.offRadio((row) => (row.last_synced_from_radio ?? '') < snapshotBefore);
      for (const row of rows) {
        const saved = this.rows.get(row.node_id);
        const on_radio = row.on_radio ?? saved?.on_radio ?? null;
        this.rows.set(row.node_id, { ...saved, ...row, on_radio });
      }
      return Promise.resolve(rows.length);
    });
    vi.mocked(db.deleteMeshcoreContact).mockImplementation((_identityId, nodeId) => {
      this.rows.delete(nodeId);
      return Promise.resolve();
    });
  }

  private offRadio(which: (row: SavedContact) => boolean): void {
    for (const [id, row] of this.rows) if (which(row)) this.rows.set(id, { ...row, on_radio: 0 });
  }
}

describe('a contact that the user removes', () => {
  let rows: ContactRows;
  let app: { current: ReturnType<typeof useMeshcoreRuntime> };
  let unmount: (() => void) | undefined;

  beforeEach(() => {
    localStorage.clear();
    resetMeshcoreRuntimeElectronMocks();
    resetMeshcoreLocallyDeletedContactsForTests();
    resetMeshcoreColdStoreHydratedForTests();
    useNodeStore.setState({ nodes: {} });
    useMessageStore.setState({ messages: {} });
    useIdentityStore.setState({ identities: {}, activeIdentityId: null });
    ensureOfflineProtocolIdentities();
    const home = { id: 'home', name: 'Home', createdAt: 1 };
    setMeshProfileState({ profiles: [home], activeProfileId: home.id, loaded: true });
    ensureMeshProfileIdentitiesForProfile(home.id);
    vi.mocked(pushAppToast).mockClear();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    rows = new ContactRows();
    rows.install();
    Object.defineProperty(navigator, 'serial', {
      configurable: true,
      value: {
        requestPort: () =>
          Promise.resolve({
            open: () => Promise.resolve(),
            close: () => Promise.resolve(),
            readable: null,
            writable: null,
            getInfo: () => ({ usbVendorId: 0x1234, usbProductId: 0x5678 }),
            addEventListener: () => undefined,
            removeEventListener: () => undefined,
          }),
      },
    });
    unmount = undefined;
  });

  afterEach(() => {
    unmount?.();
    setMeshProfileState({ profiles: [], activeProfileId: null, loaded: false });
    resetMeshcoreLocallyDeletedContactsForTests();
    vi.restoreAllMocks();
  });

  async function connect(radio: Radio): Promise<void> {
    plugged = radio;
    if (!unmount) {
      const rendered = renderHook(() => useMeshcoreRuntime());
      app = rendered.result;
      unmount = rendered.unmount;
    }
    await act(async () => {
      await app.current.connect('serial');
    });
    await waitFor(() => {
      expect(app.current.state.status).toBe('configured');
    });
  }

  async function disconnect(): Promise<void> {
    await act(async () => {
      await app.current.disconnect();
    });
  }

  async function remove(nodeId: number): Promise<void> {
    await act(async () => {
      await app.current.deleteNode(nodeId);
    });
  }

  async function refresh(): Promise<void> {
    await act(async () => {
      await app.current.refreshContacts();
    });
  }

  /** What an open profile switch or the archiving of the open profile changes first. */
  function openProfile(id: string): void {
    act(() => {
      setMeshProfileState({ activeProfileId: id });
    });
  }

  /** Writes the contacts to the radio from a backup file. */
  function restore(...list: RadioContact[]) {
    const contacts = list.map(({ publicKey, type, advName }) => ({
      public_key: bytesToHex(publicKey),
      type,
      adv_name: advName,
    }));
    const file = buildMeshcoreDeviceBackupEnvelope({ contacts });
    return app.current.importDeviceBackup(serializeDeviceBackupEnvelope(file), 'merge');
  }

  const shown = () =>
    [HILL, VALLEY]
      .filter((id) => app.current.nodes.has(id))
      .map((id) => (id === HILL ? 'Hill' : 'Valley'));

  it('is left alone when another program adds it again', async () => {
    const radio = new Radio(key(0x01), hill(), valley());
    await connect(radio);
    expect(shown()).toEqual(['Hill', 'Valley']);

    await remove(HILL);
    expect(radio.names()).toEqual(['Valley']);
    expect(shown()).toEqual(['Valley']);
    // Gone from the radio: a list without it changes nothing.
    await refresh();
    expect(isMeshcoreLocallyDeletedContact(HILL)).toBe(true);

    await disconnect();
    radio.contacts.push(hill());
    await connect(radio);

    expect(radio.names()).toEqual(['Valley', 'Hill']);
    expect(radio.removeRequests).toHaveLength(1);
    expect(shown()).toEqual(['Hill', 'Valley']);
    expect(rows.rows.get(HILL)?.on_radio).toBe(1);
    expect(isMeshcoreLocallyDeletedContact(HILL)).toBe(false);
  });

  it.each(['home', 'travel'])(
    'is no longer hidden after a restore in its profile, with %s open at the end',
    async (profile) => {
      await connect(new Radio(key(0x01), hill(), valley()));
      await remove(HILL);

      await act(async () => {
        const done = restore(hill());
        openProfile(profile);
        await done;
      });

      expect(isMeshcoreLocallyDeletedContact(HILL, 'home')).toBe(false);
    },
  );

  it('without a radio is removed from it once, at the next sync', async () => {
    const radio = new Radio(key(0x01), hill(), valley());
    await connect(radio);
    await disconnect();

    await remove(HILL);
    expect(radio.removeRequests).toEqual([]);
    await connect(radio);
    expect(radio.names()).toEqual(['Valley']);
    expect(shown()).toEqual(['Valley']);

    await disconnect();
    radio.contacts.push(hill());
    await connect(radio);
    expect(radio.names()).toEqual(['Valley', 'Hill']);
    expect(shown()).toEqual(['Hill', 'Valley']);
  });

  it('that the radio no longer had is not removed when it is added later', async () => {
    const radio = new Radio(key(0x01), hill(), valley());
    await connect(radio);
    radio.contacts = [valley()];
    radio.nextRemove = () => Promise.reject(Object.assign(new Error('err'), { errCode: 2 }));

    await remove(HILL);
    expect(pushAppToast).not.toHaveBeenCalled();
    radio.contacts.push(hill());
    await refresh();

    expect(radio.names()).toEqual(['Valley', 'Hill']);
    expect(shown()).toEqual(['Hill', 'Valley']);
  });

  it('in an older version is left alone when the radio has it', async () => {
    localStorage.setItem('mesh-client:meshcoreLocallyDeletedContacts', JSON.stringify([HILL]));
    const radio = new Radio(key(0x01), hill(), valley());

    await connect(radio);

    expect(radio.names()).toEqual(['Hill', 'Valley']);
    expect(shown()).toEqual(['Hill', 'Valley']);
  });

  it('without a radio is not removed from another radio of the profile', async () => {
    const first = new Radio(key(0x01), hill(), valley());
    const second = new Radio(key(0x02), hill());
    await connect(first);
    await disconnect();
    await remove(HILL);

    await connect(second);
    expect(second.names()).toEqual(['Hill']);
    expect(shown()).toContain('Hill');

    await disconnect();
    await connect(first);
    expect(first.names()).toEqual(['Valley']);
  });

  it('is removed later from the radio that refused it before its first contact list', async () => {
    const first = new Radio(key(0x01), hill(), valley());
    const second = new Radio(key(0x02), hill(), valley());
    await connect(first);
    await disconnect();
    plugged = second;
    const listed = await second.getContacts();
    let answer: () => void = () => {};
    vi.spyOn(second, 'getContacts').mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = () => {
            resolve(listed);
          };
        }),
    );
    let connected: Promise<void> = Promise.resolve();
    act(() => {
      connected = app.current.connect('serial');
    });
    await waitFor(() => {
      expect(second.getContacts).toHaveBeenCalled();
      expect(app.current.state.myNodeNum).toBe(pubkeyToNodeId(second.selfKey));
    });
    second.nextRemove = () => Promise.reject(new Error('busy'));
    await remove(HILL);
    await act(async () => {
      answer();
      await connected;
    });
    await refresh();

    expect(second.names()).toEqual(['Valley']);
    expect(shown()).toEqual(['Valley']);
  });

  it.each<{ sync: string; run: () => Promise<void> }>([
    { sync: 'contact refresh', run: () => app.current.refreshContacts() },
    { sync: 'chat sync', run: () => app.current.syncRadioChats() },
  ])('does not come back with a $sync that had begun before', async ({ run }) => {
    const radio = new Radio(key(0x01), hill(), valley());
    await connect(radio);
    const listed = await radio.getContacts();
    let answer: () => void = () => {};
    vi.spyOn(radio, 'getContacts').mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = () => {
            resolve(listed);
          };
        }),
    );
    let ended = false;
    act(() => {
      void run().then(() => {
        ended = true;
      });
    });
    await waitFor(() => {
      expect(radio.getContacts).toHaveBeenCalled();
    });

    await remove(HILL);
    await act(async () => {
      answer();
      await vi.waitFor(() => {
        expect(ended).toBe(true);
      });
    });

    expect(radio.removeRequests).toHaveLength(1);
    expect(shown()).toEqual(['Valley']);
    expect(rows.rows.has(HILL)).toBe(false);
    expect(isMeshcoreLocallyDeletedContact(HILL)).toBe(true);
  });

  it.each([
    { when: 'while a contact list is being saved', next: 'home' },
    { when: 'while a list is being saved and another profile is opened', next: 'travel' },
  ])('does not come back when it is removed $when', async ({ next }) => {
    const radio = new Radio(key(0x01), hill(), valley());
    await connect(radio);
    const { db } = window.electronAPI;
    let goOn: () => void = () => {};
    vi.mocked(db.getNodes).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          goOn = () => {
            resolve([]);
          };
        }),
    );
    let ended = false;
    act(() => {
      void app.current.refreshContacts().then(() => {
        ended = true;
      });
    });
    await waitFor(() => {
      expect(db.getNodes).toHaveBeenCalled();
    });

    await remove(HILL);
    openProfile(next);
    await act(async () => {
      goOn();
      await vi.waitFor(() => {
        expect(ended).toBe(true);
      });
    });

    openProfile('home');
    expect(shown()).toEqual(['Valley']);
    expect(rows.rows.has(HILL)).toBe(false);
  });

  it('is still removed later after a list that lost it', async () => {
    const radio = new Radio(key(0x01), hill(), valley());
    await connect(radio);
    await disconnect();
    await remove(HILL);

    radio.lost = 'Hill';
    await connect(radio);
    expect(radio.names()).toEqual(['Hill', 'Valley']);
    radio.lost = null;
    await refresh();

    expect(radio.names()).toEqual(['Valley']);
  });

  const syncs = [
    { way: 'a contact refresh', sync: () => refresh() },
    { way: 'a chat sync', sync: () => act(() => app.current.syncRadioChats()) },
    {
      way: 'a new connection',
      sync: async () => {
        await disconnect();
        await connect(plugged);
      },
    },
  ];

  it.each(syncs)(
    'that the radio did not remove is hidden and removed by $way',
    async ({ sync }) => {
      const radio = new Radio(key(0x01), hill(), valley());
      await connect(radio);
      radio.nextRemove = () => Promise.reject(new Error('busy'));

      await remove(HILL);
      expect(pushAppToast).toHaveBeenCalledWith(
        i18n.t('meshcore.errors.removeContactFailed'),
        'warning',
      );
      radio.nextRemove = () => Promise.reject(new Error('busy'));
      await sync();
      expect(radio.names()).toEqual(['Hill', 'Valley']);
      expect(shown()).toEqual(['Valley']);

      await sync();
      expect(radio.names()).toEqual(['Valley']);
      expect(radio.removeRequests).toHaveLength(3);
      expect(shown()).toEqual(['Valley']);

      radio.contacts.push(hill());
      await sync();
      expect(radio.names()).toEqual(['Valley', 'Hill']);
      expect(shown()).toEqual(['Hill', 'Valley']);
    },
  );

  describe('that the radio did not remove, and that is heard again,', () => {
    const wants: { way: string; want: () => unknown }[] = [
      { way: 'starred', want: () => app.current.setNodeFavorited(HILL, true) },
      {
        way: 'sent a message',
        want: () =>
          sendChatOnIdentity(identity(), { text: 'hello', channelIndex: 0, destination: HILL }),
      },
      {
        way: 'sent a reaction',
        want: () => {
          const to = app.current.state.myNodeNum;
          const message = { from: HILL, to, payload: 'hello', channelIndex: -1, timestamp: 5 };
          addMessage(identity(), { id: '5', ...message });
          return app.current.sendReaction('👍', 5, -1);
        },
      },
      {
        way: 'sent a room post',
        want: () => expect(app.current.sendRoomPost(HILL, 'hello')).rejects.toThrow('log in again'),
      },
      { way: 'restored from a backup', want: () => restore(hill()) },
      {
        way: 'scanned',
        want: () =>
          app.current.importContactFromQr(
            `meshcore://contact/add?name=Hill&public_key=${bytesToHex(HILL_KEY)}&type=2`,
          ),
      },
    ];
    const importFile = {
      way: 'imported from a file',
      want: () => {
        const contact = { name: 'Hill', public_key: bytesToHex(HILL_KEY) };
        vi.mocked(window.electronAPI.meshcore.openJsonFile).mockResolvedValue(
          JSON.stringify([contact]),
        );
        return app.current.importContacts();
      },
    };
    const identity = () => getIdentityIdForProtocol('meshcore') ?? '';

    async function removeAndHear(): Promise<Radio> {
      const radio = new Radio(key(0x01), hill(), valley());
      await connect(radio);
      radio.nextRemove = () => Promise.reject(new Error('busy'));
      await remove(HILL);
      expect(shown()).toEqual(['Valley']);
      act(() => {
        radio.hear(HILL_KEY);
      });
      await waitFor(() => {
        expect(shown()).toEqual(['Hill', 'Valley']);
      });
      return radio;
    }

    it.each([...wants, importFile])('stays on the radio once it is $way', async ({ want }) => {
      const radio = await removeAndHear();

      await act(async () => {
        await want();
      });
      await refresh();

      expect(radio.names()).toEqual(['Hill', 'Valley']);
      expect(shown()).toEqual(['Hill', 'Valley']);
    });

    it.each(wants)(
      'stays on the radio of its profile when another one is opened while it is $way',
      async ({ want }) => {
        const radio = await removeAndHear();

        await act(async () => {
          const done = want();
          openProfile('travel');
          await done;
        });
        openProfile('home');
        await refresh();

        expect(radio.names()).toEqual(['Hill', 'Valley']);
      },
    );

    it.each([
      { title: '', profile: 'home' },
      { title: ' while another profile is opened', profile: 'travel' },
    ])('stays on it when it refuses the restore$title', async ({ profile }) => {
      const radio = await removeAndHear();
      radio.nextRemove = () => Promise.reject(new Error('busy'));
      await remove(VALLEY);
      vi.spyOn(radio, 'addOrUpdateContact').mockRejectedValueOnce(new Error('refused'));

      await act(async () => {
        const done = restore(hill(), valley());
        openProfile(profile);
        await expect(done).rejects.toThrow('refused');
      });
      openProfile('home');
      await refresh();

      expect(radio.names()).toEqual(['Hill', 'Valley']);
      expect(shown()).toEqual(['Hill', 'Valley']);
    });

    it('is removed from it when only its star is taken away', async () => {
      const radio = await removeAndHear();

      await act(() => app.current.setNodeFavorited(HILL, false));
      await refresh();

      expect(radio.names()).toEqual(['Valley']);
    });
  });

  it.each(syncs)('in another program is saved as off the radio by $way', async ({ sync }) => {
    const radio = new Radio(key(0x01), hill(), valley());
    await connect(radio);
    radio.contacts = [valley()];

    await sync();

    expect(rows.rows.get(HILL)?.on_radio).toBe(0);
    expect(rows.rows.get(VALLEY)?.on_radio).toBe(1);
  });

  it.each(syncs)('is not mixed up with one that gets lost in $way', async ({ sync }) => {
    const radio = new Radio(key(0x01), hill(), valley());
    await connect(radio);
    radio.lost = 'Hill';

    await sync();

    expect(rows.rows.get(HILL)?.on_radio).toBe(1);
  });

  it('at home stays on the radio of a profile that is loaded while it connects', async () => {
    markMeshcoreLocallyDeletedContact(HILL);
    requestMeshcoreRadioRemove(HILL);
    setMeshProfileState({ activeProfileId: null });
    const radio = new Radio(key(0x01), hill(), valley());
    vi.spyOn(radio, 'getContacts').mockImplementationOnce(() => {
      setMeshProfileState({ activeProfileId: 'travel' });
      return Promise.resolve([...radio.contacts]);
    });

    await connect(radio);

    expect(radio.removeRequests).toEqual([]);
    expect(rows.rows.get(HILL)?.on_radio).toBe(1);
    const nextRadio = meshcoreContactListOrigin(pubkeyToNodeId(key(0x02)));
    expect(checkListedMeshcoreContact(HILL, nextRadio, 'home')).toBe('remove');
  });

  it.each(syncs)('in another profile is left alone by $way of this one', async ({ sync }) => {
    openProfile('travel');
    markMeshcoreLocallyDeletedContact(HILL);
    requestMeshcoreRadioRemove(HILL);
    openProfile('home');
    const radio = new Radio(key(0x01), hill(), valley());
    await connect(radio);
    vi.spyOn(radio, 'getContacts').mockImplementationOnce(() => {
      // The other profile is opened while the list is on its way.
      setMeshProfileState({ activeProfileId: 'travel' });
      return Promise.resolve([...radio.contacts]);
    });

    await sync();

    expect(radio.removeRequests).toEqual([]);
    expect(rows.rows.get(HILL)?.on_radio).toBe(1);
    expect(isMeshcoreLocallyDeletedContact(HILL, 'travel')).toBe(true);
    const nextRadio = meshcoreContactListOrigin(pubkeyToNodeId(key(0x02)));
    expect(checkListedMeshcoreContact(HILL, nextRadio, 'travel')).toBe('remove');
  });

  describe('with the permission to run commands on the radio', () => {
    /** Room logins write the route in the same way. */
    async function writeRoute(): Promise<void> {
      await act(async () => {
        await expect(app.current.setContactPath(HILL, [1, 2])).resolves.toBe(true);
      });
    }

    async function connectWithPermission(): Promise<Radio> {
      const route = { outPathLen: 2, outPath: Uint8Array.from([1, 2]) };
      const radio = new Radio(key(0x01), { ...hill(), ...route, flags: 0x16 }, valley());
      await connect(radio);
      return radio;
    }

    async function setOnRadio(...steps: boolean[]): Promise<void> {
      const node = app.current.nodes.get(HILL)!;
      const identityId = getIdentityIdForProtocol('meshcore')!;
      for (const onRadio of steps) {
        await act(() => setMeshcoreContactOnRadio(identityId, node, bytesToHex(HILL_KEY), onRadio));
      }
    }

    const flagsOnRadio = (radio: Radio) => radio.contacts.find((c) => c.advName === 'Hill')?.flags;

    it.each([
      { title: 'Remove from Radio', steps: [false] },
      { title: 'Remove from Radio and Add to Radio', steps: [false, true] },
    ])('does not get it back with a route after $title', async ({ steps }) => {
      const radio = await connectWithPermission();
      await setOnRadio(...steps);

      await writeRoute();

      expect(flagsOnRadio(radio)).toBe(0x06);
    });

    it('keeps it when the contact is removed from another radio', async () => {
      const radio = await connectWithPermission();
      const other = { removeContact: () => Promise.resolve() };
      vi.spyOn(connectionDriver, 'getHandle').mockReturnValue(other);
      await setOnRadio(false);

      await writeRoute();

      expect(flagsOnRadio(radio)).toBe(0x16);
    });
  });
});
