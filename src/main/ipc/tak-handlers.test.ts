// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn() },
  dialog: { showOpenDialog: vi.fn() },
  BrowserWindow: { fromWebContents: vi.fn(() => ({})) },
}));

vi.mock('../validate-ipc-sender', () => ({
  assertIpcSender: vi.fn(),
}));

vi.mock('../tak/remote-credentials', () => ({
  TAK_CREDENTIAL_FILE_MAX_BYTES: 64,
  TAK_CREDENTIAL_FILES_MAX: 2,
  parseTakCredentialFiles: vi.fn(() => ({ ca: 'ca-pem', cert: 'cert-pem', key: 'key-pem' })),
  saveTakRemoteCredentials: vi.fn(),
  loadTakRemoteCredentials: vi.fn(() => ({ ca: 'ca-pem', cert: 'cert-pem', key: 'key-pem' })),
  summarizeTakRemoteCredentials: vi.fn(() => ({
    caSubjects: ['Test CA'],
    clientSubject: 'atak-user',
  })),
  clearTakRemoteCredentials: vi.fn(),
}));

vi.mock('../tak/enrollment', () => ({
  enrollTakClientCertificate: vi.fn(() =>
    Promise.resolve({ ca: 'enrolled-ca', cert: 'enrolled-cert', key: 'enrolled-key' }),
  ),
}));

vi.mock('../tak/remote-settings', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  loadTakRemoteSettings: vi.fn(() => null),
}));

vi.mock('../tak/settings', () => ({
  loadSavedTakSettingsRaw: vi.fn(() => null),
}));

vi.mock('../tak/style-settings', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  loadTakStyleSettings: vi.fn(() => ({ filters: [], sendUnmatched: true })),
  saveTakStyleSettings: vi.fn(),
}));

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { dialog } from 'electron';

import { enrollTakClientCertificate } from '../tak/enrollment';
import { parseTakCredentialFiles, saveTakRemoteCredentials } from '../tak/remote-credentials';
import { loadSavedTakSettingsRaw } from '../tak/settings';
import { saveTakStyleSettings } from '../tak/style-settings';
import { assertIpcSender } from '../validate-ipc-sender';
import { registerTakIpcHandlers } from './tak-handlers';

describe('tak-handlers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('registers tak channels with assertIpcSender', async () => {
    const { ipcMain } = await import('electron');
    const handle = vi.mocked(ipcMain.handle);
    const stop = vi.fn();
    registerTakIpcHandlers({
      idleTakStatus: { status: 'disconnected' } as never,
      ensureTakServerManager: vi.fn(),
      getTakServerManager: () => ({ stop }) as never,
      validateTakSettings: vi.fn(),
    });

    const channels = handle.mock.calls.map((c) => c[0]);
    expect(channels).toEqual(
      expect.arrayContaining([
        'tak:start',
        'tak:stop',
        'tak:getStatus',
        'tak:getSettings',
        'tak:getConnectedClients',
        'tak:getContacts',
        'tak:generateDataPackage',
        'tak:regenerateCertificates',
      ]),
    );

    const stopHandler = handle.mock.calls.find((c) => c[0] === 'tak:stop')?.[1] as (
      event: unknown,
    ) => void;
    const event = {};
    stopHandler(event);
    expect(assertIpcSender).toHaveBeenCalledWith(event, 'tak:stop');
    expect(stop).toHaveBeenCalled();
  });

  it('tak:getContacts returns the manager snapshot, or [] before the manager exists', async () => {
    const { ipcMain } = await import('electron');
    const handle = vi.mocked(ipcMain.handle);
    const contacts = [{ uid: 'ANDROID-1' }];
    let manager: unknown = { getContacts: () => contacts };
    registerTakIpcHandlers({
      idleTakStatus: { running: false, port: 8089, clientCount: 0 },
      ensureTakServerManager: vi.fn(),
      getTakServerManager: () => manager as never,
      validateTakSettings: vi.fn(),
    });
    const handler = handle.mock.calls.find((c) => c[0] === 'tak:getContacts')?.[1] as (
      event: unknown,
    ) => unknown;
    expect(handler({})).toBe(contacts);
    expect(assertIpcSender).toHaveBeenCalledWith({}, 'tak:getContacts');
    manager = null;
    expect(handler({})).toEqual([]);
  });

  it('tak:getSettings returns validated persisted settings or null', async () => {
    const { ipcMain } = await import('electron');
    const handle = vi.mocked(ipcMain.handle);
    const validateTakSettings = vi.fn();
    registerTakIpcHandlers({
      idleTakStatus: { running: false, port: 8089, clientCount: 0 },
      ensureTakServerManager: vi.fn(),
      getTakServerManager: () => null,
      validateTakSettings,
    });
    const handler = handle.mock.calls.find((c) => c[0] === 'tak:getSettings')?.[1] as (
      event: unknown,
    ) => unknown;
    const saved = {
      enabled: true,
      port: 9000,
      serverName: 'ops',
      requireClientCert: false,
      autoStart: true,
    };
    vi.mocked(loadSavedTakSettingsRaw).mockReturnValueOnce(saved);
    expect(handler({})).toEqual(saved);
    expect(assertIpcSender).toHaveBeenCalledWith({}, 'tak:getSettings');
    expect(validateTakSettings).toHaveBeenCalledWith(saved);

    vi.mocked(loadSavedTakSettingsRaw).mockReturnValueOnce(null);
    expect(handler({})).toBeNull();

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(loadSavedTakSettingsRaw).mockReturnValueOnce({ invalid: true });
    validateTakSettings.mockImplementationOnce(() => {
      throw new Error('bad settings');
    });
    expect(handler({})).toBeNull();
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('mcL1657'),
      expect.stringContaining('bad settings'),
    );
    warnSpy.mockRestore();
  });
});

describe('tak:pushNodeUpdates', () => {
  type BatchHandler = (event: unknown, nodes: unknown) => void;

  async function registerWith(manager: unknown): Promise<BatchHandler> {
    const { ipcMain } = await import('electron');
    const handle = vi.mocked(ipcMain.handle);
    handle.mockClear();
    registerTakIpcHandlers({
      idleTakStatus: { running: false, port: 8089, clientCount: 0 },
      ensureTakServerManager: vi.fn(),
      getTakServerManager: () => manager as never,
      validateTakSettings: vi.fn(),
    });
    return handle.mock.calls.find((c) => c[0] === 'tak:pushNodeUpdates')?.[1] as BatchHandler;
  }

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('forwards valid updates and drops invalid ones', async () => {
    const onNodeUpdate = vi.fn();
    const handler = await registerWith({ hasActiveSink: () => true, onNodeUpdate });
    const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});

    handler({}, [
      { node_id: 1, protocol: 'meshcore', latitude: 40, longitude: -105 },
      { node_id: -1 },
      { node_id: 2, protocol: 'reticulum', latitude: 41, longitude: -104 },
    ]);

    expect(assertIpcSender).toHaveBeenCalledWith({}, 'tak:pushNodeUpdates');
    expect(onNodeUpdate.mock.calls.map((c) => (c[0] as { node_id: number }).node_id)).toEqual([
      1, 2,
    ]);
    expect(debugSpy).toHaveBeenCalledWith(expect.stringContaining('dropped 1 invalid'));
    debugSpy.mockRestore();
  });

  it('skips the batch when no sink is active', async () => {
    const onNodeUpdate = vi.fn();
    const handler = await registerWith({ hasActiveSink: () => false, onNodeUpdate });
    handler({}, [{ node_id: 1, latitude: 40, longitude: -105 }]);
    expect(onNodeUpdate).not.toHaveBeenCalled();
  });

  it('skips the batch when the TAK module has not been loaded', async () => {
    const handler = await registerWith(null);
    expect(() => {
      handler({}, [{ node_id: 1 }]);
    }).not.toThrow();
  });

  it.each([
    ['a non-array', { node_id: 1 }],
    ['an oversized batch', Array.from({ length: 501 }, (_, i) => ({ node_id: i + 1 }))],
  ])('rejects %s', async (_label, nodes) => {
    const handler = await registerWith({ hasActiveSink: () => true, onNodeUpdate: vi.fn() });
    expect(() => {
      handler({}, nodes);
    }).toThrow(/at most 500/);
  });
});

describe('remote relay handlers', () => {
  type Handler = (event: unknown, ...args: unknown[]) => unknown;

  async function register(manager: unknown = null) {
    const { ipcMain } = await import('electron');
    const handle = vi.mocked(ipcMain.handle);
    handle.mockClear();
    const ensure = vi.fn().mockResolvedValue(manager);
    registerTakIpcHandlers({
      idleTakStatus: { running: false, port: 8089, clientCount: 0 },
      ensureTakServerManager: ensure,
      getTakServerManager: () => manager as never,
      validateTakSettings: vi.fn(),
    });
    const get = (channel: string) =>
      handle.mock.calls.find((c) => c[0] === channel)?.[1] as Handler;
    return { get, ensure };
  }

  const event = { sender: {} };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('validates settings before starting the relay', async () => {
    const startRemote = vi.fn();
    const { get } = await register({ startRemote });
    await expect(get('tak:remoteStart')(event, { host: '', port: 8089 })).rejects.toThrow(/host/);
    expect(startRemote).not.toHaveBeenCalled();

    const settings = {
      host: 'tak.example.org',
      port: 8089,
      useTls: true,
      verifyServer: true,
      allowNameMismatch: false,
      autoConnect: false,
    };
    await get('tak:remoteStart')(event, settings);
    expect(startRemote).toHaveBeenCalledWith(settings);
  });

  const ENROLL = {
    host: ' pub.atak.zip ',
    port: 8446,
    username: 'kd0abc',
    password: 'secret',
    verifyServer: true,
    allowNameMismatch: true,
  };

  it('enrolls, saves the issued credentials, and restarts a running relay', async () => {
    const restartRemote = vi.fn();
    const { get } = await register({ restartRemote });
    await expect(get('tak:remoteEnroll')(event, ENROLL)).resolves.toEqual({
      caSubjects: ['Test CA'],
      clientSubject: 'atak-user',
    });
    expect(enrollTakClientCertificate).toHaveBeenCalledWith({
      host: 'pub.atak.zip',
      port: 8446,
      username: 'kd0abc',
      password: 'secret',
      verifyServer: true,
      allowNameMismatch: true,
      trustedCa: 'ca-pem',
    });
    expect(saveTakRemoteCredentials).toHaveBeenCalledWith({
      ca: 'enrolled-ca',
      cert: 'enrolled-cert',
      key: 'enrolled-key',
    });
    expect(restartRemote).toHaveBeenCalled();
  });

  it.each([
    ['a missing request', undefined],
    ['a URL host', { ...ENROLL, host: 'https://pub.atak.zip' }],
    ['port 0', { ...ENROLL, port: 0 }],
    ['a username with a colon', { ...ENROLL, username: 'a:b' }],
    ['an empty username', { ...ENROLL, username: '' }],
    ['an empty password', { ...ENROLL, password: '' }],
    ['a non-boolean verifyServer', { ...ENROLL, verifyServer: 'yes' }],
    ['a non-boolean allowNameMismatch', { ...ENROLL, allowNameMismatch: 'yes' }],
  ])('rejects enrollment with %s', async (_label, request) => {
    const { get } = await register();
    await expect(get('tak:remoteEnroll')(event, request)).rejects.toThrow(/tak:remoteEnroll/);
    expect(enrollTakClientCertificate).not.toHaveBeenCalled();
  });

  it('refuses to enroll without server verification and leaves credentials untouched', async () => {
    const restartRemote = vi.fn();
    const { get } = await register({ restartRemote });
    await expect(
      get('tak:remoteEnroll')(event, { ...ENROLL, verifyServer: false }),
    ).rejects.toThrow(/verification/);
    expect(enrollTakClientCertificate).not.toHaveBeenCalled();
    expect(saveTakRemoteCredentials).not.toHaveBeenCalled();
    expect(restartRemote).not.toHaveBeenCalled();
  });

  it('stops a running relay before clearing its credentials', async () => {
    const stopRemote = vi.fn();
    const { get } = await register({ stopRemote });
    await get('tak:remoteClearCredentials')(event);
    expect(stopRemote).toHaveBeenCalled();
  });

  it('refuses to clear credentials while an import is choosing files', async () => {
    let finishChooser: ((r: { canceled: boolean; filePaths: string[] }) => void) | undefined;
    vi.mocked(dialog.showOpenDialog).mockReturnValueOnce(
      new Promise((resolve) => {
        finishChooser = resolve;
      }),
    );
    const { get } = await register();
    const importing = get('tak:remoteImportCredentials')(event);

    await expect(get('tak:remoteClearCredentials')(event)).rejects.toThrow(
      /Wait for the certificate import/,
    );

    finishChooser?.({ canceled: true, filePaths: [] });
    await expect(importing).resolves.toBeNull();
    await expect(get('tak:remoteClearCredentials')(event)).resolves.toBeDefined();
  });

  it('refuses credential import while an enrollment is in flight', async () => {
    let finishEnroll!: (value: { ca: string; cert: string; key: string }) => void;
    vi.mocked(enrollTakClientCertificate).mockReturnValueOnce(
      new Promise((resolve) => {
        finishEnroll = resolve;
      }),
    );
    const { get } = await register();
    const enrolling = get('tak:remoteEnroll')(event, ENROLL);
    await expect(get('tak:remoteImportCredentials')(event)).rejects.toThrow(
      /Wait for the current certificate import/,
    );
    expect(dialog.showOpenDialog).not.toHaveBeenCalled();
    finishEnroll({ ca: 'enrolled-ca', cert: 'enrolled-cert', key: 'enrolled-key' });
    await expect(enrolling).resolves.toBeDefined();
  });

  it('reports an idle relay before the TAK module loads', async () => {
    const { get } = await register(null);
    expect(get('tak:remoteGetStatus')(event)).toEqual({
      state: 'disconnected',
      host: '',
      port: 8089,
    });
    expect(() => get('tak:remoteStop')(event)).not.toThrow();
  });

  describe('tak:remoteImportCredentials', () => {
    let dir: string;

    beforeEach(() => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-tak-import-'));
    });

    afterEach(() => {
      fs.rmSync(dir, { recursive: true, force: true });
    });

    function tempFile(name: string, bytes: number): string {
      const file = path.join(dir, name);
      fs.writeFileSync(file, Buffer.alloc(bytes, 1));
      return file;
    }

    it('returns null when the chooser is cancelled', async () => {
      vi.mocked(dialog.showOpenDialog).mockResolvedValueOnce({ canceled: true, filePaths: [] });
      const { get } = await register();
      await expect(get('tak:remoteImportCredentials')(event)).resolves.toBeNull();
      expect(saveTakRemoteCredentials).not.toHaveBeenCalled();
    });

    it('parses, stores, and returns only a summary', async () => {
      const file = tempFile('user.p12', 10);
      vi.mocked(dialog.showOpenDialog).mockResolvedValueOnce({
        canceled: false,
        filePaths: [file],
      });
      const restartRemote = vi.fn();
      const { get } = await register({ restartRemote });

      const summary = await get('tak:remoteImportCredentials')(event, 'atakatak');

      expect(vi.mocked(parseTakCredentialFiles).mock.calls[0]?.[1]).toBe('atakatak');
      expect(vi.mocked(parseTakCredentialFiles).mock.calls[0]?.[0][0]?.data).toEqual(
        Buffer.alloc(10, 1),
      );
      expect(saveTakRemoteCredentials).toHaveBeenCalledWith({
        ca: 'ca-pem',
        cert: 'cert-pem',
        key: 'key-pem',
      });
      expect(summary).toEqual({ caSubjects: ['Test CA'], clientSubject: 'atak-user' });
      expect(JSON.stringify(summary)).not.toContain('key-pem');
      expect(restartRemote).toHaveBeenCalled();
    });

    it('rejects a non-string password before opening the chooser', async () => {
      const { get } = await register();
      await expect(get('tak:remoteImportCredentials')(event, 42)).rejects.toThrow(/password/);
      expect(dialog.showOpenDialog).not.toHaveBeenCalled();
    });

    it('rejects too many files, oversized files, and anything that is not a file', async () => {
      const { get } = await register();
      vi.mocked(dialog.showOpenDialog).mockResolvedValueOnce({
        canceled: false,
        filePaths: [tempFile('a.pem', 1), tempFile('b.pem', 1), tempFile('c.pem', 1)],
      });
      await expect(get('tak:remoteImportCredentials')(event)).rejects.toThrow(/at most 2/);

      vi.mocked(dialog.showOpenDialog).mockResolvedValueOnce({
        canceled: false,
        filePaths: [tempFile('huge.p12', 65)],
      });
      await expect(get('tak:remoteImportCredentials')(event)).rejects.toThrow(/too large/);

      vi.mocked(dialog.showOpenDialog).mockResolvedValueOnce({
        canceled: false,
        filePaths: [dir],
      });
      await expect(get('tak:remoteImportCredentials')(event)).rejects.toThrow(/not a regular file/);
      expect(saveTakRemoteCredentials).not.toHaveBeenCalled();
    });

    // OS-specific: named pipes via mkfifo exist on POSIX only.
    it.skipIf(process.platform === 'win32')(
      'rejects a FIFO without waiting for a writer',
      async () => {
        const fifo = path.join(dir, 'pipe.p12');
        execFileSync('mkfifo', [fifo]);
        vi.mocked(dialog.showOpenDialog).mockResolvedValueOnce({
          canceled: false,
          filePaths: [fifo],
        });
        const { get } = await register();
        await expect(get('tak:remoteImportCredentials')(event)).rejects.toThrow(
          /not a regular file/,
        );
      },
    );
  });
});

describe('tak style settings handlers', () => {
  type Handler = (event: unknown, arg?: unknown) => unknown;

  async function register(manager: unknown): Promise<(channel: string) => Handler> {
    const { ipcMain } = await import('electron');
    const handle = vi.mocked(ipcMain.handle);
    handle.mockClear();
    registerTakIpcHandlers({
      idleTakStatus: { running: false, port: 8089, clientCount: 0 },
      ensureTakServerManager: vi.fn(),
      getTakServerManager: () => manager as never,
      validateTakSettings: vi.fn(),
    });
    return (channel) => handle.mock.calls.find((c) => c[0] === channel)?.[1] as Handler;
  }

  const SETTINGS = {
    sendUnmatched: true,
    filters: [
      {
        enabled: true,
        op: 'contains',
        patterns: ['k9'],
        stripMatch: false,
        style: { cotType: 'a-f-G-U-C', role: 'K9' },
      },
    ],
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('reads from the manager, or from disk before it exists', async () => {
    const live = { filters: [], sendUnmatched: false };
    expect((await register({ getStyleSettings: () => live }))('tak:getStyleSettings')({})).toBe(
      live,
    );
    expect((await register(null))('tak:getStyleSettings')({})).toEqual({
      filters: [],
      sendUnmatched: true,
    });
  });

  it('validates, saves, and hot-applies new settings', async () => {
    const setStyleSettings = vi.fn();
    const get = await register({ setStyleSettings });
    const saved = get('tak:setStyleSettings')({}, SETTINGS);
    expect(saved).toEqual(SETTINGS);
    expect(saveTakStyleSettings).toHaveBeenCalledWith(SETTINGS);
    expect(setStyleSettings).toHaveBeenCalledWith(SETTINGS);
  });

  it('rejects malformed settings without saving', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const get = await register(null);
    expect(() => get('tak:setStyleSettings')({}, { filters: 'all' })).toThrow(
      /tak:setStyleSettings/,
    );
    expect(saveTakStyleSettings).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });
});

describe('tak:pushChatMessage', () => {
  type Handler = (event: unknown, arg?: unknown) => unknown;

  async function register(manager: unknown): Promise<Handler> {
    const { ipcMain } = await import('electron');
    const handle = vi.mocked(ipcMain.handle);
    handle.mockClear();
    registerTakIpcHandlers({
      idleTakStatus: { running: false, port: 8089, clientCount: 0 },
      ensureTakServerManager: vi.fn(),
      getTakServerManager: () => manager as never,
      validateTakSettings: vi.fn(),
    });
    return handle.mock.calls.find((c) => c[0] === 'tak:pushChatMessage')?.[1] as Handler;
  }

  const MSG = {
    channelKey: '0123456789abcdef',
    senderCallsign: 'Bob',
    text: 'hi',
    timeMs: 1_700_000_000_000,
  };

  it('validates and forwards to the manager while a sink is active', async () => {
    const sendChat = vi.fn();
    const handler = await register({ hasActiveSink: () => true, sendChat });
    handler({}, MSG);
    expect(sendChat).toHaveBeenCalledWith(MSG);
    expect(assertIpcSender).toHaveBeenCalledWith({}, 'tak:pushChatMessage');
  });

  it('drops messages while no sink is active', async () => {
    const sendChat = vi.fn();
    (await register({ hasActiveSink: () => false, sendChat }))({}, MSG);
    (await register(null))({}, MSG);
    expect(sendChat).not.toHaveBeenCalled();
  });

  it('rejects malformed messages', async () => {
    const sendChat = vi.fn();
    const handler = await register({ hasActiveSink: () => true, sendChat });
    expect(() => handler({}, { ...MSG, channelKey: 'Mesh' })).toThrow(/tak:pushChatMessage/);
    expect(sendChat).not.toHaveBeenCalled();
  });
});

describe('tak:setChatChannels', () => {
  type Handler = (event: unknown, arg?: unknown) => unknown;

  /** Register the TAK handlers against `manager` and return the tak:setChatChannels handler. */
  async function register(manager: unknown): Promise<Handler> {
    const { ipcMain } = await import('electron');
    const handle = vi.mocked(ipcMain.handle);
    handle.mockClear();
    registerTakIpcHandlers({
      idleTakStatus: { running: false, port: 8089, clientCount: 0 },
      ensureTakServerManager: vi.fn(),
      getTakServerManager: () => manager as never,
      validateTakSettings: vi.fn(),
    });
    return handle.mock.calls.find((c) => c[0] === 'tak:setChatChannels')?.[1] as Handler;
  }

  const OPS = { key: '0123456789abcdef', name: '#MC Ops', send: true, remote: false };

  it('validates the channels and hands them to the manager', async () => {
    const setChatChannels = vi.fn();
    const handler = await register({ setChatChannels });
    handler({}, [{ ...OPS, name: ' #MC Ops ' }]);
    expect(setChatChannels).toHaveBeenCalledWith([OPS]);
    expect(assertIpcSender).toHaveBeenCalledWith({}, 'tak:setChatChannels');
  });

  it('does nothing before a sink has started', async () => {
    expect((await register(null))({}, [OPS])).toBeUndefined();
  });

  it('rejects a malformed list', async () => {
    const setChatChannels = vi.fn();
    const handler = await register({ setChatChannels });
    expect(() => handler({}, [{ ...OPS, name: 'a\nb' }])).toThrow(/tak:setChatChannels/);
    expect(setChatChannels).not.toHaveBeenCalled();
  });
});

describe('direct message handlers', () => {
  type Handler = (event: unknown, arg?: unknown) => unknown;

  async function register(manager: unknown, channel: string): Promise<Handler> {
    const { ipcMain } = await import('electron');
    const handle = vi.mocked(ipcMain.handle);
    handle.mockClear();
    registerTakIpcHandlers({
      idleTakStatus: { running: false, port: 8089, clientCount: 0 },
      ensureTakServerManager: vi.fn(),
      getTakServerManager: () => manager as never,
      validateTakSettings: vi.fn(),
    });
    return handle.mock.calls.find((c) => c[0] === channel)?.[1] as Handler;
  }

  const DM = { protocol: 'meshcore', nodeId: 123, senderCallsign: 'Alice', text: 'hi', timeMs: 1 };

  it('validates a heard direct message and forwards it while a sink is active', async () => {
    const sendDirectMessage = vi.fn();
    const handler = await register(
      { hasActiveSink: () => true, sendDirectMessage },
      'tak:pushDirectMessage',
    );
    handler({}, DM);
    expect(sendDirectMessage).toHaveBeenCalledWith(DM);
    expect(assertIpcSender).toHaveBeenCalledWith({}, 'tak:pushDirectMessage');
    expect(() => handler({}, { ...DM, nodeId: -1 })).toThrow(/tak:pushDirectMessage/);
    expect(sendDirectMessage).toHaveBeenCalledTimes(1);
  });

  it('drops heard direct messages while no sink is active', async () => {
    const sendDirectMessage = vi.fn();
    (await register({ hasActiveSink: () => false, sendDirectMessage }, 'tak:pushDirectMessage'))(
      {},
      DM,
    );
    (await register(null, 'tak:pushDirectMessage'))({}, DM);
    expect(sendDirectMessage).not.toHaveBeenCalled();
  });

  const STATUS = { dmRef: '0c2f8e1a-5b3d-4c7e-9a10-2b4d6f8a0c1e', outcome: 'delivered' };

  it('validates a direct message outcome and hands it on while a sink is active', async () => {
    const reportDmOutcome = vi.fn();
    const handler = await register({ hasActiveSink: () => true, reportDmOutcome }, 'tak:dmStatus');
    handler({}, STATUS);
    expect(reportDmOutcome).toHaveBeenCalledWith(STATUS);
    expect(assertIpcSender).toHaveBeenCalledWith({}, 'tak:dmStatus');
    expect(() => handler({}, { ...STATUS, outcome: 'read' })).toThrow(/tak:dmStatus/);
    expect(reportDmOutcome).toHaveBeenCalledTimes(1);
    const idle = vi.fn();
    (await register({ hasActiveSink: () => false, reportDmOutcome: idle }, 'tak:dmStatus'))(
      {},
      STATUS,
    );
    expect(idle).not.toHaveBeenCalled();
  });

  it('hands the conversation peers to the manager, once it exists', async () => {
    const setDirectPeers = vi.fn();
    const handler = await register({ setDirectPeers }, 'tak:setDirectPeers');
    const peer = { protocol: 'reticulum', nodeId: 789, callsign: 'Field Laptop' };
    handler({}, [peer]);
    expect(setDirectPeers).toHaveBeenCalledWith([peer]);
    expect(assertIpcSender).toHaveBeenCalledWith({}, 'tak:setDirectPeers');
    expect(() => handler({}, 'peers')).toThrow(/tak:setDirectPeers/);
    expect((await register(null, 'tak:setDirectPeers'))({}, [])).toBeUndefined();
  });

  it('hands the incident markers to the manager, once it exists', async () => {
    const setIncidentMarkers = vi.fn();
    const handler = await register({ setIncidentMarkers }, 'tak:setIncidentMarkers');
    const marker = {
      id: 'mecp-abc',
      callsign: '🆘 MAYDAY Alice',
      remarks: '🆘 MAYDAY: Injury\nMECP/0/M01',
      lat: 39.7,
      lon: -105.1,
      severity: 0,
      drill: false,
    };
    handler({}, [marker]);
    expect(setIncidentMarkers).toHaveBeenCalledWith([marker]);
    expect(assertIpcSender).toHaveBeenCalledWith({}, 'tak:setIncidentMarkers');
    expect(() => handler({}, [{ ...marker, lat: 91 }])).toThrow(/tak:setIncidentMarkers/);
    expect((await register(null, 'tak:setIncidentMarkers'))({}, [])).toBeUndefined();
  });

  it('hands the radios with direct messages on to the manager, once it exists', async () => {
    const setDirectMessaging = vi.fn();
    const handler = await register({ setDirectMessaging }, 'tak:setDirectMessaging');
    handler({}, ['meshtastic']);
    expect(setDirectMessaging).toHaveBeenCalledWith(['meshtastic']);
    expect(assertIpcSender).toHaveBeenCalledWith({}, 'tak:setDirectMessaging');
    expect(() => handler({}, ['lora'])).toThrow(/tak:setDirectMessaging/);
    expect((await register(null, 'tak:setDirectMessaging'))({}, [])).toBeUndefined();
  });
});

describe('tak:retireChatRooms', () => {
  type Handler = (event: unknown, arg?: unknown) => unknown;

  async function register(manager: unknown): Promise<Handler> {
    const { ipcMain } = await import('electron');
    const handle = vi.mocked(ipcMain.handle);
    handle.mockClear();
    registerTakIpcHandlers({
      idleTakStatus: { running: false, port: 8089, clientCount: 0 },
      ensureTakServerManager: vi.fn(),
      getTakServerManager: () => manager as never,
      validateTakSettings: vi.fn(),
    });
    return handle.mock.calls.find((c) => c[0] === 'tak:retireChatRooms')?.[1] as Handler;
  }

  it('validates the room names and hands them to the manager, once it exists', async () => {
    const retireChatRooms = vi.fn();
    const handler = await register({ retireChatRooms });
    handler({}, [' Ops ']);
    expect(retireChatRooms).toHaveBeenCalledWith(['Ops']);
    expect(assertIpcSender).toHaveBeenCalledWith({}, 'tak:retireChatRooms');
    expect(() => handler({}, 'Ops')).toThrow(/tak:retireChatRooms/);
    expect((await register(null))({}, ['Ops'])).toBeUndefined();
  });
});
