import { randomUUID } from 'node:crypto';

/**
 * Localhost HTTP/WebSocket API for automation tools (#285).
 * Production ships as sibling `local-api-handlers.js` (out of measured main budget).
 */
import type { BrowserWindow, IpcMain, IpcMainEvent, IpcMainInvokeEvent } from 'electron';

import {
  HOBBYIST_SETTING_KEYS,
  LOCAL_API_BIND_HOST,
  LOCAL_API_BRIDGE_CHANNELS,
  LOCAL_API_DEFAULT_PORT,
  LOCAL_API_IPC,
  LOCAL_API_MAX_EVENTS_PER_BATCH,
  LOCAL_API_PASSWORD_MIN_LENGTH,
  LOCAL_API_SECRET_KEY,
  type LocalApiCredentialsInput,
  type LocalApiFocus,
  type LocalApiIdentityDescriptor,
  type LocalApiListenInfo,
  type LocalApiSendBody,
  type LocalApiSendResult,
  type LocalApiStatus,
  type LocalApiStoredCredentials,
} from '../../shared/hobbyistGapsContracts';
import { clampTcpPort } from '../../shared/tcpPort';
import { MS_PER_SECOND } from '../../shared/timeConstants';
import type { NodeSqliteDB } from '../db-compat';
import { sanitizeLocalApiRendererEventsBatch } from '../local-api-events';
import {
  parseLocalApiFocus,
  parseLocalApiIdentities,
  readLocalApiMessagesPage,
  readLocalApiNodes,
} from '../local-api-reads';
import { createLocalApiServer, type LocalApiServerHandle } from '../local-api-server';
import { sanitizeLogMessage } from '../sanitize-log-message';
import type { SecureSecretStore } from '../secure-secret-store';

const LOCAL_API_USER_ID_MAX = 128;
const LOCAL_API_PASSWORD_MAX = 256;
const SEND_BRIDGE_TIMEOUT_MS = 30 * MS_PER_SECOND;

export interface LocalApiIpcDeps {
  ipcMain: Pick<IpcMain, 'handle' | 'on'>;
  assertIpcSender: (event: IpcMainInvokeEvent, channel: string) => void;
  validateIpcSender: (event: IpcMainEvent) => boolean;
  getDatabase: () => NodeSqliteDB;
  secureSecrets: SecureSecretStore;
  getMainWindow: () => BrowserWindow | null;
  getAppVersion: () => string;
  isRadioConnected: () => boolean;
}

function readBoolSetting(db: NodeSqliteDB, key: string, fallback: boolean): boolean {
  const row = db
    .prepareOnce('SELECT value FROM app_settings WHERE key = ?')
    .get<{ value: string }>(key);
  if (!row) return fallback;
  return row.value === 'true' || row.value === '1';
}

function readPortSetting(db: NodeSqliteDB): number {
  const row = db
    .prepareOnce('SELECT value FROM app_settings WHERE key = ?')
    .get<{ value: string }>(HOBBYIST_SETTING_KEYS.localApiPort);
  return clampTcpPort(row?.value ?? LOCAL_API_DEFAULT_PORT, LOCAL_API_DEFAULT_PORT);
}

function writeBoolSetting(db: NodeSqliteDB, key: string, value: boolean): void {
  db.prepareOnce('INSERT OR REPLACE INTO app_settings(key, value) VALUES (?, ?)').run(
    key,
    value ? 'true' : 'false',
  );
}

function parseStoredCredentials(raw: string | null): LocalApiStoredCredentials | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    // catch-no-log-ok malformed credentials JSON in secure store
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const o = parsed as Record<string, unknown>;
  if (typeof o.userId !== 'string' || typeof o.password !== 'string') return null;
  const userId = o.userId.trim();
  if (!userId || !o.password) return null;
  // Legacy saves could store a colon; HTTP Basic cannot use those user ids.
  if (userId.includes(':')) return null;
  return { userId, password: o.password };
}

function validateCredentialsInput(creds: unknown): asserts creds is LocalApiCredentialsInput {
  if (!creds || typeof creds !== 'object') throw new Error('localApi:setCredentials: invalid body');
  const c = creds as Record<string, unknown>;
  if (typeof c.userId !== 'string' || typeof c.password !== 'string') {
    throw new Error('localApi:setCredentials: invalid body');
  }
  const userId = c.userId.trim();
  if (!userId || userId.length > LOCAL_API_USER_ID_MAX) {
    throw new Error('localApi:setCredentials: invalid userId');
  }
  // HTTP Basic splits `userid:password` at the first colon, so such an id could never log in.
  if (userId.includes(':')) {
    throw new Error('localApi:setCredentials: userId must not contain a colon');
  }
  if (
    !c.password ||
    c.password.length < LOCAL_API_PASSWORD_MIN_LENGTH ||
    c.password.length > LOCAL_API_PASSWORD_MAX
  ) {
    throw new Error('localApi:setCredentials: invalid password');
  }
}

export function registerLocalApiIpcHandlers(deps: LocalApiIpcDeps): () => void {
  let serverHandle: LocalApiServerHandle | null = null;
  let listenPort = LOCAL_API_DEFAULT_PORT;
  let authEnabled = false;
  let enabled = false;
  let disposed = false;
  let credentials: LocalApiStoredCredentials | null = null;
  let credentialsConfigured = false;
  /** Focused tab identity reported by the renderer; reads return nothing until it arrives. */
  let focus: LocalApiFocus | null = null;
  /** Identity directory reported by the renderer for `/identities` and explicit targeting. */
  let identities: LocalApiIdentityDescriptor[] = [];
  /** Serialize enable/disable/restart so a disable always wins over an in-flight start. */
  let lifecycleChain: Promise<void> = Promise.resolve();

  const pendingSends = new Map<
    string,
    { resolve: (r: LocalApiSendResult) => void; timer: NodeJS.Timeout }
  >();

  const runLifecycle = (op: () => Promise<void>): Promise<void> => {
    const next = lifecycleChain.then(op, op);
    lifecycleChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };

  /**
   * Refresh auth/port/credentials from disk. When `syncEnabled` is true (boot / explicit
   * rehydrate only), also adopt persisted `localApiEnabled`. Status/listen polls must leave
   * the in-memory enable intent alone so a concurrent start is not cancelled mid-flight.
   */
  const loadSettings = async (opts?: { syncEnabled?: boolean }): Promise<void> => {
    const db = deps.getDatabase();
    if (opts?.syncEnabled) {
      enabled = readBoolSetting(db, HOBBYIST_SETTING_KEYS.localApiEnabled, false);
    }
    authEnabled = readBoolSetting(db, HOBBYIST_SETTING_KEYS.localApiAuthEnabled, false);
    listenPort = readPortSetting(db);
    const raw = await deps.secureSecrets.get(LOCAL_API_SECRET_KEY);
    credentials = parseStoredCredentials(raw);
    if (!credentials && raw) {
      // Drop unusable blobs (malformed JSON or colon-bearing userId from older builds).
      deps.secureSecrets.remove(LOCAL_API_SECRET_KEY);
    }
    credentialsConfigured = credentials != null;
  };

  const statusSnapshot = (): LocalApiStatus => ({
    enabled,
    authEnabled,
    credentialsConfigured,
    listening: serverHandle != null,
    host: LOCAL_API_BIND_HOST,
    port: listenPort,
    userId: credentials?.userId ?? null,
  });

  const listenInfoSnapshot = (): LocalApiListenInfo => ({
    host: LOCAL_API_BIND_HOST,
    port: listenPort,
    enabled,
    authEnabled,
    credentialsConfigured,
    userId: credentials?.userId ?? null,
  });

  const stopServer = async (): Promise<void> => {
    if (!serverHandle) return;
    const handle = serverHandle;
    serverHandle = null;
    await handle.stop();
  };

  const emitStatus = (): void => {
    const main = deps.getMainWindow();
    if (!main || main.isDestroyed() || main.webContents.isDestroyed()) return;
    main.webContents.send(LOCAL_API_BRIDGE_CHANNELS.status, statusSnapshot());
  };

  const startServer = async (): Promise<void> => {
    if (disposed) return;
    if (authEnabled && (!credentialsConfigured || !credentials)) {
      throw new Error('localApi: credentials required before listen');
    }
    await stopServer();
    if (disposed || !enabled) return;
    const factory = createLocalApiServer({
      port: listenPort,
      authEnabled,
      credentials: authEnabled ? credentials : null,
      appVersion: deps.getAppVersion(),
      isRadioConnected: deps.isRadioConnected,
      getFocus: () => focus,
      getIdentities: () => identities,
      getNodes: (target) => readLocalApiNodes(deps.getDatabase(), target),
      getMessages: (target, query) => readLocalApiMessagesPage(deps.getDatabase(), target, query),
      requestSend: async (body: LocalApiSendBody) => {
        const main = deps.getMainWindow();
        if (!main || main.isDestroyed() || main.webContents.isDestroyed()) {
          return { ok: false, error: 'no_renderer' };
        }
        const id = randomUUID();
        return await new Promise<LocalApiSendResult>((resolve) => {
          const timer = setTimeout(() => {
            pendingSends.delete(id);
            resolve({ ok: false, error: 'send_failed' });
          }, SEND_BRIDGE_TIMEOUT_MS);
          pendingSends.set(id, { resolve, timer });
          main.webContents.send(LOCAL_API_BRIDGE_CHANNELS.sendRequest, { id, body });
        });
      },
    });
    const handle = await factory.start();
    // Disable or before-quit dispose may have won while factory.start() was pending — drop listener.
    if (disposed || !enabled) {
      await handle.stop();
      return;
    }
    serverHandle = handle;
  };

  /**
   * Persist `localApiEnabled` to match the final listener: a start that fails (port in use)
   * leaves the API off, saved as off, and throws so setEnabled does not resolve as success.
   */
  const applyEnabledState = async (): Promise<void> => {
    if (disposed) {
      await stopServer();
      return;
    }
    const db = deps.getDatabase();
    if (!enabled) {
      writeBoolSetting(db, HOBBYIST_SETTING_KEYS.localApiEnabled, false);
      await stopServer();
      return;
    }
    try {
      await startServer();
    } catch (e: unknown) {
      if (disposed) return;
      enabled = false;
      writeBoolSetting(db, HOBBYIST_SETTING_KEYS.localApiEnabled, false);
      if ((e as NodeJS.ErrnoException | null)?.code === 'EADDRINUSE') {
        throw new Error(`localApi: port ${String(listenPort)} is in use`);
      }
      throw e;
    }
    if (disposed) {
      await stopServer();
      return;
    }
    if (!enabled) {
      // A disable won during start — leave off and do not claim success for enable.
      writeBoolSetting(db, HOBBYIST_SETTING_KEYS.localApiEnabled, false);
      await stopServer();
      return;
    }
    if (!serverHandle) {
      enabled = false;
      writeBoolSetting(db, HOBBYIST_SETTING_KEYS.localApiEnabled, false);
      throw new Error('localApi: failed to start listener');
    }
    writeBoolSetting(db, HOBBYIST_SETTING_KEYS.localApiEnabled, true);
  };

  deps.ipcMain.on(
    'localApi:bridgeSendResponse',
    (event: IpcMainEvent, id: unknown, result: unknown) => {
      if (!deps.validateIpcSender(event)) return;
      if (typeof id !== 'string') return;
      const pending = pendingSends.get(id);
      if (!pending) return;
      clearTimeout(pending.timer);
      pendingSends.delete(id);
      const parsed: LocalApiSendResult =
        result && typeof result === 'object' && 'ok' in result && (result as { ok: boolean }).ok
          ? { ok: true, messageId: (result as { messageId?: string }).messageId }
          : {
              ok: false,
              error:
                (result as { error?: LocalApiSendResult extends { ok: false } ? string : never })
                  ?.error === 'disconnected'
                  ? 'disconnected'
                  : 'send_failed',
            };
      pending.resolve(parsed);
    },
  );

  deps.ipcMain.on('localApi:bridgeFocus', (event: IpcMainEvent, payload: unknown) => {
    if (!deps.validateIpcSender(event)) return;
    focus = parseLocalApiFocus(payload);
  });

  deps.ipcMain.on('localApi:bridgeIdentities', (event: IpcMainEvent, payload: unknown) => {
    if (!deps.validateIpcSender(event)) return;
    const parsed = parseLocalApiIdentities(payload);
    identities = parsed ?? [];
  });

  deps.ipcMain.on('localApi:bridgePublishEvents', (event: IpcMainEvent, payload: unknown) => {
    if (!deps.validateIpcSender(event)) return;
    const handle = serverHandle;
    if (!handle) return;
    if (!Array.isArray(payload) || payload.length === 0) return;
    const batch =
      payload.length > LOCAL_API_MAX_EVENTS_PER_BATCH
        ? payload.slice(0, LOCAL_API_MAX_EVENTS_PER_BATCH)
        : payload;
    const extraDropped = payload.length - batch.length;
    const { events, dropped } = sanitizeLocalApiRendererEventsBatch(batch);
    for (let i = 0; i < dropped + extraDropped; i += 1) handle.noteDroppedEvent();
    for (const clean of events) handle.publishEvent(clean);
  });

  deps.ipcMain.handle('localApi:getStatus', async (event) => {
    deps.assertIpcSender(event, LOCAL_API_IPC.getStatus);
    await loadSettings();
    return statusSnapshot();
  });

  deps.ipcMain.handle('localApi:getListenInfo', async (event) => {
    deps.assertIpcSender(event, LOCAL_API_IPC.getListenInfo);
    await loadSettings();
    return listenInfoSnapshot();
  });

  deps.ipcMain.handle('localApi:setEnabled', async (event, nextEnabled: unknown) => {
    deps.assertIpcSender(event, LOCAL_API_IPC.setEnabled);
    if (typeof nextEnabled !== 'boolean') {
      throw new Error('localApi:setEnabled: expected boolean');
    }
    await loadSettings();
    if (nextEnabled && authEnabled && !credentialsConfigured) {
      throw new Error('localApi:setEnabled: credentials required');
    }
    enabled = nextEnabled;
    listenPort = readPortSetting(deps.getDatabase());
    try {
      await runLifecycle(applyEnabledState);
      const snap = statusSnapshot();
      if (nextEnabled && enabled && !snap.listening) {
        throw new Error('localApi: failed to start listener');
      }
      return snap;
    } finally {
      emitStatus();
    }
  });

  deps.ipcMain.handle('localApi:setAuthEnabled', async (event, nextAuth: unknown) => {
    deps.assertIpcSender(event, LOCAL_API_IPC.setAuthEnabled);
    if (typeof nextAuth !== 'boolean') {
      throw new Error('localApi:setAuthEnabled: expected boolean');
    }
    await loadSettings();
    if (nextAuth && enabled && !credentialsConfigured) {
      throw new Error('localApi:setAuthEnabled: credentials required while listening');
    }
    authEnabled = nextAuth;
    writeBoolSetting(deps.getDatabase(), HOBBYIST_SETTING_KEYS.localApiAuthEnabled, authEnabled);
    try {
      if (enabled) await runLifecycle(applyEnabledState);
      return statusSnapshot();
    } finally {
      emitStatus();
    }
  });

  deps.ipcMain.handle('localApi:setCredentials', async (event, creds: unknown) => {
    deps.assertIpcSender(event, LOCAL_API_IPC.setCredentials);
    validateCredentialsInput(creds);
    await deps.secureSecrets.set(
      LOCAL_API_SECRET_KEY,
      JSON.stringify({ userId: creds.userId.trim(), password: creds.password }),
      true,
    );
    await loadSettings();
    try {
      if (enabled) await runLifecycle(applyEnabledState);
      return statusSnapshot();
    } finally {
      emitStatus();
    }
  });

  deps.ipcMain.handle('localApi:forgetCredentials', async (event) => {
    deps.assertIpcSender(event, LOCAL_API_IPC.forgetCredentials);
    deps.secureSecrets.remove(LOCAL_API_SECRET_KEY);
    await loadSettings();
    try {
      if (enabled && authEnabled) {
        // Auth on without credentials cannot stay listening.
        enabled = false;
        await runLifecycle(applyEnabledState);
      } else if (enabled) {
        await runLifecycle(applyEnabledState);
      }
      return statusSnapshot();
    } finally {
      emitStatus();
    }
  });

  void loadSettings({ syncEnabled: true }).then(() => {
    if (disposed) return;
    if (enabled && (!authEnabled || credentialsConfigured)) {
      void runLifecycle(async () => {
        if (disposed || !enabled) return;
        await startServer();
        if (disposed) {
          await stopServer();
          return;
        }
        if (!enabled || !serverHandle) {
          enabled = false;
          writeBoolSetting(deps.getDatabase(), HOBBYIST_SETTING_KEYS.localApiEnabled, false);
          await stopServer();
          return;
        }
        writeBoolSetting(deps.getDatabase(), HOBBYIST_SETTING_KEYS.localApiEnabled, true);
      })
        .then(() => {
          if (!disposed) emitStatus();
        })
        .catch((e: unknown) => {
          console.error(
            'mcL1521 [localApi] autostart failed ' +
              sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
          );
          if (!disposed) emitStatus();
        });
    } else if (enabled && authEnabled && !credentialsConfigured) {
      // Auth required but no usable credentials — leave off until the operator saves some.
      enabled = false;
      writeBoolSetting(deps.getDatabase(), HOBBYIST_SETTING_KEYS.localApiEnabled, false);
    }
  });

  return () => {
    disposed = true;
    enabled = false;
    void runLifecycle(stopServer);
    for (const [id, pending] of pendingSends) {
      clearTimeout(pending.timer);
      pending.resolve({ ok: false, error: 'send_failed' });
      pendingSends.delete(id);
    }
  };
}
