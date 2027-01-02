/**
 * A MeshCore command that waits for its radio's TCP link belongs to that radio. These run the real
 * runtime, driver, transport and meshcore.js. Only main's TCP bridge and the radios are stand-ins.
 */
import { Connection } from '@liamcottle/meshcore.js';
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

import { meshProfileMtMcIdentityIds } from '@/shared/meshProfileIdentityIds';

import {
  resetAutoResendForTests,
  startAutoResend,
  useAutoResendStore,
} from '../lib/autoResend/autoResendController';
import { getIdentityIdForProtocol } from '../lib/identityByProtocol';
import { getIdentityChatMessages } from '../lib/identityStoreReads';
import {
  isMeshcoreTcpOpenHopDeadAccepted,
  setMeshcoreTcpOpenHopDeadAccepted,
} from '../lib/meshcore/meshcoreTcpInitBurst';
import { buildMeshcoreChannelIncomingMessage } from '../lib/meshcoreChannelText';
import { upsertMeshcoreMessageWithDedup } from '../lib/meshcoreStoreDedup';
import { pubkeyToNodeId } from '../lib/meshcoreUtils';
import { ensureMeshProfileIdentitiesForProfile } from '../lib/meshProfiles/ensureMeshProfileIdentities';
import { setMeshProfileState } from '../lib/meshProfiles/meshProfileStore';
import { switchMeshProfile } from '../lib/meshProfiles/switchMeshProfile';
import { ensureOfflineProtocolIdentities } from '../lib/offlineProtocolIdentities';
import { sendChatOnIdentity } from '../lib/sendChatOnIdentity';
import { resetTakDmStatus, startTakDmStatus } from '../lib/tak/takDmStatus';
import { sendTakTextOnMesh } from '../lib/tak/takMeshSend';
import { mockConsoleWarn } from '../lib/vitestConsoleMock';
import { useMeshcoreRuntime } from '../runtime/useMeshcoreRuntime';
import {
  addMessage,
  clearMessageIdentity,
  type MessageRecord,
  useMessageStore,
} from '../stores/messageStore';
import { resetMeshcoreRuntimeElectronMocks } from '../vitestClearHelpers';

const u32 = (n: number) => [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >>> 24) & 0xff];
const padded = (text: string, length: number) => {
  const bytes = [...new TextEncoder().encode(text)];
  return [...bytes, ...new Array<number>(length - bytes.length).fill(0)];
};

/** Command codes of the companion protocol (meshcore.js `Constants.CommandCodes`). */
const COMMAND = {
  appStart: 1,
  dm: 2,
  channelText: 3,
  contacts: 4,
  syncNextMessage: 10,
  deviceQuery: 22,
  setChannel: 32,
} as const;
/** What a connect sends until the radio has said who it is. */
const HANDSHAKE: number[] = [COMMAND.deviceQuery, COMMAND.appStart];
const publicKey = (first: number) => [first, 1, 2, 3, ...new Array<number>(28).fill(0)];
const CONTACT_KEY = publicKey(0xc7);
const CONTACT = pubkeyToNodeId(new Uint8Array(CONTACT_KEY));

/** A companion radio: gets one command frame, returns its reply frames. */
class CompanionRadio {
  /** How often its waiting messages were asked for. */
  reads = 0;
  /** Commands that carry something of the user's, as `<command>:<text>`. */
  readonly got: string[] = [];
  /** The channel of each channel message in `got`. */
  readonly channels: number[] = [];

  constructor(private readonly keyByte: number) {}

  handle(frame: number[]): number[][] {
    const text = (from: number, to?: number) =>
      new TextDecoder().decode(new Uint8Array(frame.slice(from, to))).replace(/\0.*$/s, '');
    switch (frame[0]) {
      case COMMAND.appStart: // -> SelfInfo
        return [
          [
            5,
            1,
            20,
            22,
            ...publicKey(this.keyByte),
            ...u32(0),
            ...u32(0),
            ...[0, 0, 0, 0],
            ...u32(910_525),
            ...u32(62_500),
            ...[7, 5],
            ...padded('Test radio', 10),
          ],
        ];
      case COMMAND.dm:
        this.got.push(`dm:${text(13)}`);
        return [[6, 0, ...u32(0x1234), ...u32(2_000)]];
      case COMMAND.channelText:
        this.got.push(`channel:${text(7)}`);
        this.channels.push(frame[2]);
        return [[0]];
      case COMMAND.contacts:
        return [
          [2, ...u32(1)],
          [
            3,
            ...CONTACT_KEY,
            ...[1, 0, 0],
            ...new Array<number>(64).fill(0),
            ...padded('Friend', 32),
            ...u32(1_700_000_000),
            ...u32(0),
            ...u32(0),
            ...u32(1_700_000_000),
          ],
          [4, ...u32(1_700_000_000)],
        ];
      case 5: // GetDeviceTime
        return [[9, ...u32(Math.floor(Date.now() / 1000))]];
      case COMMAND.syncNextMessage:
        this.reads++;
        return [[10]];
      case 20: // GetBatteryVoltage
        return [[12, 0x68, 0x10]];
      case COMMAND.deviceQuery:
        return [[13, 3, 50, 2, ...u32(0), ...padded('1 Jan 2026', 12), ...padded('Test', 40)]];
      case 23: // ExportPrivateKey
        return [[15]];
      case 31: {
        // GetChannel
        const index = frame[1];
        return index > 1
          ? [[1, 2]]
          : [
              [
                18,
                index,
                ...padded(index === 0 ? 'Public' : 'Second', 32),
                ...new Array<number>(16).fill(index + 1),
              ],
            ];
      }
      case COMMAND.setChannel:
        this.got.push(`set-channel:${frame[1]}:${text(2, 34)}`);
        return [[0]];
      case 6: // SetDeviceTime
      case 7: // SendSelfAdvert
      case 54: // SetFloodScope
        return [[0]];
      default:
        return [[1, 1]]; // UnsupportedCmd
    }
  }
}

interface BridgeSocket {
  host: string;
}

/**
 * Main's TCP bridge (`src/main/ipc/tcp-bridge.ts`) as the preload presents it: one socket, a new
 * connect replaces it, only a close main did not ask for is reported, and a write without a socket
 * is refused.
 */
class MainTcpBridge {
  readonly radios: Record<string, CompanionRadio> = {
    'radio-a': new CompanionRadio(0xa1),
    'radio-b': new CompanionRadio(0xb2),
  };
  /** Hosts main was asked to connect to, refused ones included. */
  readonly opens: string[] = [];
  reachable: (host: string) => boolean = () => true;
  /** The radio closes its side just before the next write of this command. */
  closesBefore: number | null = null;
  /** The radio closes each link once it has said who it is. */
  closesEarly = false;
  /** The radio closes once it has sent the first frame of its contact list. */
  closesInContacts = false;
  /** How long an open takes. */
  openMs = 1;
  /** How long a close takes. */
  closeMs = 1;
  /** An OpenHop companion closes its side once it has sent its contact list. */
  openHop = false;
  /** The write of this command reaches the radio, which then closes before its reply. */
  closesAfter: number | null = null;
  /** The radio closes together with its reply to this command. */
  closesWithReplyTo: number | null = null;
  /** The radio answers this command with an error. */
  refuses: number | null = null;
  /** The radio gets this command, and its write ends only when that link is gone. */
  writeEndsLate: number | null = null;
  /** The radio gets this command and does not answer it. */
  silentOn: number | null = null;
  hasSilentCommand = false;
  /** From the next write of this command on, the radio takes no more bytes: every write waits. */
  stuckOn: number | null = null;
  private stuck: (() => void)[] = [];
  get hasStuckWrite(): boolean {
    return this.stuck.length > 0;
  }
  /** The radio takes bytes again, also those that wait. */
  releaseStuck(): void {
    this.stuckOn = null;
    for (const release of this.stuck.splice(0)) release();
  }
  private socket: BridgeSocket | null = null;
  private readonly dataListeners = new Set<(bytes: Uint8Array) => void>();
  private readonly closeListeners = new Set<() => void>();

  install(): void {
    const tcp = window.electronAPI.meshcore.tcp;
    vi.mocked(tcp.connect).mockImplementation(async (host: string) => {
      this.opens.push(host);
      const socket = { host };
      this.setSocket(socket);
      await ipc(this.openMs);
      if (this.socket !== socket) throw new Error('meshcore:tcp-connect: closed before connect');
      if (!this.reachable(host)) {
        // 'error' rejects the invoke; 'close' comes in a later turn of main's event loop.
        setTimeout(() => {
          this.radioCloses(socket);
        }, 1);
        throw new Error(`connect ECONNREFUSED ${host}:5000`);
      }
    });
    vi.mocked(tcp.disconnect).mockImplementation(async () => {
      this.setSocket(null);
      await ipc(this.closeMs);
    });
    vi.mocked(tcp.write).mockImplementation(async (bytes: number[]) => {
      const { socket } = this;
      const command = bytes.slice(3);
      if (command[0] === this.closesBefore) {
        this.closesBefore = null;
        this.drop();
      }
      if (this.closesEarly && !HANDSHAKE.includes(command[0])) this.drop();
      if (socket && command[0] === this.writeEndsLate) {
        this.radios[socket.host].handle(command);
        while (this.socket === socket) await ipc();
        return;
      }
      // Node gives a write its result once the radio has taken the bytes. Closing the socket before
      // that fails the write.
      await (this.hasStuckWrite || command[0] === this.stuckOn
        ? new Promise<void>((release) => this.stuck.push(release))
        : ipc());
      if (!socket || this.socket !== socket) {
        throw new Error('meshcore:tcp-write: no active socket');
      }
      const replies =
        command[0] === this.refuses ? [[1, 2]] : this.radios[socket.host].handle(command);
      if (command[0] === this.closesAfter) {
        this.radioCloses(socket);
        return;
      }
      if (command[0] === this.silentOn) {
        this.hasSilentCommand = true;
        return;
      }
      setTimeout(() => {
        if (this.socket !== socket) return;
        if (this.closesInContacts && command[0] === COMMAND.contacts) {
          this.closesInContacts = false;
          this.deliver(replies[0]);
          this.radioCloses(socket);
          return;
        }
        for (const reply of replies) this.deliver(reply);
        const dumpEnds = this.openHop && command[0] === COMMAND.contacts;
        const endsEarly = this.closesEarly && command[0] === COMMAND.appStart;
        if (dumpEnds || endsEarly || command[0] === this.closesWithReplyTo) {
          this.radioCloses(socket);
        }
      }, 5);
    });
    vi.mocked(tcp.onData).mockImplementation((cb) => listen(this.dataListeners, cb));
    vi.mocked(tcp.onDisconnected).mockImplementation((cb) => listen(this.closeListeners, cb));
  }

  /** The radio closes the link that is open now. */
  drop(): void {
    if (this.socket) this.radioCloses(this.socket);
  }

  private setSocket(socket: BridgeSocket | null): void {
    this.socket = socket;
    for (const release of this.stuck.splice(0)) release();
  }

  private radioCloses(socket: BridgeSocket): void {
    if (this.socket !== socket) return;
    this.setSocket(null);
    for (const cb of [...this.closeListeners]) cb();
  }

  private deliver(reply: number[]): void {
    const frame = [0x3e, reply.length & 0xff, reply.length >> 8, ...reply];
    for (const cb of [...this.dataListeners]) cb(new Uint8Array(frame));
  }
}

const ipc = (ms = 1) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

function listen<T>(listeners: Set<T>, cb: T): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

/** meshcore.js never handles a failed write of these two; the command just gets no answer. */
function ignoreFailedWriteOf(
  name: 'sendCommandSyncNextMessage' | 'sendCommandGetContacts',
): MockInstance {
  const library = Connection.prototype as unknown as Record<
    typeof name,
    (...args: unknown[]) => Promise<void>
  >;
  const send = library[name];
  return vi.spyOn(library, name).mockImplementation(async function (
    this: typeof library,
    ...args: unknown[]
  ) {
    await send.apply(this, args).catch(() => {});
  });
}

const CHANNEL_KEY = new Uint8Array(16).fill(9);
const HOME = 'home';
const TRAVEL = 'travel-uuid-1';
const HOME_ID = meshProfileMtMcIdentityIds(HOME).meshcore;

describe('a MeshCore command that waits for its TCP link', () => {
  let bridge: MainTcpBridge;
  let spies: MockInstance[];
  let runtime: { current: ReturnType<typeof useMeshcoreRuntime> };
  let unmount: (() => void) | undefined;

  beforeAll(async () => {
    // A mesh profile switch loads them late. That takes real time, which the fake clock does not
    // wait for, and the switch of the next test waits for it.
    await import('../lib/meshcoreMqttConnect');
    await import('../lib/meshcoreMqttFeeds');
  });

  beforeEach(() => {
    resetMeshcoreRuntimeElectronMocks();
    vi.mocked(window.electronAPI.db.saveMeshcoreMessage).mockClear();
    setMeshcoreTcpOpenHopDeadAccepted(false);
    useMessageStore.setState({ messages: {} });
    ensureOfflineProtocolIdentities();
    setMeshProfileState({
      profiles: [
        { id: HOME, name: 'Home', createdAt: 1 },
        { id: TRAVEL, name: 'Travel', createdAt: 2 },
      ],
      activeProfileId: HOME,
      loaded: true,
    });
    ensureMeshProfileIdentitiesForProfile(HOME);
    bridge = new MainTcpBridge();
    bridge.install();
    spies = [
      mockConsoleWarn().spy,
      vi.spyOn(console, 'error').mockImplementation(() => {}),
      ignoreFailedWriteOf('sendCommandSyncNextMessage'),
      ignoreFailedWriteOf('sendCommandGetContacts'),
    ];
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const rendered = renderHook(() => useMeshcoreRuntime());
    unmount = rendered.unmount;
    runtime = rendered.result;
  });

  afterEach(async () => {
    await act(async () => {
      void runtime.current.disconnect();
      await vi.advanceTimersByTimeAsync(30_000);
    });
    unmount?.();
    unmount = undefined;
    vi.useRealTimers();
    for (const spy of spies) spy.mockRestore();
    setMeshcoreTcpOpenHopDeadAccepted(false);
    setMeshProfileState({ profiles: [], activeProfileId: null, loaded: false });
  });

  async function advance(ms: number): Promise<void> {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  }

  async function runUntil(done: () => boolean, seconds = 60): Promise<void> {
    for (let i = 0; i < seconds * 4 && !done(); i++) await advance(250);
  }

  /** Starts `work`. Returns how it has ended so far. */
  async function start(work: () => Promise<unknown>): Promise<() => string> {
    let ended = 'pending';
    await act(async () => {
      void work().then(
        () => (ended = 'done'),
        (e: unknown) => (ended = e instanceof Error ? e.message : String(e)),
      );
      await vi.advanceTimersByTimeAsync(0);
    });
    return () => ended;
  }

  async function connectTo(host: string): Promise<void> {
    const connect = await start(() => runtime.current.connect('tcp', `${host}:5000`));
    await runUntil(() => connect() !== 'pending');
    expect(connect()).toBe('done');
    await advance(5_000);
    expect(runtime.current.state.status).toBe('configured');
  }

  /** How a command that waits is started, by what it is. */
  const commands: Record<string, () => Promise<unknown>> = {
    'a reaction': () => runtime.current.sendReaction('👍', sentAt('hello'), 0),
    'a reaction to a direct message': () => runtime.current.sendReaction('👍', sentAt('hi'), -1),
    'a channel message': () => runtime.current.sendMessage('later', 0),
    'a chat message': () => chat('later'),
    'a channel edit': () => runtime.current.setMeshcoreChannel(1, 'Later', CHANNEL_KEY),
    'a channel removal': () => runtime.current.deleteMeshcoreChannel(1),
    'a read of the waiting messages': () => runtime.current.syncWaitingMessages(),
  };
  const commandNames = Object.keys(commands);

  const leaves: Record<string, () => Promise<unknown>> = {
    'picks another radio': () => runtime.current.connect('tcp', 'radio-b:5000'),
    disconnects: () => runtime.current.disconnect(),
    'switches the mesh profile': () => switchMeshProfile(TRAVEL),
  };

  function sentAt(text: string): number {
    const message = getIdentityChatMessages(HOME_ID).find((m) => m.payload === text);
    expect(message).toBeDefined();
    return message?.timestamp ?? 0;
  }

  const got = (host: string) => bridge.radios[host].got;
  const saved = () =>
    vi
      .mocked(window.electronAPI.db.saveMeshcoreMessage)
      .mock.calls.map(([row]) => `${row.identity_id}:${row.payload}`);

  /** Sends as Chat does, and ends as the message does. */
  async function chat(text: string): Promise<void> {
    sendChatOnIdentity(HOME_ID, { text, channelIndex: 0 });
    for (;;) {
      const message = getIdentityChatMessages(HOME_ID).find((m) => m.payload === text);
      if (message?.status === 'failed') throw new Error(message.error);
      if (message?.status === 'acked') return;
      await ipc(10);
    }
  }

  /** On radio A, with a channel message and a direct message sent. */
  async function readyOnRadioA(openHop: boolean): Promise<void> {
    await connectTo('radio-a');
    for (const request of [{ text: 'hello' }, { text: 'hi', destination: CONTACT }]) {
      sendChatOnIdentity(HOME_ID, { channelIndex: 0, ...request });
      const before = got('radio-a').length;
      await runUntil(() => got('radio-a').length > before);
    }
    expect(got('radio-a')).toEqual(['channel:hello', 'dm:hi']);
    if (openHop) {
      bridge.openHop = true;
      await connectTo('radio-a');
      await advance(15_000);
      expect(isMeshcoreTcpOpenHopDeadAccepted()).toBe(true);
    }
    got('radio-a').length = 0;
    bridge.opens.length = 0;
    vi.mocked(window.electronAPI.db.saveMeshcoreMessage).mockClear();
  }

  /** The link drops, and the radio cannot be reached until told otherwise. */
  async function loseRadioA(): Promise<void> {
    bridge.reachable = (host) => host !== 'radio-a';
    await act(async () => {
      bridge.drop();
      await vi.advanceTimersByTimeAsync(0);
    });
  }

  async function expectNextGoesOut(): Promise<void> {
    // Not a multiple of 30 s: this radio refuses the status poll of that time, and the message
    // would take that answer for its own.
    await advance(50_000);
    expect(runtime.current.state.status).toBe('configured');
    got('radio-a').length = 0;
    const next = await start(() => runtime.current.sendMessage('next', 0));
    await runUntil(() => next() !== 'pending');
    expect(next()).toBe('done');
    expect(got('radio-a')).toEqual(['channel:next']);
  }

  const SENT: Record<string, string[]> = {
    'a reaction': ['channel:@[Test radio] 👍'],
    'a reaction to a direct message': ['dm:@[Test radio] 👍'],
    'a channel message': ['channel:later'],
    'a chat message': ['channel:later'],
    'a channel edit': ['set-channel:1:Later'],
    'a channel removal': ['set-channel:1:'],
    'a read of the waiting messages': [],
  };
  const sentCommands: [name: string, command: number][] = [
    ['a reaction', COMMAND.channelText],
    ['a reaction to a direct message', COMMAND.dm],
    ['a channel message', COMMAND.channelText],
    ['a chat message', COMMAND.channelText],
    ['a channel edit', COMMAND.setChannel],
    ['a channel removal', COMMAND.setChannel],
  ];
  const links = [
    {
      link: 'a dropped link',
      openHop: false,
      // A chat message fails at once on a dropped link, and so does this reaction.
      names: commandNames.filter(
        (name) => name !== 'a chat message' && name !== 'a reaction to a direct message',
      ),
    },
    { link: 'a closed OpenHop link', openHop: true, names: commandNames },
    {
      // After the computer wakes up, the app reconnects to an OpenHop radio too.
      link: 'an OpenHop link that reconnects',
      openHop: true,
      wakeUp: true,
      names: commandNames.filter((name) => name !== 'a reaction to a direct message'),
    },
  ];

  describe.each(links)('on $link', ({ openHop, wakeUp, names }) => {
    async function onThatLink(): Promise<void> {
      await readyOnRadioA(openHop);
      if (!openHop) await loseRadioA();
      if (wakeUp) {
        await act(async () => {
          runtime.current.onPowerResume();
          await vi.advanceTimersByTimeAsync(0);
        });
      }
    }

    async function startWaiting(name: string): Promise<() => string> {
      await onThatLink();
      const ended = await start(commands[name]);
      await advance(500);
      expect(ended()).toBe('pending');
      return ended;
    }

    const cases = names.flatMap((name) => Object.keys(leaves).map((leave) => [name, leave]));
    it.each(cases)('%s ends when the user %s', async (name, leave) => {
      const ended = await startWaiting(name);

      bridge.openMs = 1_000;
      const left = await start(leaves[leave]);
      await advance(100);
      const endedAt = ended();
      await runUntil(() => left() !== 'pending');
      if (leave !== 'picks another radio') await connectTo('radio-b');
      await advance(60_000);

      expect(got('radio-b')).toEqual([]);
      expect(got('radio-a')).toEqual([]);
      expect(saved()).toEqual(name === 'a chat message' ? [`${HOME_ID}:later`] : []);
      expect(endedAt).toBe('Not connected to radio');
    });

    // That reaction needs the contact's key, which is gone by then.
    const givenLate = names.filter((name) => name !== 'a reaction to a direct message');
    it.each(givenLate)('%s fails when the user has picked another radio', async (name) => {
      await onThatLink();
      bridge.closeMs = 3_000;
      const picked = await start(leaves['picks another radio']);
      await advance(500);
      const ended = await start(commands[name]);
      await advance(100);
      const endedAt = ended();
      expect(bridge.opens).not.toContain('radio-b');
      await runUntil(() => picked() !== 'pending');
      await advance(60_000);

      expect(picked()).toBe('done');
      expect(got('radio-b')).toEqual([]);
      expect(got('radio-a')).toEqual([]);
      expect(endedAt).toBe('Not connected to radio');
    });

    it.each(names)('%s goes out once when the same radio is back', async (name) => {
      const ended = await startWaiting(name);

      bridge.reachable = () => true;
      await runUntil(() => ended() !== 'pending');
      await advance(30_000);

      expect(ended()).toBe('done');
      expect(got('radio-a')).toEqual(SENT[name]);
    });

    // The app sends reactions one after the other, and messages whenever they come.
    const pair = wakeUp ? 'a channel message' : 'a reaction';
    it(`${pair} and one more both go out when the same radio is back`, async () => {
      const first = await startWaiting(pair);
      const second = await start(commands[pair]);

      bridge.reachable = () => true;
      await runUntil(() => first() !== 'pending' && second() !== 'pending');

      expect([first(), second()]).toEqual(['done', 'done']);
      expect(got('radio-a')).toEqual([...SENT[pair], ...SENT[pair]]);
    });

    it.each(Object.keys(leaves))(
      'a reaction the radio has not taken yet is not repeated when the user %s',
      async (leave) => {
        const ended = await startWaiting('a reaction');
        bridge.stuckOn = COMMAND.channelText;
        bridge.reachable = () => true;
        await runUntil(() => bridge.hasStuckWrite, 30);
        expect(bridge.hasStuckWrite).toBe(true);

        bridge.openMs = 1_000;
        const left = await start(leaves[leave]);
        bridge.stuckOn = null;
        await advance(100);
        const endedAt = ended();
        await runUntil(() => left() !== 'pending');
        if (leave !== 'picks another radio') await connectTo('radio-b');
        await advance(60_000);

        expect(got('radio-b')).toEqual([]);
        expect(got('radio-a')).toEqual([]);
        expect(saved()).toEqual([]);
        expect(endedAt).toBe('Not connected to radio');
      },
    );
  });

  it('a command goes out too when it is given while an OpenHop link closes to reopen', async () => {
    await readyOnRadioA(true);
    bridge.closeMs = 3_000;
    const first = await start(commands['a reaction']);
    await advance(4_000);
    expect(bridge.opens).toEqual([]);
    const second = await start(commands['a channel message']);
    await runUntil(() => first() !== 'pending' && second() !== 'pending');

    expect([first(), second()]).toEqual(['done', 'done']);
    expect(got('radio-a')).toEqual([...SENT['a reaction'], ...SENT['a channel message']]);
  });

  describe('on an OpenHop link that reconnects', () => {
    /** The app reconnects, and the radio does that to the next `command`. */
    async function reconnect(
      does: 'closesBefore' | 'closesAfter' | 'closesWithReplyTo' | 'refuses',
      command: number,
    ) {
      await readyOnRadioA(true);
      await act(async () => {
        runtime.current.onPowerResume();
        await vi.advanceTimersByTimeAsync(0);
      });
      bridge[does] = command;
    }

    it('a message is not repeated when that link closes before its reply, and the next one goes out', async () => {
      await reconnect('closesAfter', COMMAND.channelText);
      const ended = await start(commands['a chat message']);
      await runUntil(() => ended() !== 'pending');
      bridge.closesAfter = null;
      await advance(60_000);

      expect(['pending', 'done']).not.toContain(ended());
      expect(got('radio-a')).toEqual(['channel:later']);
      await expectNextGoesOut();
    });

    // This reaction fails at once while the app reconnects.
    const cases = sentCommands.filter(([name]) => name !== 'a reaction to a direct message');
    it.each(cases)(
      '%s goes out once when that link closes just before it',
      async (name, command) => {
        await reconnect('closesBefore', command);
        const startedAt = Date.now();
        const ended = await start(commands[name]);
        await runUntil(() => ended() !== 'pending');

        expect(ended()).toBe('done');
        expect(Date.now() - startedAt).toBeLessThan(15_000);
        expect(bridge.opens).toEqual(['radio-a', 'radio-a']);
        expect(got('radio-a')).toEqual(SENT[name]);
        await expectNextGoesOut();
      },
    );

    it('a message is not repeated when that link closes together with its reply', async () => {
      await reconnect('closesWithReplyTo', COMMAND.channelText);
      const ended = await start(commands['a chat message']);
      await runUntil(() => ended() !== 'pending');
      bridge.closesWithReplyTo = null;

      expect(ended()).toBe('done');
      await advance(60_000);
      expect(got('radio-a')).toEqual(['channel:later']);
      await expectNextGoesOut();
    });

    it('a command that the radio refuses does not end that link', async () => {
      await reconnect('refuses', COMMAND.setChannel);
      const ended = await start(commands['a channel edit']);
      await runUntil(() => ended() !== 'pending');

      expect(['pending', 'done']).not.toContain(ended());
      await advance(60_000);
      expect(bridge.opens).toEqual(['radio-a']);
      await expectNextGoesOut();
    });

    it('a connect the user starts meanwhile does not fail when its link closes before a command', async () => {
      await reconnect('closesBefore', COMMAND.channelText);
      bridge.openHop = false;
      const connect = await start(leaves['picks another radio']);
      // The setup of that radio is still going on.
      const isSetUp = () =>
        bridge.opens.includes('radio-b') && runtime.current.state.status === 'configured';
      for (let i = 0; i < 100 && !isSetUp(); i++) await advance(1);
      expect(connect()).toBe('pending');
      const ended = await start(commands['a channel message']);
      await runUntil(() => connect() !== 'pending' && ended() !== 'pending');

      expect(bridge.closesBefore).toBeNull();
      expect(connect()).toBe('done');
      expect(runtime.current.state.status).toBe('configured');
      expect(got('radio-a')).toEqual([]);
    });

    it('commands that wait together each go out once when that link closes just before the first', async () => {
      await reconnect('closesBefore', COMMAND.setChannel);
      const names = ['a channel edit', 'a channel message', 'a read of the waiting messages'];
      const ended: (() => string)[] = [];
      for (const name of names) ended.push(await start(commands[name]));
      await runUntil(() => ended.every((end) => end() !== 'pending'));

      expect(ended.map((end) => end())).toEqual(['done', 'done', 'done']);
      await advance(60_000);
      expect(got('radio-a')).toEqual(names.flatMap((name) => SENT[name]));
    });

    it('a message ends when that link and the next close just before it, and the next one goes out', async () => {
      await reconnect('closesBefore', COMMAND.channelText);
      const ended = await start(commands['a chat message']);
      await runUntil(() => bridge.closesBefore === null);
      bridge.closesBefore = COMMAND.channelText;
      await runUntil(() => ended() !== 'pending');

      expect(ended()).toBe('meshcore:tcp-write: no active socket');
      expect(got('radio-a')).toEqual([]);
      await expectNextGoesOut();
    });

    it.each(Object.keys(leaves))(
      'a message ends when the user %s after that link closed just before it',
      async (leave) => {
        await reconnect('closesBefore', COMMAND.channelText);
        const ended = await start(commands['a channel message']);
        await runUntil(() => bridge.closesBefore === null);
        await advance(500);
        expect(ended()).toBe('pending');

        const left = await start(leaves[leave]);
        await advance(100);
        const endedAt = ended();
        await runUntil(() => left() !== 'pending');
        if (leave !== 'picks another radio') await connectTo('radio-b');
        await advance(60_000);

        expect(got('radio-b')).toEqual([]);
        expect(got('radio-a')).toEqual([]);
        expect(endedAt).toBe('Not connected to radio');
      },
    );
  });

  describe('on a dropped link that reconnects', () => {
    /** The command waits for the link. Once that is back, the radio does this to it. */
    async function startAndReconnect(
      name: string,
      does: 'closesBefore' | 'closesAfter' | 'closesWithReplyTo',
      command: number,
    ): Promise<() => string> {
      await readyOnRadioA(false);
      await loseRadioA();
      const ended = await start(commands[name]);
      await advance(500);
      expect(ended()).toBe('pending');
      bridge[does] = command;
      bridge.reachable = () => true;
      await runUntil(() => bridge.opens.length > 0);
      await advance(100);
      bridge[does] = null;
      return ended;
    }

    const closes: [when: string, does: 'closesBefore' | 'closesWithReplyTo', by: number | null][] =
      [
        ['just before it', 'closesBefore', null],
        ['before the app can send it', 'closesWithReplyTo', COMMAND.appStart],
      ];
    const cases = sentCommands
      .filter(([name]) => links[0].names.includes(name))
      .flatMap(([name, command]) =>
        closes.map(([when, does, by]) => ({ name, when, does, command: by ?? command })),
      );
    it.each(cases)(
      '$name goes out once when that link closes $when',
      async ({ name, does, command }) => {
        const startedAt = Date.now();
        const ended = await startAndReconnect(name, does, command);
        await runUntil(() => ended() !== 'pending');

        expect(ended()).toBe('done');
        expect(Date.now() - startedAt).toBeLessThan(15_000);
        expect(bridge.opens).toEqual(['radio-a', 'radio-a']);
        expect(got('radio-a')).toEqual(SENT[name]);
        await expectNextGoesOut();
      },
    );

    it('a link that closes that early is not opened again when no command waits', async () => {
      await readyOnRadioA(false);
      await loseRadioA();
      bridge.closesWithReplyTo = COMMAND.appStart;
      bridge.reachable = () => true;
      await advance(60_000);

      expect(bridge.opens).toEqual(['radio-a']);
      expect(runtime.current.state.status).toBe('configured');
    });

    it('the waiting messages are still read when only the contact list stays out', async () => {
      await readyOnRadioA(false);
      await loseRadioA();
      bridge.silentOn = COMMAND.contacts;
      bridge.radios['radio-a'].reads = 0;
      bridge.reachable = () => true;
      await runUntil(() => bridge.radios['radio-a'].reads > 0);

      expect(bridge.radios['radio-a'].reads).toBeGreaterThan(0);
      expect(bridge.opens).toEqual(['radio-a']);
      expect(runtime.current.state.status).toBe('configured');
    });

    it.each([
      ['third', 2, 7_000],
      ['last', 4, 45_000],
    ])(
      'a command goes out when the link of the %s attempt closes before it',
      async (_nth, refused, givenAt) => {
        await readyOnRadioA(false);
        bridge.closesWithReplyTo = COMMAND.appStart;
        bridge.reachable = () => bridge.opens.length > refused;
        await act(async () => {
          bridge.drop();
          await vi.advanceTimersByTimeAsync(givenAt);
        });
        expect(bridge.opens).toHaveLength(refused);
        const ended = await start(commands['a channel message']);
        await runUntil(() => bridge.opens.length > refused);
        const openedAt = Date.now();
        await advance(100);
        bridge.closesWithReplyTo = null;
        await runUntil(() => ended() !== 'pending');

        expect(ended()).toBe('done');
        expect(Date.now() - openedAt).toBeLessThan(5_000);
        expect(runtime.current.state.status).toBe('configured');
        expect(got('radio-a')).toEqual(['channel:later']);
        expect(bridge.opens).toHaveLength(refused + 2);
        await expectNextGoesOut();
      },
    );

    it.each(links[0].names)(
      '%s does not open the link without end when every link closes that early',
      async (name) => {
        // Its failed write is never noticed, so a read is not tried again.
        const tries = name === 'a read of the waiting messages' ? 1 : 2;
        await readyOnRadioA(false);
        bridge.closesEarly = true;
        await act(async () => {
          bridge.drop();
          await vi.advanceTimersByTimeAsync(500);
        });
        for (const opens of [1 + tries, 1 + 2 * tries]) {
          const ended = await start(commands[name]);
          await runUntil(() => ended() !== 'pending', 90);
          await advance(600_000);

          expect(['pending', 'done']).not.toContain(ended());
          expect(bridge.opens).toHaveLength(opens);
          expect(runtime.current.state.status).toBe('configured');
        }
        expect(got('radio-a')).toEqual([]);
      },
    );

    it('a command goes out when that link and the next one close before it', async () => {
      await readyOnRadioA(false);
      bridge.closesEarly = true;
      await act(async () => {
        bridge.drop();
        await vi.advanceTimersByTimeAsync(500);
      });
      const ended = await start(commands['a channel message']);
      await runUntil(() => bridge.opens.length === 2);
      await advance(100);
      bridge.closesEarly = false;
      await runUntil(() => ended() !== 'pending');

      expect(ended()).toBe('done');
      expect(got('radio-a')).toEqual(['channel:later']);
      expect(bridge.opens).toHaveLength(3);
    });

    it('a command goes out when that link closed before it was given', async () => {
      const first = await startAndReconnect(
        'a channel message',
        'closesWithReplyTo',
        COMMAND.channelText,
      );
      expect(first()).toBe('done');
      const ended = await start(commands['a channel edit']);
      await runUntil(() => ended() !== 'pending', 15);

      expect(ended()).toBe('done');
      expect(got('radio-a')).toEqual(['channel:later', 'set-channel:1:Later']);
    });

    it('a command is not repeated when that link closes before its reply, and the next one goes out', async () => {
      const ended = await startAndReconnect('a channel edit', 'closesAfter', COMMAND.setChannel);
      await runUntil(() => ended() !== 'pending');

      expect(['pending', 'done']).not.toContain(ended());
      expect(got('radio-a')).toEqual(['set-channel:1:Later']);
      await expectNextGoesOut();
    });
  });

  describe('on a link that closes while a connect of the user still sets it up', () => {
    async function connectToRadioA(): Promise<() => string> {
      const connect = await start(() => runtime.current.connect('tcp', 'radio-a:5000'));
      await runUntil(() => bridge.opens.length > 0);
      return connect;
    }

    it.each([0, 1_000, 5_000])(
      'a chat message goes out once when it is given %i ms after an OpenHop radio shows as configured',
      async (delay) => {
        await readyOnRadioA(false);
        bridge.openHop = true;
        const connect = await connectToRadioA();
        for (let i = 0; i < 1_000 && runtime.current.state.status !== 'configured'; i++) {
          await advance(1);
        }
        await advance(delay);
        const startedAt = Date.now();
        const ended = await start(commands['a chat message']);
        await runUntil(() => ended() !== 'pending');

        expect(ended()).toBe('done');
        expect(Date.now() - startedAt).toBeLessThan(5_000);
        expect(connect()).toBe('done');
        expect(runtime.current.state.status).toBe('configured');
        await advance(60_000);
        expect(got('radio-a')).toEqual(['channel:later']);
        expect(bridge.opens).toEqual(['radio-a', 'radio-a']);
      },
    );

    it.each(links[0].names)('%s goes out once on another radio', async (name) => {
      await readyOnRadioA(false);
      let isReading = false;
      vi.mocked(window.electronAPI.db.getMeshcoreContacts).mockImplementationOnce(async () => {
        isReading = true;
        await ipc(1_000);
        return [];
      });
      const connect = await start(leaves['picks another radio']);
      await runUntil(() => isReading);
      bridge.drop();
      const ended = await start(commands[name]);
      await advance(10);
      expect(ended()).toBe('pending');
      await runUntil(() => connect() !== 'pending' && ended() !== 'pending');

      expect(connect()).toBe('done');
      expect(ended()).toBe('done');
      expect(runtime.current.state.status).toBe('configured');
      await advance(60_000);
      expect(got('radio-b')).toEqual(SENT[name]);
      expect(got('radio-a')).toEqual([]);
      expect(bridge.opens).toEqual(['radio-b', 'radio-b']);
    });

    it.each(['a channel message', 'a chat message'])(
      '%s goes out soon when the contact list breaks off',
      async (name) => {
        await readyOnRadioA(false);
        bridge.closesInContacts = true;
        const connect = await connectToRadioA();
        await runUntil(() => !bridge.closesInContacts);
        const startedAt = Date.now();
        const ended = await start(commands[name]);
        await runUntil(() => connect() !== 'pending' && ended() !== 'pending');

        expect(connect()).toBe('done');
        expect(ended()).toBe('done');
        expect(Date.now() - startedAt).toBeLessThan(5_000);
        expect(got('radio-a')).toEqual(['channel:later']);
      },
    );

    it('a command ends when every further link closes too, and no more are opened', async () => {
      await readyOnRadioA(false);
      bridge.closesEarly = true;
      await connectToRadioA();
      await runUntil(() => runtime.current.state.status === 'configured');
      const ended = await start(commands['a channel message']);
      await runUntil(() => ended() !== 'pending');
      await advance(600_000);

      expect(ended()).toBe('meshcore:tcp-write: no active socket');
      expect(got('radio-a')).toEqual([]);
      expect(bridge.opens).toHaveLength(3);
      expect(runtime.current.state.status).toBe('configured');
    });
  });

  describe('a reaction to a channel message that came over MQTT', () => {
    const RADIO_TIME = 1_700_000_010_000;
    const MQTT_TIME = RADIO_TIME + 347;

    beforeEach(() => {
      clearMessageIdentity(HOME_ID);
    });

    function hear(
      receivedVia: 'mqtt' | 'rf',
      sender = 'Alice',
      channel = 0,
      mqttTime = MQTT_TIME,
    ): void {
      act(() => {
        upsertMeshcoreMessageWithDedup(
          HOME_ID,
          buildMeshcoreChannelIncomingMessage([], {
            rawText: `${sender}: news`,
            senderId: sender === 'Alice' ? 0x11 : 0x22,
            displayName: sender,
            channel,
            timestamp: receivedVia === 'rf' ? RADIO_TIME : mqttTime,
            receivedVia,
          }),
        );
      });
    }

    async function react(picked: number, channel = 0): Promise<string> {
      const ended = await start(() => runtime.current.sendReaction('👍', picked, channel));
      await runUntil(() => ended() !== 'pending');
      return ended();
    }

    const reaction = () => getIdentityChatMessages(HOME_ID).find((m) => m.payload === '👍');

    function addRow(row: Partial<MessageRecord>): void {
      act(() => {
        addMessage(HOME_ID, {
          id: 'row-1',
          from: CONTACT,
          senderName: 'Friend',
          to: runtime.current.state.myNodeNum,
          payload: 'psst',
          channelIndex: -1,
          timestamp: RADIO_TIME,
          status: 'acked',
          ...row,
        });
      });
    }

    it('goes out when the radio has heard that message since it was picked', async () => {
      await connectTo('radio-a');
      hear('mqtt');
      const picked = sentAt('news');
      hear('rf');
      expect(sentAt('news')).toBe(RADIO_TIME);

      const ended = await start(() => runtime.current.sendReaction('👍', picked, 0));
      await runUntil(() => ended() !== 'pending');

      expect(ended()).toBe('done');
      expect(got('radio-a')).toEqual(['channel:@[Alice] 👍']);
      expect(reaction()?.replyId).toBe(RADIO_TIME);
    });

    it('keeps that message when the radio hears it while the reaction goes out', async () => {
      await connectTo('radio-a');
      hear('mqtt');
      bridge.stuckOn = COMMAND.channelText;
      const ended = await start(() => runtime.current.sendReaction('👍', MQTT_TIME, 0));
      await runUntil(() => bridge.hasStuckWrite);
      expect(ended()).toBe('pending');
      hear('rf');
      vi.mocked(window.electronAPI.db.saveMeshcoreMessage).mockClear();
      bridge.releaseStuck();
      await runUntil(() => ended() !== 'pending');

      expect(ended()).toBe('done');
      expect(reaction()?.replyId).toBe(RADIO_TIME);
      const rows = vi.mocked(window.electronAPI.db.saveMeshcoreMessage).mock.calls;
      expect(rows.map(([row]) => [row.payload, row.reply_id])).toEqual([['👍', RADIO_TIME]]);
    });

    it.each([
      ['in another channel', 1, ['mqtt', 'rf']],
      ['of another person', 0, ['rf']],
    ] as const)('leaves a message %s from the new time alone', async (_which, channel, copies) => {
      await connectTo('radio-a');
      for (const copy of copies) hear(copy, 'Robert', channel);
      hear('mqtt');
      hear('rf');

      const ended = await start(() => runtime.current.sendReaction('👍', MQTT_TIME, 0));
      await runUntil(() => ended() !== 'pending');

      expect(ended()).toBe('done');
      expect(got('radio-a')).toEqual(['channel:@[Alice] 👍']);
      expect(bridge.radios['radio-a'].channels).toEqual([0]);
      expect(reaction()).toMatchObject({ channel: 0, replyId: RADIO_TIME });
    });

    it('goes to that message when another one of its second has both copies too', async () => {
      await connectTo('radio-a');
      for (const sender of ['Robert', 'Alice']) {
        const mqttTime = sender === 'Alice' ? MQTT_TIME : MQTT_TIME + 100;
        hear('mqtt', sender, 0, mqttTime);
        hear('rf', sender);
      }

      expect(await react(MQTT_TIME)).toBe('done');
      expect(got('radio-a')).toEqual(['channel:@[Alice] 👍']);
    });

    it('does not go out when two people wrote at the picked time', async () => {
      await connectTo('radio-a');
      for (const sender of ['Robert', 'Alice']) hear('mqtt', sender);
      for (const sender of ['Robert', 'Alice']) hear('rf', sender);

      expect(await react(MQTT_TIME)).toBe('Reaction target message not found');
      expect(got('radio-a')).toEqual([]);
    });

    it('goes out in the channel of that message when another channel has one of its time', async () => {
      await connectTo('radio-a');
      hear('rf', 'Robert', 1);
      hear('rf');

      expect(await react(RADIO_TIME)).toBe('done');
      expect(got('radio-a')).toEqual(['channel:@[Alice] 👍']);
      expect(bridge.radios['radio-a'].channels).toEqual([0]);
    });

    describe('picked after the radio copy', () => {
      it('goes out', async () => {
        await connectTo('radio-a');
        hear('mqtt');
        hear('rf');

        expect(await react(RADIO_TIME)).toBe('done');
        expect(got('radio-a')).toEqual(['channel:@[Alice] 👍']);
      });

      it('does not go out when another person wrote first in that second', async () => {
        await connectTo('radio-a');
        hear('rf', 'Robert');
        hear('mqtt');
        hear('rf');

        expect(await react(RADIO_TIME)).toBe('Reaction target message not found');
        expect(got('radio-a')).toEqual([]);
      });

      it.each([
        ['a direct message', {}],
        [
          'a reaction',
          { to: 0xffffffff, channelIndex: 0, payload: '🎉', tapback: true, replyTo: '5' },
        ],
      ])('goes out when %s of another person came first in that second', async (_what, row) => {
        await connectTo('radio-a');
        addRow(row);
        hear('mqtt');
        hear('rf');

        expect(await react(RADIO_TIME)).toBe('done');
        expect(got('radio-a')).toEqual(['channel:@[Alice] 👍']);
      });
    });

    it.each([
      ['had before', MQTT_TIME],
      ['has now', RADIO_TIME],
    ])(
      'does not take the place of one to a direct message with the time it %s',
      async (_w, time) => {
        await connectTo('radio-a');
        hear('mqtt');
        hear('rf');
        addRow({ timestamp: time });

        expect(await react(time, -1)).toBe('done');
        expect(got('radio-a')).toEqual(['dm:@[Friend] 👍']);
      },
    );
  });

  describe('with automatic resends', () => {
    let stop: () => void;
    let stopTak: () => void;
    beforeEach(() => {
      stop = startAutoResend(
        // As App does: on the identity that is active then.
        (protocol, args) => sendChatOnIdentity(getIdentityIdForProtocol(protocol) ?? HOME_ID, args),
        () => 'meshcore',
      );
      stopTak = startTakDmStatus();
      vi.mocked(window.electronAPI.tak.dmStatus).mockClear();
    });
    afterEach(() => {
      stopTak();
      resetTakDmStatus();
      stop();
      resetAutoResendForTests();
    });

    const sendDm = () =>
      sendChatOnIdentity(HOME_ID, { text: 'later', channelIndex: 0, destination: CONTACT });
    const sendTakDm = () =>
      sendTakTextOnMesh(
        {
          protocol: 'meshcore',
          identityId: HOME_ID,
          channelIndex: 0,
          destination: CONTACT,
          dmRef: 'ref-1',
        },
        'later',
      );
    const dm = () => getIdentityChatMessages(HOME_ID).find((m) => m.payload === 'later');
    const takHeard = () =>
      vi.mocked(window.electronAPI.tak.dmStatus).mock.calls.map(([status]) => status);

    const cases = Object.keys(leaves).flatMap((leave) => [
      [leave, 'waits for the link'],
      [leave, 'waits for the radio to take it'],
    ]);
    it.each(cases)(
      'a direct message is not resent when the user %s while it %s',
      async (leave, when) => {
        await readyOnRadioA(true);
        if (when === 'waits for the radio to take it') bridge.stuckOn = COMMAND.dm;
        sendDm();
        await runUntil(() => bridge.hasStuckWrite, bridge.stuckOn === null ? 0.25 : 30);
        expect(bridge.hasStuckWrite).toBe(bridge.stuckOn !== null);

        const left = await start(leaves[leave]);
        bridge.stuckOn = null;
        await runUntil(() => left() !== 'pending');
        if (leave !== 'picks another radio') await connectTo('radio-b');
        await advance(300_000);

        expect(got('radio-b')).toEqual([]);
        expect(dm()).toMatchObject({ status: 'failed', error: 'Not connected to radio' });
      },
    );

    it.each(cases)(
      'a TAK client hears once that its message is not confirmed when the user %s while it %s',
      async (leave, when) => {
        await readyOnRadioA(true);
        if (when === 'waits for the radio to take it') bridge.stuckOn = COMMAND.dm;
        await sendTakDm();
        await runUntil(() => bridge.hasStuckWrite, bridge.stuckOn === null ? 0.25 : 30);
        expect(takHeard()).toEqual([]);

        const left = await start(leaves[leave]);
        bridge.stuckOn = null;
        await runUntil(() => left() !== 'pending');
        if (leave !== 'picks another radio') await connectTo('radio-b');
        await advance(300_000);

        expect(got('radio-b')).toEqual([]);
        expect(takHeard()).toEqual([{ dmRef: 'ref-1', outcome: 'unconfirmed' }]);
      },
    );

    it('a TAK client hears the same when a resend of its message waits for the link', async () => {
      await readyOnRadioA(true);
      bridge.reachable = () => false;
      await sendTakDm();
      await runUntil(() => dm()?.status === 'failed');
      await runUntil(() => dm()?.status === 'sending');
      bridge.reachable = () => true;
      expect(takHeard()).toEqual([]);

      await connectTo('radio-b');
      await advance(300_000);

      expect(got('radio-b')).not.toContain('dm:later');
      expect(takHeard()).toEqual([{ dmRef: 'ref-1', outcome: 'unconfirmed' }]);
    });

    describe.each([
      { link: 'an open link', openHop: false },
      { link: 'an OpenHop link', openHop: true },
    ])('on $link', ({ openHop }) => {
      it.each(Object.keys(leaves))(
        'a direct message that the radio got is not resent on the next one when the user %s',
        async (leave) => {
          await readyOnRadioA(openHop);
          bridge.silentOn = COMMAND.dm;
          sendDm();
          await runUntil(() => bridge.hasSilentCommand);
          expect(dm()?.status).toBe('sending');

          const left = await start(leaves[leave]);
          bridge.silentOn = null;
          await runUntil(() => left() !== 'pending');
          if (leave !== 'picks another radio') await connectTo('radio-b');
          await advance(300_000);

          expect(got('radio-a')).toEqual(['dm:later']);
          expect(got('radio-b')).toEqual([]);
        },
      );

      it.each(Object.keys(leaves))(
        'a direct message that has failed is not resent on the next radio when the user %s',
        async (leave) => {
          await readyOnRadioA(openHop);
          await sendTakDm();
          await runUntil(() => dm()?.status === 'failed');
          expect(got('radio-a')).toEqual(['dm:later']);

          const left = await start(leaves[leave]);
          await runUntil(() => left() !== 'pending');
          if (leave !== 'picks another radio') await connectTo('radio-b');
          await advance(300_000);

          expect(got('radio-a')).toEqual(['dm:later']);
          expect(got('radio-b')).toEqual([]);
          expect(dm()?.status).toBe('failed');
          expect(takHeard()).toEqual([{ dmRef: 'ref-1', outcome: 'unconfirmed' }]);
        },
      );

      it('a direct message that has failed is resent when the same radio is back on another host', async () => {
        await readyOnRadioA(openHop);
        bridge.radios['radio-a-lan'] = bridge.radios['radio-a'];
        sendDm();
        await runUntil(() => dm()?.status === 'failed');
        await connectTo('radio-a-lan');
        await advance(400_000);

        expect(bridge.opens).toContain('radio-a-lan');
        expect(got('radio-a')).toEqual(new Array(4).fill('dm:later'));
      });

      describe.each([300, 1_000, 2_000])(
        'when a resend falls due while the app reads its saved contacts for %i ms to set up a radio',
        (readMs) => {
          const reconnect = async () => {
            if (openHop) runtime.current.onPowerResume();
            else bridge.drop();
            await ipc(0);
          };
          /** The radio is there `after` this time, and then the app reads. */
          async function dueDuringRead(after: number, connect: () => Promise<unknown>) {
            const [{ nextAt }] = Object.values(useAutoResendStore.getState().entries);
            const advanceTo = async (at: number) => {
              while (Date.now() < at) await advance(at - Date.now());
            };
            await advanceTo(nextAt - after - readMs / 2);
            let isReading = false;
            vi.mocked(window.electronAPI.db.getMeshcoreContacts).mockImplementationOnce(
              async () => {
                isReading = true;
                await ipc(readMs);
                isReading = false;
                return [];
              },
            );
            await start(connect);
            await advanceTo(nextAt - 1);
            expect(isReading).toBe(true);
            await advance(2);
            expect(isReading).toBe(true);
          }

          it.each(['picks it', 'disconnects and picks it', 'picked it before, and it reconnects'])(
            'it is not sent on another radio when the user %s',
            async (how) => {
              await readyOnRadioA(openHop);
              await sendTakDm();
              await runUntil(() => dm()?.status === 'failed');
              if (how === 'disconnects and picks it') await start(leaves.disconnects);
              if (how === 'picked it before, and it reconnects') {
                await connectTo('radio-b');
                await dueDuringRead(2_000, reconnect);
              } else {
                await dueDuringRead(0, leaves['picks another radio']);
              }
              await advance(300_000);

              expect(runtime.current.state.status).toBe('configured');
              expect(got('radio-b')).toEqual([]);
              expect(dm()?.status).toBe('failed');
              expect(takHeard()).toEqual([{ dmRef: 'ref-1', outcome: 'unconfirmed' }]);
            },
          );

          it.each(['the user connects again', 'the app reconnects'])(
            'it is sent on the same radio when %s',
            async (how) => {
              await readyOnRadioA(openHop);
              sendDm();
              await runUntil(() => dm()?.status === 'failed');
              if (how === 'the app reconnects') await dueDuringRead(2_000, reconnect);
              else await dueDuringRead(0, () => runtime.current.connect('tcp', 'radio-a:5000'));
              await advance(10_000);
              expect(got('radio-a')).toEqual(['dm:later', 'dm:later']);

              await advance(400_000);
              expect(got('radio-a')).toEqual(new Array(4).fill('dm:later'));
            },
          );
        },
      );
    });

    it.each([
      { link: 'an open link', openHop: false },
      { link: 'an OpenHop link', openHop: true },
    ])(
      'a direct message that failed stays as it is after a disconnect from $link',
      async ({ openHop }) => {
        await readyOnRadioA(openHop);
        await sendTakDm();
        await runUntil(() => dm()?.status === 'failed');
        const failed = dm();
        const left = await start(leaves.disconnects);
        await runUntil(() => left() !== 'pending');
        bridge.opens.length = 0;
        await advance(300_000);

        expect(dm()).toEqual(failed);
        expect(bridge.opens).toEqual([]);
        expect(runtime.current.state.status).toBe('disconnected');
        expect(takHeard()).toEqual([{ dmRef: 'ref-1', outcome: 'unconfirmed' }]);
      },
    );

    it.each(['disconnects', 'switches the mesh profile'])(
      'a direct message is not resent on the next radio after the user %s and a resend failed without a radio',
      async (leave) => {
        await readyOnRadioA(true);
        sendDm();
        await runUntil(() => dm()?.status === 'failed');
        const left = await start(leaves[leave]);
        await runUntil(() => left() !== 'pending');
        await advance(30_000);
        await connectTo('radio-b');
        await advance(300_000);

        expect(got('radio-a')).toEqual(['dm:later']);
        expect(got('radio-b')).toEqual([]);
        expect(dm()?.status).toBe('failed');
      },
    );

    it.each([
      { link: 'an open link', openHop: false },
      { link: 'an OpenHop link', openHop: true },
    ])(
      'a direct message is resent when the user disconnects from $link and comes right back',
      async ({ openHop }) => {
        await readyOnRadioA(openHop);
        sendDm();
        await runUntil(() => dm()?.status === 'failed');
        const left = await start(leaves.disconnects);
        await runUntil(() => left() !== 'pending');
        await connectTo('radio-a');
        await advance(400_000);

        expect(got('radio-a')).toEqual(new Array(4).fill('dm:later'));
      },
    );

    it('a direct message that the same radio missed is resent to it', async () => {
      await readyOnRadioA(true);
      bridge.reachable = () => false;
      sendDm();
      await runUntil(() => dm()?.status === 'failed');
      expect(got('radio-a')).toEqual([]);

      bridge.reachable = () => true;
      await runUntil(() => got('radio-a').length > 0);
      expect(got('radio-a')).toEqual(['dm:later']);
    });
  });

  describe.each([
    { link: 'an open link', openHop: false },
    { link: 'an OpenHop link that reopened for it', openHop: true },
  ])('a read of the waiting messages that the radio does not answer, on $link', ({ openHop }) => {
    it.each(Object.keys(leaves))(
      'ends when the user %s, and the next radio is read',
      async (leave) => {
        await readyOnRadioA(openHop);
        bridge.silentOn = COMMAND.syncNextMessage;
        const ended = await start(commands['a read of the waiting messages']);
        await runUntil(() => bridge.hasSilentCommand);
        expect(bridge.hasSilentCommand).toBe(true);
        expect(ended()).toBe('pending');

        const left = await start(leaves[leave]);
        await advance(100);
        const endedAt = ended();
        bridge.silentOn = null;
        await runUntil(() => left() !== 'pending');
        expect(left()).toBe('done');
        if (leave !== 'picks another radio') await connectTo('radio-b');
        // The connect reads them too.
        await advance(30_000);
        const { reads } = bridge.radios['radio-b'];
        const again = await start(commands['a read of the waiting messages']);
        await runUntil(() => again() !== 'pending');

        expect(endedAt).toBe('Not connected to radio');
        expect(again()).toBe('done');
        expect(bridge.radios['radio-b'].reads).toBeGreaterThan(reads);
      },
    );
  });

  describe.each([
    { link: 'an open link', openHop: false },
    { link: 'an OpenHop link that reopened for it', openHop: true },
  ])('a message that the radio got, on $link', ({ openHop }) => {
    it.each(Object.keys(leaves))(
      'is not repeated when its write ends after the user %s',
      async (leave) => {
        await readyOnRadioA(openHop);
        bridge.writeEndsLate = COMMAND.channelText;
        await start(commands['a channel message']);
        await runUntil(() => got('radio-a').length > 0);

        const left = await start(leaves[leave]);
        await runUntil(() => left() !== 'pending');
        bridge.writeEndsLate = null;
        if (leave !== 'picks another radio') await connectTo('radio-b');
        await advance(60_000);

        expect(got('radio-a')).toEqual(['channel:later']);
        expect(got('radio-b')).toEqual([]);
      },
    );
  });

  describe('on an OpenHop link that reopens', () => {
    it.each(Object.keys(leaves))('a reaction ends when the user %s', async (leave) => {
      await readyOnRadioA(true);
      bridge.openMs = 1_000;
      const ended = await start(commands['a reaction']);
      await runUntil(() => bridge.opens.length > 0);
      expect(ended()).toBe('pending');

      const left = await start(leaves[leave]);
      await advance(100);
      const endedAt = ended();
      await runUntil(() => left() !== 'pending');
      if (leave !== 'picks another radio') await connectTo('radio-b');
      await advance(60_000);

      expect(got('radio-b')).toEqual([]);
      expect(got('radio-a')).toEqual([]);
      expect(saved()).toEqual([]);
      expect(endedAt).toBe('Not connected to radio');
    });

    it.each(sentCommands)(
      '%s goes out once when that link closes just before it',
      async (name, command) => {
        await readyOnRadioA(true);
        const startedAt = Date.now();
        bridge.closesBefore = command;
        const ended = await start(commands[name]);
        await runUntil(() => ended() !== 'pending');

        expect(ended()).toBe('done');
        expect(Date.now() - startedAt).toBeLessThan(10_000);
        expect(bridge.opens).toEqual(['radio-a', 'radio-a']);
        await advance(60_000);
        expect(got('radio-a')).toEqual(SENT[name]);
      },
    );

    it('two messages are each sent once when that link closes just before them', async () => {
      await readyOnRadioA(true);
      bridge.closesBefore = COMMAND.channelText;
      const first = await start(() => runtime.current.sendMessage('one', 0));
      const second = await start(() => runtime.current.sendMessage('two', 0));
      await runUntil(() => first() !== 'pending' && second() !== 'pending');

      expect([first(), second()]).toEqual(['done', 'done']);
      expect(got('radio-a')).toEqual(['channel:one', 'channel:two']);
    });

    it('a message goes out when that link takes 19 seconds to open', async () => {
      await readyOnRadioA(true);
      bridge.openMs = 19_000;
      const ended = await start(commands['a chat message']);
      await runUntil(() => ended() !== 'pending');

      expect(ended()).toBe('done');
      expect(got('radio-a')).toEqual(['channel:later']);
    });

    it('a message is not repeated when only its reply is lost', async () => {
      await readyOnRadioA(true);
      bridge.closesAfter = COMMAND.channelText;
      const ended = await start(commands['a chat message']);
      await runUntil(() => ended() !== 'pending');
      bridge.closesAfter = null;
      await advance(60_000);

      expect(ended()).not.toBe('done');
      expect(got('radio-a')).toEqual(['channel:later']);
    });
  });

  describe.each([
    { link: 'an open link', openHop: false },
    { link: 'a closed OpenHop link', openHop: true },
    { link: 'an OpenHop link that is reopening', openHop: true, isReopening: true },
  ])('after a disconnect from $link', ({ openHop, isReopening }) => {
    async function disconnected(): Promise<void> {
      await readyOnRadioA(openHop);
      if (isReopening) {
        bridge.openMs = 5_000;
        await start(commands['a reaction']);
        await runUntil(() => bridge.opens.length > 0);
      }
      const left = await start(leaves.disconnects);
      await runUntil(() => left() !== 'pending');
      bridge.opens.length = 0;
    }

    it('a chat message is not taken, and nothing is opened for it', async () => {
      await disconnected();
      expect(sendChatOnIdentity(HOME_ID, { text: 'later', channelIndex: 0 })).toBeUndefined();
      await advance(60_000);

      expect(getIdentityChatMessages(HOME_ID).some((m) => m.payload === 'later')).toBe(false);
      expect(bridge.opens).toEqual([]);
      expect(runtime.current.state.status).toBe('disconnected');
    });

    it.each(commandNames.filter((name) => SENT[name].length > 0 && name !== 'a chat message'))(
      '%s fails at once, and nothing is opened for it',
      async (name) => {
        await disconnected();
        const ended = await start(commands[name]);
        await advance(100);
        const endedAt = ended();
        await advance(60_000);

        expect(endedAt).toMatch(/^Not connected/);
        expect(bridge.opens).toEqual([]);
        expect(runtime.current.state.status).toBe('disconnected');
      },
    );
  });

  it.each([false, true])(
    'a command after a disconnect fails at once, also when one was written as the link closed (OpenHop: %s)',
    async (openHop) => {
      await readyOnRadioA(openHop);
      if (openHop) {
        // Its link is open only while it has something to send.
        bridge.stuckOn = COMMAND.setChannel;
        await start(commands['a channel edit']);
        await runUntil(() => bridge.hasStuckWrite);
      }
      bridge.closeMs = 1_000;
      const left = await start(leaves.disconnects);
      const late = await start(commands['a channel edit']);
      await runUntil(() => left() !== 'pending' && late() !== 'pending');
      bridge.stuckOn = null;

      const ended = await start(commands['a channel edit']);
      await advance(100);

      expect(ended()).toMatch(/^Not connected/);
    },
  );

  it.each([false, true])(
    'a channel removal while the link closes after a disconnect fails at once (OpenHop: %s)',
    async (openHop) => {
      await readyOnRadioA(openHop);
      // The radio gets such a command, and the link closes before its reply.
      bridge.writeEndsLate = COMMAND.setChannel;
      if (openHop) {
        // Its link is open only while it has something to send.
        bridge.silentOn = COMMAND.channelText;
        await start(commands['a channel message']);
        await runUntil(() => bridge.hasSilentCommand);
      }
      const before = [...got('radio-a')];

      const ended = await start(() => {
        void runtime.current.disconnect();
        return commands['a channel removal']();
      });
      await advance(1_000);

      expect(ended()).toMatch(/^Not connected/);
      expect(got('radio-a')).toEqual(before);
    },
  );

  it('a disconnect while the contact list is asked for leaves no OpenHop link behind', async () => {
    bridge.stuckOn = COMMAND.contacts;
    await start(() => runtime.current.connect('tcp', 'radio-a:5000'));
    await runUntil(() => bridge.hasStuckWrite);

    await start(leaves.disconnects);
    await advance(1_000);

    expect(isMeshcoreTcpOpenHopDeadAccepted()).toBe(false);
  });

  it('a command after a disconnect fails at once, also when one was waiting for an OpenHop link', async () => {
    await readyOnRadioA(true);
    await start(commands['a reaction']);
    await advance(500);
    const left = await start(leaves.disconnects);
    await runUntil(() => left() !== 'pending');

    const ended = await start(commands['a channel edit']);
    await advance(100);

    expect(ended()).not.toBe('pending');
  });
});
