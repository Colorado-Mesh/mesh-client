// @vitest-environment node
import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';

import { formatHostForUrl, parseConnectHostPort } from '../shared/connectHost';
import { isValidHttpHostname } from './httpHostValidation';

const INDEX_SOURCE = readFileSync(join(__dirname, 'index.ts'), 'utf-8');
const UPDATER_SOURCE = readFileSync(join(__dirname, 'updater.ts'), 'utf-8');
const SUPPORT_BUNDLE_SOURCE = readFileSync(join(__dirname, 'support-bundle.ts'), 'utf-8');
const TAK_IPC_SOURCE = readFileSync(join(__dirname, 'ipc/tak-handlers.ts'), 'utf-8');
const GPS_IPC_SOURCE = readFileSync(join(__dirname, 'ipc/gps-handlers.ts'), 'utf-8');
const TCP_BRIDGE_SOURCE = readFileSync(join(__dirname, 'ipc/tcp-bridge.ts'), 'utf-8');
const HTTP_BRIDGE_SOURCE = readFileSync(join(__dirname, 'http-bridge.ts'), 'utf-8');
const GATT_PAIRING_IPC_SOURCE = readFileSync(
  join(__dirname, 'ipc/gatt-pairing-handlers.ts'),
  'utf-8',
);
const SERVICE_ANNOUNCEMENT_IPC_SOURCE = readFileSync(
  join(__dirname, 'ipc/service-announcement-handlers.ts'),
  'utf-8',
);

function ipcHandlerBody(channel: string, span = 400): string {
  for (const src of [
    INDEX_SOURCE,
    GATT_PAIRING_IPC_SOURCE,
    TCP_BRIDGE_SOURCE,
    TAK_IPC_SOURCE,
    GPS_IPC_SOURCE,
    readFileSync(join(__dirname, 'ipc/ai-handlers.ts'), 'utf8'),
    readFileSync(join(__dirname, 'identityHydrationSnapshot.ts'), 'utf8'),
  ]) {
    const markers = [
      `ipcMain.handle('${channel}'`,
      `ipcMain.handle(\n  '${channel}'`,
      `ipcMain.handle(\n    '${channel}'`,
    ];
    const idx = Math.max(...markers.map((marker) => src.indexOf(marker)));
    if (idx >= 0) return src.slice(idx, idx + span);
  }
  return '';
}

// ─── http:preflight / http:connect hostname validation ──────────────

describe('validateHttpHost (source contract)', () => {
  it('uses isValidHttpHostname from httpHostValidation', () => {
    expect(INDEX_SOURCE).toContain("import { isValidHttpHostname } from './httpHostValidation'");
    expect(INDEX_SOURCE).toContain('isValidHttpHostname(bareHost)');
  });

  it('calls validateHttpHost in http:preflight handler', () => {
    // Ensure both handlers use the shared helper rather than ad-hoc length checks
    const preflightIdx = INDEX_SOURCE.indexOf("ipcMain.handle('http:preflight'");
    const connectIdx = INDEX_SOURCE.indexOf("ipcMain.handle('http:connect'");
    expect(preflightIdx).toBeGreaterThan(-1);
    expect(connectIdx).toBeGreaterThan(-1);

    // Extract the handler body up to the next ipcMain.handle boundary
    const preflightBody = INDEX_SOURCE.slice(preflightIdx, preflightIdx + 300);
    const connectBody = INDEX_SOURCE.slice(connectIdx, connectIdx + 300);

    expect(preflightBody).toContain('validateHttpHost(');
    expect(connectBody).toContain('validateHttpHost(');
  });

  it('rejects whitespace in hostnames via isValidHttpHostname', () => {
    expect(isValidHttpHostname('example.com')).toBe(true);
    expect(isValidHttpHostname('my-router.local')).toBe(true);
    expect(isValidHttpHostname('192.168.1.1')).toBe(true);
    expect(isValidHttpHostname('a')).toBe(true);
    expect(isValidHttpHostname('sub.domain.example.org')).toBe(true);
    expect(isValidHttpHostname('host with spaces')).toBe(false);
    expect(isValidHttpHostname('-leading-hyphen.com')).toBe(false);
    expect(isValidHttpHostname('trailing-hyphen-.com')).toBe(false);
    expect(isValidHttpHostname('')).toBe(false);
    expect(isValidHttpHostname('has..double.dot')).toBe(false);
  });

  it('accepts IPv6 bare and bracketed hosts', () => {
    expect(isValidHttpHostname('::1')).toBe(true);
    expect(isValidHttpHostname('[::1]')).toBe(true);
    expect(isValidHttpHostname('fd00::1')).toBe(true);
  });

  it('normalizes via normalizeValidatedHttpAuthority and strips a trailing port via parseConnectHostPort before calling isValidHttpHostname', () => {
    // http:preflight/http:connect are called with an authority string that always
    // has a port appended (connection.ts: formatHostForUrl(host, port)), even for
    // a bare IP with no port typed. normalizeValidatedHttpAuthority rejects
    // authority/userinfo/path injections before stripping the port.
    const bodyIdx = INDEX_SOURCE.indexOf('function validateHttpHost(');
    expect(bodyIdx).toBeGreaterThan(-1);
    const body = INDEX_SOURCE.slice(bodyIdx, bodyIdx + 500);
    expect(body).toContain('normalizeValidatedHttpAuthority(host)');
    expect(body).toContain('parseConnectHostPort(normalized, 0).host');
  });

  it('regression: recovers a validatable host from formatHostForUrl output (connection.ts http case)', () => {
    const urlHost = formatHostForUrl('192.168.1.50', 80);
    expect(urlHost).toBe('192.168.1.50:80');

    // Without the fix, validateHttpHost would call isValidHttpHostname directly
    // on this authority string, which fails.
    expect(isValidHttpHostname(urlHost)).toBe(false);

    // The fix strips the port first, recovering a validatable bare host.
    expect(isValidHttpHostname(parseConnectHostPort(urlHost, 0).host)).toBe(true);
  });

  it('regression: IPv6 authority from formatHostForUrl also validates after stripping the port', () => {
    const urlHost = formatHostForUrl('fd00::1', 4403);
    expect(urlHost).toBe('[fd00::1]:4403');
    expect(isValidHttpHostname(urlHost)).toBe(false);
    expect(isValidHttpHostname(parseConnectHostPort(urlHost, 0).host)).toBe(true);
  });

  it('still validates a bare host with no port, as used by meshcore:tcp-connect', () => {
    expect(parseConnectHostPort('fd00::1', 0).host).toBe('fd00::1');
    expect(isValidHttpHostname(parseConnectHostPort('fd00::1', 0).host)).toBe(true);
  });
});

// ─── shared TCP bridge write / connect contracts ────────────────────

describe('tcp-bridge write and connect (source contract)', () => {
  it('validates individual byte elements in addition to array length', () => {
    const writeIdx = TCP_BRIDGE_SOURCE.indexOf('const write = ');
    expect(writeIdx).toBeGreaterThan(-1);
    const handlerBody = TCP_BRIDGE_SOURCE.slice(writeIdx, writeIdx + 800);
    expect(handlerBody).toContain('Number.isInteger(b)');
    expect(handlerBody).toContain('b >= 0');
    expect(handlerBody).toContain('b <= 255');
  });

  it('defines a 256 KB cap on tcp-write payloads', () => {
    expect(TCP_BRIDGE_SOURCE).toContain('export const TCP_BRIDGE_WRITE_MAX_BYTES = 256 * 1024');
  });

  it('rejects connect when port is out of range', () => {
    const connectIdx = TCP_BRIDGE_SOURCE.indexOf('const connect = ');
    expect(connectIdx).toBeGreaterThan(-1);
    const handlerBody = TCP_BRIDGE_SOURCE.slice(connectIdx, connectIdx + 500);
    expect(handlerBody).toContain('p < 1');
    expect(handlerBody).toContain('p > 65535');
  });

  it('destroys prior socket before opening a new tcp connection', () => {
    const connectIdx = TCP_BRIDGE_SOURCE.indexOf('const connect = ');
    expect(connectIdx).toBeGreaterThan(-1);
    const handlerBody = TCP_BRIDGE_SOURCE.slice(connectIdx, connectIdx + 1400);
    // Null the active ref before destroy so the superseded close does not emit
    // tcp-disconnected against a healthy replacement (#792).
    expect(handlerBody).toMatch(
      /const prev = activeSocket;\s*activeSocket = null;\s*clearLiveSessionMeter\(protocol\);\s*prev\.destroy\(\)/,
    );
  });

  it('emits tcp-disconnected only for the active socket (PR #792)', () => {
    const closeIdx = TCP_BRIDGE_SOURCE.indexOf("socket.on('close'");
    expect(closeIdx).toBeGreaterThan(-1);
    const closeBody = TCP_BRIDGE_SOURCE.slice(closeIdx, closeIdx + 1600);
    expect(closeBody).toContain('if (activeSocket === socket)');
    expect(closeBody).toContain('getMainWindow()?.webContents.send(disconnectedChannel)');
    expect(closeBody).toContain('readableEnded');
    expect(closeBody).toContain('writableEnded');
    expect(closeBody).toContain('remoteAddress');
    const guardIdx = closeBody.indexOf('if (activeSocket === socket)');
    const emitIdx = closeBody.indexOf('getMainWindow()?.webContents.send(disconnectedChannel)');
    expect(guardIdx).toBeGreaterThan(-1);
    expect(emitIdx).toBeGreaterThan(guardIdx);
  });

  it('nulls activeSocket before destroy on disconnect (PR #792)', () => {
    const disconnectIdx = TCP_BRIDGE_SOURCE.indexOf('const disconnect = ');
    expect(disconnectIdx).toBeGreaterThan(-1);
    const handlerBody = TCP_BRIDGE_SOURCE.slice(disconnectIdx, disconnectIdx + 500);
    expect(handlerBody).toMatch(
      /const prev = activeSocket;\s*activeSocket = null;\s*clearLiveSessionMeter\(protocol\);\s*prev\.destroy\(\)/,
    );
  });

  it('does not null activeSocket in the error handler (error-before-close race)', () => {
    const errorIdx = TCP_BRIDGE_SOURCE.indexOf("socket.on('error'");
    const closeIdx = TCP_BRIDGE_SOURCE.indexOf("socket.on('close'");
    expect(errorIdx).toBeGreaterThan(closeIdx);
    const errorBody = TCP_BRIDGE_SOURCE.slice(errorIdx, errorIdx + 500);
    expect(errorBody).not.toMatch(/activeSocket\s*=\s*null/);
    expect(errorBody).toContain('Do not null the active socket');
  });
});

// ─── Main-owned secure-secret IPC contract ───────────────────

describe('secure-secret IPC contract (source contract)', () => {
  it('removes generic safeStorage encrypt/decrypt IPC', () => {
    expect(INDEX_SOURCE).not.toContain("ipcMain.handle('storage:encrypt'");
    expect(INDEX_SOURCE).not.toContain("ipcMain.handle('storage:decrypt'");
    expect(INDEX_SOURCE).not.toContain("ipcMain.handle('storage:isAvailable'");
  });

  it.each([
    'secureSecrets:status',
    'secureSecrets:list',
    'secureSecrets:getAll',
    'secureSecrets:get',
    'secureSecrets:set',
    'secureSecrets:remove',
    'secureSecrets:migrateLegacyIdentityCiphertext',
    'secureSecrets:migrateLegacyBackupCiphertext',
  ] as const)('%s is registered through the main-owned service', (channel) => {
    const body = ipcHandlerBody(channel, 500);
    expect(body.length).toBeGreaterThan(0);
    expect(body).toContain(`assertIpcSender(event, '${channel}')`);
    expect(body).toContain('secureSecretIpcRateLimit.checkOrThrow()');
  });
});

// ─── gatt:pair / gatt:unpair / gatt:pair-state (Windows WinRT + Linux BlueZ) ───

describe('GATT pairing IPC (source contract)', () => {
  const pairingChannels = ['gatt:pair-state', 'gatt:pair', 'gatt:pair-pin', 'gatt:unpair'] as const;

  it('registers GATT pairing handlers from index', () => {
    expect(INDEX_SOURCE).toContain('registerGattPairingIpcHandlers({');
  });

  it('no longer registers legacy Chromium / BlueZ D-Bus bluetooth-* IPC', () => {
    expect(INDEX_SOURCE).not.toContain('registerLinuxBluetoothIpcHandlers');
    expect(INDEX_SOURCE).not.toContain("'bluetooth-provide-pin'");
    expect(INDEX_SOURCE).not.toContain("'bluetooth-cancel-pairing'");
    expect(INDEX_SOURCE).not.toContain("'ble-reset-pairing-retry-count'");
    expect(INDEX_SOURCE).not.toContain('setBluetoothPairingHandler');
  });

  it.each(pairingChannels)('%s calls assertIpcSender', (channel) => {
    const handlerIdx = GATT_PAIRING_IPC_SOURCE.indexOf(`ipcMain.handle('${channel}'`);
    expect(handlerIdx).toBeGreaterThan(-1);
    const handlerBody = GATT_PAIRING_IPC_SOURCE.slice(handlerIdx, handlerIdx + 300);
    expect(handlerBody).toContain(`assertIpcSender(event, '${channel}')`);
  });

  it('allows Windows and Linux and never logs the PIN', () => {
    expect(GATT_PAIRING_IPC_SOURCE).toContain("current !== 'win32' && current !== 'linux'");
    expect(GATT_PAIRING_IPC_SOURCE).toContain('PAIRING_PIN_RE');
    const pairIdx = GATT_PAIRING_IPC_SOURCE.indexOf("ipcMain.handle('gatt:pair'");
    const body = GATT_PAIRING_IPC_SOURCE.slice(pairIdx, pairIdx + 900);
    expect(body).not.toMatch(/console\.\w+\([^)]*\bpin\b/);
  });

  it('meshtastic:xmodemPickUpload uses a bounded descriptor read', () => {
    expect(INDEX_SOURCE).toContain('MESHTASTIC_XMODEM_UPLOAD_MAX_BYTES');
    const handlerIdx = INDEX_SOURCE.indexOf("ipcMain.handle('meshtastic:xmodemPickUpload'");
    expect(handlerIdx).toBeGreaterThan(-1);
    const body = INDEX_SOURCE.slice(handlerIdx, handlerIdx + 900);
    expect(body).toContain('MESHTASTIC_XMODEM_UPLOAD_MAX_BYTES');
    expect(body).toContain('readFileUpTo(filePath, MESHTASTIC_XMODEM_UPLOAD_MAX_BYTES)');
    expect(body).toContain("err.message === 'File too large'");
    expect(body).not.toContain('fs.promises.readFile(filePath)');
  });

  it('meshtastic:xmodemSaveDownload rejects payloads over the upload cap', () => {
    const handlerIdx = INDEX_SOURCE.indexOf("ipcMain.handle('meshtastic:xmodemSaveDownload'");
    expect(handlerIdx).toBeGreaterThan(-1);
    const body = INDEX_SOURCE.slice(handlerIdx, handlerIdx + 1600);
    const sizeIdx = body.indexOf('data.byteLength > MESHTASTIC_XMODEM_UPLOAD_MAX_BYTES');
    const dialogIdx = body.indexOf('dialog.showSaveDialog');
    expect(sizeIdx).toBeGreaterThan(-1);
    expect(dialogIdx).toBeGreaterThan(sizeIdx);
    expect(body.slice(sizeIdx, dialogIdx)).toContain('throw new Error(');
  });

  it('chat:outbox:remove rejects when the database is unavailable or deletion fails', () => {
    const handlerIdx = INDEX_SOURCE.indexOf("ipcMain.handle('chat:outbox:remove'");
    expect(handlerIdx).toBeGreaterThan(-1);
    const body = INDEX_SOURCE.slice(handlerIdx, handlerIdx + 900);
    expect(body).toContain('if (!db) {');
    expect(body).toContain("throw new Error('chat:outbox:remove: database unavailable')");
    expect(body).toMatch(/finishDbIpcHandler\('chat:outbox:remove', err\);\s*\n\s*throw err;/);
  });

  it('chat:outbox:add rejects an invalid identity id instead of storing it as legacy', () => {
    const handlerIdx = INDEX_SOURCE.indexOf("ipcMain.handle('chat:outbox:add'");
    expect(handlerIdx).toBeGreaterThan(-1);
    const body = INDEX_SOURCE.slice(handlerIdx, handlerIdx + 1800);
    expect(body).toContain('outboxIdentityIdForInsert(e.identityId)');
    expect(body).not.toContain('e.identityId.length <= 128');
  });
});

// ─── BrowserWindow security settings ────────────────────────────────

describe('BrowserWindow webPreferences (source contract)', () => {
  it('disables nodeIntegration', () => {
    expect(INDEX_SOURCE).toContain('nodeIntegration: false');
  });

  it('enables contextIsolation', () => {
    expect(INDEX_SOURCE).toContain('contextIsolation: true');
  });

  it('disables webviewTag', () => {
    expect(INDEX_SOURCE).toContain('webviewTag: false');
  });

  it('documents why experimentalFeatures is enabled', () => {
    // Must have an explanatory comment alongside the flag
    const flagIdx = INDEX_SOURCE.indexOf('experimentalFeatures: true');
    expect(flagIdx).toBeGreaterThan(-1);
    // A security note comment should appear nearby (within 400 chars before the flag)
    const surrounding = INDEX_SOURCE.slice(Math.max(0, flagIdx - 400), flagIdx);
    expect(surrounding).toContain('Security note:');
  });
});

// ─── Permission handler whitelist ───────────────────────────────────

describe('session permission whitelist (source contract)', () => {
  it('grants serial, geolocation, media and notifications via setPermissionCheckHandler', () => {
    // Search for the actual session method call, not a comment mention of the name
    const checkIdx = INDEX_SOURCE.indexOf('.setPermissionCheckHandler(');
    expect(checkIdx).toBeGreaterThan(-1);
    const body = INDEX_SOURCE.slice(
      checkIdx,
      INDEX_SOURCE.indexOf('// Grant geolocation', checkIdx),
    );
    // Ensure the allowlist is serial + geolocation + media, not a wildcard
    expect(body).toContain("permission === 'serial'");
    expect(body).toContain("permission === 'geolocation'");
    expect(body).toContain("permission === 'media'");
    // Renderer Notification.permission reads this handler; without it chat/node/ops/MECP
    // desktop notifications report `denied` and never show.
    expect(body).toContain("permission === 'notifications'");
    expect(body).toContain('isAllowedRendererPermission');
    expect(body).toContain('sameRendererContents(requestingContents)');
    expect(body).toContain('rendererContentsAvailable()');
    expect(body).toContain('trusted &&');
    expect(body).not.toContain('return true'); // Must be conditional, not blanket true
  });

  it('never dereferences the destructible window from a session handler (#1641)', () => {
    const checkIdx = INDEX_SOURCE.indexOf('const permissionLog = new PermissionDecisionLogger();');
    const body = INDEX_SOURCE.slice(
      checkIdx,
      INDEX_SOURCE.indexOf('if (!hasInstalledOsmReferrerHook', checkIdx),
    );
    expect(body).not.toContain('win.webContents');
    expect(body).not.toContain('mainWindow.webContents');
    expect(body).toContain('rendererContentsAvailable()');
    expect(INDEX_SOURCE).toContain(
      'const rendererContentsAvailable = (): boolean => !winContents.isDestroyed();',
    );
    expect(body).toContain('serialSession.setPermissionCheckHandler');
    expect(body).toContain('serialSession.setPermissionRequestHandler');
  });

  it('grants media via setPermissionRequestHandler for camera/audio', () => {
    const reqIdx = INDEX_SOURCE.indexOf('.setPermissionRequestHandler(');
    expect(reqIdx).toBeGreaterThan(-1);
    const body = INDEX_SOURCE.slice(
      reqIdx,
      INDEX_SOURCE.indexOf('// ─── Device permission', reqIdx),
    );
    expect(body).toContain("permission === 'geolocation'");
    expect(body).toContain("permission === 'media'");
    expect(body).toContain("permission === 'notifications'");
    expect(body).toContain('isAllowedRendererPermission');
    expect(body).toContain('sameRendererContents(requestingContents)');
    expect(body).toContain('trusted &&');
    expect(body).toContain('callback(false)');
    expect(body).not.toMatch(/callback\s*\(\s*true\s*\)/);
  });

  it('registers media:ensureMicrophoneAccess IPC handler', () => {
    expect(INDEX_SOURCE).toContain("ipcMain.handle('media:ensureMicrophoneAccess'");
    expect(INDEX_SOURCE).toContain('ensureMicrophoneAccess(');
  });

  it('registers media:ensureCameraAccess IPC handler', () => {
    expect(INDEX_SOURCE).toContain("ipcMain.handle('media:ensureCameraAccess'");
    expect(INDEX_SOURCE).toContain('ensureCameraAccess(');
  });
});

// ─── tcp-bridge hostname validation ─────────────────────────────────

describe('tcp-bridge hostname validation (source contract)', () => {
  it('calls validateHost in the shared connect handler', () => {
    const connectIdx = TCP_BRIDGE_SOURCE.indexOf('const connect = ');
    expect(connectIdx).toBeGreaterThan(-1);
    const handlerBody = TCP_BRIDGE_SOURCE.slice(connectIdx, connectIdx + 600);
    expect(handlerBody).toContain('validateHost(');
  });

  it('does not use a bare length-only host check in tcp-connect', () => {
    // The old pattern was: typeof host !== 'string' || host.length === 0 || host.length > MAX_TCP_HOST_LENGTH
    // It should now delegate entirely to validateHttpHost which applies isValidHttpHostname
    expect(INDEX_SOURCE).not.toContain('MAX_TCP_HOST_LENGTH');
    expect(TCP_BRIDGE_SOURCE).not.toContain('MAX_TCP_HOST_LENGTH');
  });

  it('normalizes bracketed IPv6 before net.Socket.connect', () => {
    const connectIdx = TCP_BRIDGE_SOURCE.indexOf('const connect = ');
    expect(connectIdx).toBeGreaterThan(-1);
    const handlerBody = TCP_BRIDGE_SOURCE.slice(connectIdx, connectIdx + 1400);
    expect(handlerBody).toContain('formatHostForSocket(');
  });

  it('enables TCP_NODELAY and keepalive on connect sockets', () => {
    expect(TCP_BRIDGE_SOURCE).toContain('TCP_BRIDGE_KEEPALIVE_INITIAL_DELAY_MS');
    const connectIdx = TCP_BRIDGE_SOURCE.indexOf('const connect = ');
    expect(connectIdx).toBeGreaterThan(-1);
    const connectBody = TCP_BRIDGE_SOURCE.slice(connectIdx, connectIdx + 1600);
    expect(connectBody).toContain('socket.setNoDelay(true)');
    expect(connectBody).toContain(
      'socket.setKeepAlive(true, TCP_BRIDGE_KEEPALIVE_INITIAL_DELAY_MS)',
    );
  });
});

describe('hostLink:getSessionMeter validation (source contract)', () => {
  it('rejects protocols other than meshtastic/meshcore', () => {
    const handlerIdx = INDEX_SOURCE.indexOf("ipcMain.handle('hostLink:getSessionMeter'");
    expect(handlerIdx).toBeGreaterThan(-1);
    const handlerBody = INDEX_SOURCE.slice(handlerIdx, handlerIdx + 400);
    expect(handlerBody).toContain("assertIpcSender(event, 'hostLink:getSessionMeter')");
    expect(handlerBody).toContain("protocol !== 'meshtastic'");
    expect(handlerBody).toContain("protocol !== 'meshcore'");
    expect(handlerBody).toContain("throw new Error('Invalid protocol')");
    expect(handlerBody).toContain('snapshotLiveSessionMeter(');
  });
});

describe('tcp-bridge protocol wiring (source contract)', () => {
  it('creates independent protocol bridges that resolve no-socket for missing writes', () => {
    expect(INDEX_SOURCE).toContain('loadTcpBridge');
    expect(INDEX_SOURCE).toContain('tcp-bridge.js');
    expect(INDEX_SOURCE).toContain('validateHost: validateHttpHost');
    expect(TCP_BRIDGE_SOURCE).toContain("protocol: 'meshcore'");
    expect(TCP_BRIDGE_SOURCE).toContain("protocol: 'meshtastic'");
    expect(TCP_BRIDGE_SOURCE).toContain("protocol: 'meshcom'");
    expect(TCP_BRIDGE_SOURCE.match(/writeMissing: 'no-socket'/g)).toHaveLength(3);
    expect(TCP_BRIDGE_SOURCE).not.toContain("writeMissing: 'reject'");
    expect(TCP_BRIDGE_SOURCE).toContain('let activeSocket: net.Socket | null = null;');
    expect(TCP_BRIDGE_SOURCE).toMatch(/ipcMain\.handle\('meshcore:tcp-connect'/);
    expect(TCP_BRIDGE_SOURCE).toMatch(/ipcMain\.handle\('meshtastic:tcp-connect'/);
  });

  it('destroys the socket on oversized tcp-data chunks without emitting', () => {
    const dataIdx = TCP_BRIDGE_SOURCE.indexOf("socket.on('data'");
    expect(dataIdx).toBeGreaterThan(-1);
    // Multi-arg console.warn (Semgrep unsafe-formatstring) lengthens this handler — keep a
    // wide window so destroy/return/send stay inside the slice under review.
    const dataBody = TCP_BRIDGE_SOURCE.slice(dataIdx, dataIdx + 1600);
    expect(dataBody).toContain('TCP_BRIDGE_DATA_MAX_BYTES');
    expect(dataBody).toContain('oversized chunk');
    expect(dataBody).toContain('socket.destroy()');
    const oversizeIdx = dataBody.indexOf('chunk.length > TCP_BRIDGE_DATA_MAX_BYTES');
    expect(oversizeIdx).toBeGreaterThan(-1);
    const destroyIdx = dataBody.indexOf('socket.destroy()', oversizeIdx);
    const emitIdx = dataBody.indexOf('getMainWindow()?.webContents.send(dataChannel', oversizeIdx);
    expect(destroyIdx).toBeGreaterThan(oversizeIdx);
    expect(emitIdx).toBeGreaterThan(destroyIdx);
    const returnAfterDestroy = dataBody.slice(destroyIdx, emitIdx);
    expect(returnAfterDestroy).toContain('return;');
  });
});

// ─── IPC sender validation (gps / tak) ──────────────────────────────

describe('GPS/TAK IPC sender validation (source contract)', () => {
  const takChannels = [
    'tak:start',
    'tak:stop',
    'tak:getStatus',
    'tak:getSettings',
    'tak:getConnectedClients',
    'tak:getContacts',
    'tak:generateDataPackage',
    'tak:regenerateCertificates',
    'tak:pushNodeUpdates',
    'tak:remoteStart',
    'tak:remoteStop',
    'tak:remoteGetStatus',
    'tak:remoteGetSettings',
    'tak:remoteGetCredentials',
    'tak:remoteImportCredentials',
    'tak:remoteEnroll',
    'tak:remoteClearCredentials',
    'tak:getStyleSettings',
    'tak:setStyleSettings',
    'tak:pushChatMessage',
    'tak:setChatChannels',
    'tak:retireChatRooms',
    'tak:pushDirectMessage',
    'tak:setDirectMessaging',
    'tak:dmStatus',
    'tak:setDirectPeers',
    'tak:setIncidentMarkers',
  ] as const;

  it.each(takChannels)('tak handler %s calls assertIpcSender', (channel) => {
    const handlerIdx = TAK_IPC_SOURCE.indexOf(`ipcMain.handle('${channel}'`);
    expect(handlerIdx).toBeGreaterThan(-1);
    const handlerBody = TAK_IPC_SOURCE.slice(handlerIdx, handlerIdx + 400);
    expect(handlerBody).toContain('assertIpcSender(event');
  });

  it('gps:getFix calls assertIpcSender', () => {
    const handlerIdx = GPS_IPC_SOURCE.indexOf("ipcMain.handle('gps:getFix'");
    expect(handlerIdx).toBeGreaterThan(-1);
    const handlerBody = GPS_IPC_SOURCE.slice(handlerIdx, handlerIdx + 300);
    expect(handlerBody).toContain("assertIpcSender(event, 'gps:getFix')");
  });
});

// ─── tak:start settings validation ──────────────────────────────────

describe('tak:start settings validation (source contract)', () => {
  it('defines validateTakSettings before the tak:start handler', () => {
    const validatorIdx = INDEX_SOURCE.indexOf('function validateTakSettings(');
    const handlerIdx = TAK_IPC_SOURCE.indexOf("ipcMain.handle('tak:start'");
    expect(validatorIdx).toBeGreaterThan(-1);
    expect(handlerIdx).toBeGreaterThan(-1);
    expect(INDEX_SOURCE).toContain('registerTakIpcHandlers');
  });

  it('calls validateTakSettings in the tak:start handler', () => {
    const handlerIdx = TAK_IPC_SOURCE.indexOf("ipcMain.handle('tak:start'");
    expect(handlerIdx).toBeGreaterThan(-1);
    const handlerBody = TAK_IPC_SOURCE.slice(handlerIdx, handlerIdx + 400);
    expect(handlerBody).toContain('validateTakSettings(');
  });

  it('calls validateTakRemoteSettings in the tak:remoteStart handler', () => {
    const handlerIdx = TAK_IPC_SOURCE.indexOf("ipcMain.handle('tak:remoteStart'");
    expect(handlerIdx).toBeGreaterThan(-1);
    const handlerBody = TAK_IPC_SOURCE.slice(handlerIdx, handlerIdx + 400);
    expect(handlerBody).toContain('validateTakRemoteSettings(');
  });

  it('validateTakSettings checks port range 1024-65535', () => {
    const fnIdx = INDEX_SOURCE.indexOf('function validateTakSettings(');
    expect(fnIdx).toBeGreaterThan(-1);
    const body = INDEX_SOURCE.slice(fnIdx, fnIdx + 600);
    expect(body).toContain('1024');
    expect(body).toContain('65535');
  });
});

// ─── Navigation / window-open security ──────────────────────────────

describe('MeshCore clear-by-channel validation (source contract)', () => {
  it('allows Rooms channel index -2 in safeMeshcoreChannelIndex', () => {
    const fnIdx = INDEX_SOURCE.indexOf('function safeMeshcoreChannelIndex');
    expect(fnIdx).toBeGreaterThan(-1);
    const body = INDEX_SOURCE.slice(fnIdx, fnIdx + 350);
    expect(body).toContain('n < -2');
    expect(body).not.toContain('n < -1');
    expect(body).toContain('Invalid MeshCore channel index');
  });

  it('db:clearMeshcoreMessagesByChannel uses safeMeshcoreChannelIndex', () => {
    const handlerIdx = INDEX_SOURCE.search(
      /ipcMain\.handle\(\s*'db:clearMeshcoreMessagesByChannel'/,
    );
    expect(handlerIdx).toBeGreaterThan(-1);
    const body = INDEX_SOURCE.slice(handlerIdx, handlerIdx + 500);
    expect(body).toContain('safeMeshcoreChannelIndex(channelIdx)');
    expect(body).toContain('safeMeshcoreRadioNodeId(radioNodeId)');
  });
});

describe('privileged IPC sender validation (source contract)', () => {
  const privilegedChannels = [
    'ai:getStatus',
    'ai:getHistory',
    'ai:setEnabled',
    'ai:probeOsAi',
    'ai:setConfig',
    'ai:testConfig',
    'ai:listEndpointModels',
    'ai:listLocalModels',
    'ai:installLocalModel',
    'ai:cancelLocalModel',
    'ai:removeLocalModel',
    'ai:selectLocalModel',
    'ai:ensureMlxHelper',
    'ai:summarize',
    'ai:cancel',

    'mqtt:connect',
    'mqtt:disconnect',
    'mqtt:publish',
    'mqtt:publishProxy',
    'mqtt:setBrokerRawInterest',
    'mqtt:publishMeshcore',
    'mqtt:publishMeshcorePacketLog',
    'mqtt:setMeshcoreObserver',
    'mqtt:getMeshcoreObserverState',
    'secureSecrets:status',
    'secureSecrets:list',
    'secureSecrets:getAll',
    'secureSecrets:get',
    'secureSecrets:set',
    'secureSecrets:remove',
    'secureSecrets:migrateLegacyIdentityCiphertext',
    'secureSecrets:migrateLegacyBackupCiphertext',
    'http:write',
    'http:disconnect',
    'hostLink:getSessionMeter',
    'gatt:connect',
    'gatt:disconnect',
    'gatt:release-ble-central',
    'gatt:clear-bond-recovery-exclusive',
    'notify:message',
    'chat:outbox:add',
    'chat:outbox:remove',
    'chat:fetchLinkPreview',
    'chat:readReticulumAttachmentAsDataUrl',
    'appSettings:get',
    'appSettings:set',
    'appSettings:remove',
    'app:rendererHeartbeat',
    'app:getRendererLiveness',
    'app:getProcessUptimeSec',
    'app:focusWindow',
    'app:requestAttention',
    'app:relaunch',
    'meshcore:openJsonFile',
    'db:saveNode',
    'db:saveNodes',
    'db:saveNodePath',
    'db:migrateMeshtasticNodeNum',
    'db:getNodes',
    'db:countNodes',
    'db:countNodeListRows',
    'db:getNodeById',
    'db:getNodesByIds',
    'db:getMessageChannels',
    'db:getNodeNote',
    'db:getMeshcoreMessages',
    'db:getMeshcoreMessagesForHydration',
    'db:getMeshtasticIdentityHydration',
    'db:getMeshcoreIdentityHydration',
    'db:listMeshtasticDmPeers',
    'db:listMeshcoreDmPeers',
    'db:searchMessages',
    'db:searchMeshcoreMessages',
    'db:getMeshcoreContacts',
    'db:getMeshcoreMessageChannels',
    'db:getMeshcoreContactCount',
    'db:getMeshcoreContactById',
    'db:getContactGroups',
    'db:getContactGroupMembers',
    'db:getPositionHistory',
    'db:getMeshcoreHopHistory',
    'db:getAllMeshcoreHopHistory',
    'db:getMeshcoreTraceHistory',
    'db:getAllMeshcorePathHistory',
    'db:getMeshcorePathHistory',
    'log:getPath',
    'log:getBackupLogSummary',
    'log:getRecentLines',
    'log:setLineInterest',
    'mqtt:getCachedNodes',
    'mqtt:getChannelNameToIndex',
    'mqtt:getClientId',
    'support:exportBundle',
  ] as const;

  it.each(privilegedChannels)('%s calls assertIpcSender or validateIpcSender', (channel) => {
    const handlerBody = ipcHandlerBody(channel);
    expect(handlerBody.length).toBeGreaterThan(0);
    expect(
      handlerBody.includes('assertIpcSender(event') ||
        handlerBody.includes('validateIpcSender(event)') ||
        handlerBody.includes('guard(event,'),
    ).toBe(true);
  });

  it.each([
    'meshcore:tcp-connect',
    'meshcore:tcp-write',
    'meshcore:tcp-disconnect',
    'meshcore:ws-connect',
    'meshcore:ws-write',
    'meshcore:ws-disconnect',
    'meshtastic:tcp-connect',
    'meshtastic:tcp-write',
    'meshtastic:tcp-disconnect',
  ] as const)('%s is registered from the shared TCP bridge with assertIpcSender', (channel) => {
    expect(TCP_BRIDGE_SOURCE).toContain(`ipcMain.handle('${channel}'`);
    expect(TCP_BRIDGE_SOURCE).toContain('assertIpcSender(event, connectChannel)');
    expect(TCP_BRIDGE_SOURCE).toContain('assertIpcSender(event, writeChannel)');
    expect(TCP_BRIDGE_SOURCE).toContain('assertIpcSender(event, disconnectChannel)');
  });

  it('meshcore WebSocket companion channels validate the IPC sender', () => {
    for (const channel of ['meshcore:ws-connect', 'meshcore:ws-write', 'meshcore:ws-disconnect']) {
      expect(TCP_BRIDGE_SOURCE).toContain(`ipcMain.handle('${channel}'`);
      expect(TCP_BRIDGE_SOURCE).toContain(`'${channel}'`);
    }
    expect(TCP_BRIDGE_SOURCE).toContain('deps.assertIpcSender(event,');
  });

  it.each(['device-connected', 'device-disconnected'] as const)(
    '%s validates the IPC sender',
    (channel) => {
      const handlerIdx = INDEX_SOURCE.indexOf(`ipcMain.on('${channel}'`);
      expect(handlerIdx).toBeGreaterThan(-1);
      const body = INDEX_SOURCE.slice(handlerIdx, handlerIdx + 300);
      expect(body).toContain('validateIpcSender(event)');
    },
  );

  it('every ipcMain.on channel in index.ts validates the IPC sender', () => {
    const channels = [...INDEX_SOURCE.matchAll(/ipcMain\.on\('([^']+)'/g)].map((m) => m[1]);
    expect(channels.length).toBeGreaterThan(0);
    const unguarded = channels.filter((channel) => {
      const idx = INDEX_SOURCE.indexOf(`ipcMain.on('${channel}'`);
      const body = INDEX_SOURCE.slice(idx, idx + 300);
      return !body.includes('validateIpcSender(event)') && !body.includes('assertIpcSender(event');
    });
    // `ipcMain.on` is fire-and-forget, so an unguarded handler lets any frame drive main
    // state (cancel pairing, resolve a device-selection callback) with no reply to inspect.
    expect(unguarded).toEqual([]);
  });

  it.each(['update:check', 'update:download', 'update:install', 'update:open-releases'] as const)(
    '%s calls assertIpcSender',
    (channel) => {
      const needle = `ipcMain.handle('${channel}'`;
      let from = 0;
      let found = 0;
      while (from < UPDATER_SOURCE.length) {
        const idx = UPDATER_SOURCE.indexOf(needle, from);
        if (idx < 0) break;
        found += 1;
        const body = UPDATER_SOURCE.slice(idx, idx + 250);
        expect(body).toContain(`assertIpcSender(event, '${channel}')`);
        from = idx + needle.length;
      }
      expect(found).toBeGreaterThan(0);
    },
  );

  it.each(['serviceAnnouncements:fetch', 'serviceAnnouncements:open-url'] as const)(
    '%s calls assertIpcSender',
    (channel) => {
      const idx = SERVICE_ANNOUNCEMENT_IPC_SOURCE.indexOf(`ipcMain.handle('${channel}'`);
      expect(idx).toBeGreaterThan(-1);
      const body = SERVICE_ANNOUNCEMENT_IPC_SOURCE.slice(idx, idx + 200);
      expect(body).toContain(`assertIpcSender(event, '${channel}')`);
    },
  );

  it('service announcement handlers register once at module scope, not per window', () => {
    const createWindowIdx = INDEX_SOURCE.indexOf('function createWindow()');
    const registerIdx = INDEX_SOURCE.indexOf('registerServiceAnnouncementIpcHandlers({ ipcMain })');
    expect(registerIdx).toBeGreaterThan(-1);
    expect(
      INDEX_SOURCE.match(/registerServiceAnnouncementIpcHandlers\(\{ ipcMain \}\)/g),
    ).toHaveLength(1);
    const createWindowEnd = INDEX_SOURCE.indexOf('\n}\n', createWindowIdx);
    expect(registerIdx < createWindowIdx || registerIdx > createWindowEnd).toBe(true);
  });

  it('http fromradio poll uses AbortSignal.timeout', () => {
    expect(HTTP_BRIDGE_SOURCE).toContain('HTTP_FETCH_TIMEOUT_MS');
    expect(HTTP_BRIDGE_SOURCE).toMatch(
      /fromradio\?all=false[\s\S]{0,400}AbortSignal\.timeout\(timeoutMs\)/,
    );
  });

  it('tcp-bridge connect uses a shared connect timeout', () => {
    expect(TCP_BRIDGE_SOURCE).toContain('TCP_BRIDGE_CONNECT_TIMEOUT_MS');
    expect(TCP_BRIDGE_SOURCE).toMatch(/\$\{connectChannel\}: connection timeout/);
  });

  it('validateMqttSettings rejects invalid broker hostnames', () => {
    const fnIdx = INDEX_SOURCE.indexOf('function validateMqttSettings(');
    expect(fnIdx).toBeGreaterThan(-1);
    const body = INDEX_SOURCE.slice(fnIdx, fnIdx + 500);
    expect(body).toContain('isValidHttpHostname(s.server.trim())');
  });

  it('mecp:appendReceived validates entry shape', () => {
    const handlerIdx = INDEX_SOURCE.indexOf("ipcMain.handle('mecp:appendReceived'");
    expect(handlerIdx).toBeGreaterThan(-1);
    const body = INDEX_SOURCE.slice(handlerIdx, handlerIdx + 500);
    expect(body).toContain('isValidMecpAppendPayload');
  });

  it('chat:export caps message array length', () => {
    expect(INDEX_SOURCE).toContain('CHAT_EXPORT_MAX_MESSAGES');
  });

  it('chat:export validates per-message field sizes and total bytes', () => {
    const handlerIdx = INDEX_SOURCE.indexOf("ipcMain.handle('chat:export'");
    expect(handlerIdx).toBeGreaterThan(-1);
    const body = INDEX_SOURCE.slice(handlerIdx, handlerIdx + 900);
    expect(body).toContain('assertChatExportMessageSizes(messages)');
    expect(body).toContain('formatChatExportLinesWithTotalCap(messages)');
    expect(body).toContain('exportIpcRateLimit.checkOrThrow()');
  });

  it('expensive export/secret IPC channels use createIpcRateLimiter', () => {
    expect(INDEX_SOURCE).toContain('createIpcRateLimiter');
    expect(INDEX_SOURCE).toContain('exportIpcRateLimit');
    expect(INDEX_SOURCE).toContain('secureSecretIpcRateLimit');
    for (const channel of [
      'db:export',
      'db:import',
      'log:export',
      'support:exportBundle',
      'mecp:exportReceivedLog',
    ] as const) {
      const handlerIdx = INDEX_SOURCE.indexOf(`ipcMain.handle('${channel}'`);
      expect(handlerIdx).toBeGreaterThan(-1);
      const body = INDEX_SOURCE.slice(handlerIdx, handlerIdx + 500);
      expect(body).toMatch(/RateLimit\.checkOrThrow\(\)/);
    }
    for (const channel of [
      'secureSecrets:status',
      'secureSecrets:list',
      'secureSecrets:getAll',
      'secureSecrets:get',
      'secureSecrets:set',
      'secureSecrets:remove',
      'secureSecrets:migrateLegacyIdentityCiphertext',
      'secureSecrets:migrateLegacyBackupCiphertext',
    ] as const) {
      const handlerBody = ipcHandlerBody(channel, 600);
      expect(handlerBody).toContain('secureSecretIpcRateLimit.checkOrThrow()');
    }
  });

  it('support:exportBundle validates mode and snapshot size', () => {
    const handlerIdx = INDEX_SOURCE.indexOf("ipcMain.handle('support:exportBundle'");
    expect(handlerIdx).toBeGreaterThan(-1);
    const body = INDEX_SOURCE.slice(handlerIdx, handlerIdx + 1200);
    expect(body).toContain('validateIpcSender(event)');
    expect(body).toContain('isSupportBundleMode');
    expect(body).toContain('buildSupportBundleZip');
    expect(SUPPORT_BUNDLE_SOURCE).toContain('MAX_DEBUG_SNAPSHOT_JSON_BYTES');
  });

  it('appSettings permits legacy credential removal but rejects plaintext writes', () => {
    expect(INDEX_SOURCE).toContain('MESHCORE_REPEATER_CREDENTIAL_SETTING_PREFIX');
    expect(INDEX_SOURCE).toContain('MESHCORE_ROOM_CREDENTIAL_SETTING_PREFIX');
    expect(INDEX_SOURCE).toContain("from '../shared/appSettingsKeyPrefixes'");
    expect(INDEX_SOURCE).toContain('isLegacyPlaintextCredentialKey(key)');
    expect(INDEX_SOURCE).toContain('appSettings:set: plaintext credentials are not allowed');
    expect(INDEX_SOURCE).toContain("ipcMain.handle('appSettings:remove'");
  });

  it('appSettings:get validates IPC sender', () => {
    const handlerIdx = INDEX_SOURCE.indexOf("ipcMain.handle('appSettings:get'");
    expect(handlerIdx).toBeGreaterThan(-1);
    const body = INDEX_SOURCE.slice(handlerIdx, handlerIdx + 300);
    expect(body).toContain('validateIpcSender(event)');
  });

  it('app:rendererHeartbeat validates IPC sender', () => {
    const handlerIdx = INDEX_SOURCE.indexOf("ipcMain.handle('app:rendererHeartbeat'");
    expect(handlerIdx).toBeGreaterThan(-1);
    const body = INDEX_SOURCE.slice(handlerIdx, handlerIdx + 300);
    expect(body).toContain('validateIpcSender(event)');
  });

  it('app:getRendererLiveness validates IPC sender', () => {
    const handlerIdx = INDEX_SOURCE.indexOf("ipcMain.handle('app:getRendererLiveness'");
    expect(handlerIdx).toBeGreaterThan(-1);
    const body = INDEX_SOURCE.slice(handlerIdx, handlerIdx + 400);
    expect(body).toContain('validateIpcSender(event)');
  });
});

// ─── H3: db:* mutator + app:setLoginItem + log:device-connection sender checks ─

describe('MeshCore message local order IPC contract', () => {
  it('validates the optional local order before saving a message', () => {
    const validationStart = INDEX_SOURCE.indexOf('function validateSaveMeshcoreMessage(');
    const validationEnd = INDEX_SOURCE.indexOf('\nfunction ', validationStart + 1);
    expect(validationStart).toBeGreaterThan(-1);
    expect(INDEX_SOURCE.slice(validationStart, validationEnd)).toContain(
      'validateMeshcoreMessageLocalOrder(m.local_order)',
    );
    expect(ipcHandlerBody('db:saveMeshcoreMessage', 800)).toContain('validateSaveMeshcoreMessage(');
  });
});

describe('db mutator IPC sender validation (source contract, H3)', () => {
  const dbMutatorChannels = [
    'db:setNodeFavorited',
    'db:setNodeNote',
    'db:clearNodePositions',
    'db:clearMessages',
    'db:clearAllProfilesChatHistory',
    'db:clearNodes',
    'db:pruneNodesByCount',
    'db:pruneMessagesByCount',
    'db:pruneMeshcoreMessagesByCount',
    'db:prunePositionHistory',
    'db:prunePositionHistoryPerNode',
    'db:deleteMeshcoreContactsNeverAdvertised',
    'db:deleteMeshcoreContactsByAge',
    'db:pruneMeshcoreContactsByCount',
    'db:updateMessageStatus',
    'db:updateMessageReceivedVia',
    'db:updateMessagePacketId',
    'db:export',
    'db:import',
    'db:saveMeshcoreMessage',
    'db:saveMeshcoreMessages',
    'db:saveMeshcoreContact',
    'db:saveMeshcoreContactsBatch',
    'db:updateMeshcoreContactRfTransport',
    'db:updateMeshcoreContactNickname',
    'db:updateMeshcoreContactFavorited',
    'db:updateMeshcoreContactAdvert',
    'db:updateMeshcoreContactType',
    'db:updateMeshcoreContactLastRf',
    'db:savePositionHistory',
    'db:clearPositionHistory',
    'db:saveMeshcoreHopHistory',
    'db:saveMeshcoreTraceHistory',
    'db:pruneMeshcorePathHistory',
    'db:upsertMeshcorePathHistory',
    'db:recordMeshcorePathOutcome',
    'db:deleteMeshcorePathHistoryForNode',
    'db:deleteAllMeshcorePathHistory',
    'db:markAllMeshcoreContactsOffRadio',
    'db:deleteMeshcoreContactsWithoutPubkey',
    'db:offloadAllMeshcoreContacts',
    'db:markMeshcoreContactOffRadio',
    'db:createContactGroup',
    'db:updateContactGroup',
    'db:deleteContactGroup',
    'db:addContactToGroup',
    'db:removeContactFromGroup',
    'db:updateMeshcoreMessageSender',
    'db:updateMeshcoreMessageStatus',
    'db:updateMeshcoreMessageStatusByKey',
    'db:deleteFailedOutboundMessage',
    'db:deleteUnresolvedMeshcoreRoomMessage',
    'db:migrateRfStubNodes',
    'db:deleteMeshcoreContact',
  ] as const;

  it.each(dbMutatorChannels)('%s calls validateIpcSender', (channel) => {
    const handlerIdx = INDEX_SOURCE.indexOf(`ipcMain.handle('${channel}'`);
    if (handlerIdx === -1) {
      const multilineIdx = INDEX_SOURCE.indexOf(`ipcMain.handle(\n  '${channel}'`);
      expect(multilineIdx).toBeGreaterThan(-1);
      const handlerBody = INDEX_SOURCE.slice(multilineIdx, multilineIdx + 400);
      expect(handlerBody).toContain('validateIpcSender(event)');
      return;
    }
    const handlerBody = INDEX_SOURCE.slice(handlerIdx, handlerIdx + 300);
    expect(handlerBody).toContain('validateIpcSender(event)');
  });

  const dbReadChannels = [
    'db:getNodeNote',
    'db:getMeshcoreMessages',
    'db:getMeshcoreMessagesForHydration',
    'db:getMeshtasticIdentityHydration',
    'db:getMeshcoreIdentityHydration',
    'db:listMeshtasticDmPeers',
    'db:listMeshcoreDmPeers',
    'db:searchMessages',
    'db:searchMeshcoreMessages',
    'db:getMeshcoreContacts',
    'db:getMeshcoreMessageChannels',
    'db:getMeshcoreContactCount',
    'db:getMeshcoreContactById',
    'db:getContactGroups',
    'db:getContactGroupMembers',
    'db:getPositionHistory',
    'db:getMeshcoreHopHistory',
    'db:getAllMeshcoreHopHistory',
    'db:getMeshcoreTraceHistory',
    'db:getAllMeshcorePathHistory',
    'db:getMeshcorePathHistory',
    'db:getNodes',
    'db:countNodes',
    'db:countNodeListRows',
    'db:getNodeById',
    'db:getNodesByIds',
    'db:getMessageChannels',
  ] as const;

  it.each(dbReadChannels)('%s calls assertIpcSender', (channel) => {
    const handlerBody = ipcHandlerBody(channel);
    expect(handlerBody.length).toBeGreaterThan(0);
    expect(handlerBody).toContain(`assertIpcSender(event, '${channel}')`);
  });

  it.each([
    ['app:setLoginItem', "assertIpcSender(event, 'app:setLoginItem')"],
    ['app:getLoginItem', "assertIpcSender(event, 'app:getLoginItem')"],
    ['log:device-connection', 'validateIpcSender(event)'],
  ] as const)('%s validates the IPC sender', (channel, expectedCheck) => {
    const handlerIdx = INDEX_SOURCE.indexOf(`ipcMain.handle('${channel}'`);
    expect(handlerIdx).toBeGreaterThan(-1);
    const body = INDEX_SOURCE.slice(handlerIdx, handlerIdx + 300);
    expect(body).toContain(expectedCheck);
  });

  it('regression: no db:* handler is missing a sender check', () => {
    // Any db:* handler must call assertIpcSender or validateIpcSender within the
    // first 400 chars of its body (reads and mutators alike).
    const re = /ipcMain\.handle\(\s*\n?\s*'(db:[a-zA-Z]+)'/g;
    const missing: string[] = [];
    let m: RegExpExecArray | null;
    while ((m = re.exec(INDEX_SOURCE))) {
      const channel = m[1];
      const body = INDEX_SOURCE.slice(m.index, m.index + 400);
      const hasCheck =
        body.includes('assertIpcSender(event') || body.includes('validateIpcSender(event)');
      if (!hasCheck) missing.push(channel);
    }
    expect(missing).toEqual([]);
  });
});

// ─── H2: MQTT mutator IPC sender validation + token hardening ───────

describe('MQTT mutator IPC sender validation (source contract, H2)', () => {
  const mqttMutatorChannels = [
    'mqtt:powerResume',
    'mqtt:powerSuspend',
    'mqtt:refreshMeshcoreToken',
    'mqtt:updateMeshcoreToken',
    'mqtt:updateChannelKeys',
    'mqtt:updateTopicPrefix',
    'mqtt:publishNodeInfo',
    'mqtt:publishPosition',
    'mqtt:publishWaypoint',
  ] as const;

  it.each(mqttMutatorChannels)('%s calls assertIpcSender', (channel) => {
    const handlerIdx = INDEX_SOURCE.indexOf(`ipcMain.handle('${channel}'`);
    if (handlerIdx === -1) {
      // mqtt:updateMeshcoreToken's ipcMain.handle( call wraps the channel name onto its own
      // line — fall back to the multiline shape.
      const multilineIdx = INDEX_SOURCE.indexOf(`ipcMain.handle(\n  '${channel}'`);
      expect(multilineIdx).toBeGreaterThan(-1);
      const handlerBody = INDEX_SOURCE.slice(multilineIdx, multilineIdx + 400);
      expect(handlerBody).toContain(`assertIpcSender(event, '${channel}')`);
      return;
    }
    const handlerBody = INDEX_SOURCE.slice(handlerIdx, handlerIdx + 300);
    expect(handlerBody).toContain(`assertIpcSender(event, '${channel}')`);
  });

  it('mqtt:updateChannelKeys requires a string pskBase64 before parsing', () => {
    const fnIdx = INDEX_SOURCE.indexOf('function validateMqttChannelKeyEntry(');
    expect(fnIdx).toBeGreaterThan(-1);
    const body = INDEX_SOURCE.slice(fnIdx, fnIdx + 900);
    const typeCheckIdx = body.indexOf("typeof e.pskBase64 !== 'string'");
    expect(typeCheckIdx).toBeGreaterThan(-1);
    expect(typeCheckIdx).toBeLessThan(body.indexOf('validateOptionalPskBase64(e.pskBase64'));
  });

  it('mqtt:updateMeshcoreToken validates token is a non-empty, length-capped string', () => {
    const idx = INDEX_SOURCE.indexOf("'mqtt:updateMeshcoreToken'");
    expect(idx).toBeGreaterThan(-1);
    const body = INDEX_SOURCE.slice(idx, idx + 1400);
    expect(INDEX_SOURCE).toContain('const MQTT_MESHCORE_TOKEN_MAX_LENGTH = 8192;');
    expect(body).toContain("typeof token !== 'string' || token.length === 0");
    expect(body).toContain('token.length > MQTT_MESHCORE_TOKEN_MAX_LENGTH');
  });

  it('mqtt:updateMeshcoreToken validates expiresAt is a finite number', () => {
    const idx = INDEX_SOURCE.indexOf("'mqtt:updateMeshcoreToken'");
    expect(idx).toBeGreaterThan(-1);
    const body = INDEX_SOURCE.slice(idx, idx + 1400);
    expect(body).toContain("typeof expiresAt !== 'number' || !Number.isFinite(expiresAt)");
  });
});

// ─── H5: Meshtastic HTTP fromradio response size cap ────────────────

describe('HTTP fromradio response size cap (source contract, H5)', () => {
  it('defines a 1 MB response cap', () => {
    expect(HTTP_BRIDGE_SOURCE).toContain(
      'export const HTTP_FROMRADIO_MAX_RESPONSE_BYTES = 1 * 1024 * 1024;',
    );
  });

  it('readBoundedArrayBuffer throws ResponseSizeCapExceededError when the cap is exceeded', () => {
    expect(HTTP_BRIDGE_SOURCE).toContain(
      'export class ResponseSizeCapExceededError extends Error {}',
    );
    const fnIdx = HTTP_BRIDGE_SOURCE.indexOf('export async function readBoundedArrayBuffer(');
    expect(fnIdx).toBeGreaterThan(-1);
    const body = HTTP_BRIDGE_SOURCE.slice(fnIdx, fnIdx + 1200);
    expect(body).toContain('throw new ResponseSizeCapExceededError(');
  });

  it('http:connect fromradio poll uses readBoundedArrayBuffer with the cap', () => {
    expect(HTTP_BRIDGE_SOURCE).toMatch(
      /fromradio\?all=false[\s\S]{0,600}readBoundedArrayBuffer\(response, HTTP_FROMRADIO_MAX_RESPONSE_BYTES\)/,
    );
  });

  it('disconnects httpDevice on oversized fromradio response but keeps retrying transient errors', () => {
    const idx = HTTP_BRIDGE_SOURCE.indexOf(
      'readBoundedArrayBuffer(response, HTTP_FROMRADIO_MAX_RESPONSE_BYTES)',
    );
    expect(idx).toBeGreaterThan(-1);
    const body = HTTP_BRIDGE_SOURCE.slice(idx, idx + 1200);
    expect(body).toContain('if (err instanceof ResponseSizeCapExceededError');
    expect(body).toContain('httpDevice = null');
  });
});

// ─── H6: Reticulum sidecar proxy/WS response caps ────────────────────

describe('Reticulum sidecar proxy/WS caps (source contract, H6)', () => {
  it('defines proxy response and WS message byte caps in shared limits', () => {
    const limitsSource = readFileSync(
      join(__dirname, '../shared/reticulumProxyLimits.ts'),
      'utf-8',
    );
    expect(limitsSource).toContain(
      'export const RETICULUM_PROXY_MAX_RESPONSE_BYTES = 16 * 1024 * 1024;',
    );
    expect(limitsSource).toContain(
      'export const RETICULUM_WS_MAX_MESSAGE_BYTES = 2 * 1024 * 1024;',
    );
  });

  it('reticulum-sidecar-manager imports and applies both caps', () => {
    const sidecarSource = readFileSync(join(__dirname, 'reticulum-sidecar-manager.ts'), 'utf-8');
    expect(sidecarSource).toContain('RETICULUM_PROXY_MAX_RESPONSE_BYTES');
    expect(sidecarSource).toContain('RETICULUM_WS_MAX_MESSAGE_BYTES');
    expect(sidecarSource).toContain('maxPayload: RETICULUM_WS_MAX_MESSAGE_BYTES');
  });
});

// ─── H9: log injection hardening (MQTT topic / from-node handler tag) ─

describe('MQTT log injection hardening (source contract, H9)', () => {
  it('mqtt-manager sanitizes topic before interpolating into unknown-format debug log', () => {
    const mqttManagerSource = readFileSync(join(__dirname, 'mqtt-manager.ts'), 'utf-8');
    expect(mqttManagerSource).toMatch(
      /Unknown message format, firstByte=0x\$\{bytes\[0\]\.toString\(16\)\} topic=\$\{sanitizeLogMessage\(topic\)\}/,
    );
  });

  it('parseFromNodeId sanitizes the handler tag (which embeds the MQTT topic) before logging', () => {
    const mqttManagerSource = readFileSync(join(__dirname, 'mqtt-manager.ts'), 'utf-8');
    const fnIdx = mqttManagerSource.indexOf('private parseFromNodeId(');
    expect(fnIdx).toBeGreaterThan(-1);
    const body = mqttManagerSource.slice(fnIdx, fnIdx + 400);
    expect(body).toContain('const safeHandler = sanitizeLogMessage(handler);');
    // Every JSON debug log inside parseFromNodeId must use the sanitized copy, not raw `handler`.
    const wholeFn = mqttManagerSource.slice(fnIdx, fnIdx + 1600);
    expect(wholeFn).not.toMatch(/console\.debug\(`\[Meshtastic MQTT\] JSON \$\{handler\}/);
  });
});

describe('navigation security (source contract)', () => {
  it('blocks non-http(s) schemes in parseHttpOrHttpsUrl', () => {
    expect(INDEX_SOURCE).toContain('function parseHttpOrHttpsUrl');
    const fnIdx = INDEX_SOURCE.indexOf('function parseHttpOrHttpsUrl');
    const body = INDEX_SOURCE.slice(fnIdx, fnIdx + 500);
    expect(body).toContain("protocol === 'http:'");
    expect(body).toContain("protocol === 'https:'");
    expect(body).toContain('return null');
  });

  it('uses setWindowOpenHandler to gate all window.open calls', () => {
    expect(INDEX_SOURCE).toContain('setWindowOpenHandler');
    const anchor = 'openExternalHttpOrHttpsIfExternal(trustedRendererUrl, url)';
    const anchorIdx = INDEX_SOURCE.indexOf(anchor);
    expect(anchorIdx).toBeGreaterThanOrEqual(0);
    const idx = INDEX_SOURCE.lastIndexOf('setWindowOpenHandler', anchorIdx);
    expect(idx).toBeGreaterThanOrEqual(0);
    const body = INDEX_SOURCE.slice(idx, idx + 250);
    expect(body).toContain("{ action: 'deny' }");
  });
});

describe('translation IPC security contract', () => {
  it('guards every namespace handler before work and rate-limits reads and mutations', () => {
    const source = readFileSync(join(__dirname, 'ipc/translation-handlers.ts'), 'utf8');
    const channels = [...source.matchAll(/ipcMain.handle\(\s*'([^']+)'/g)].map((match) => match[1]);
    expect(channels.sort()).toEqual(
      [
        'getStatus',
        'listPacks',
        'setEnabled',
        'translate',
        'detect',
        'installPack',
        'cancelInstall',
        'deletePack',
        'removeAll',
        'setLibreConfig',
        'testLibreConfig',
      ]
        .map((name) => `translation:${name}`)
        .sort(),
    );
    for (const channel of channels) expect(source).toContain(`guard(event, '${channel}'`);
    expect(source).toContain('assertIpcSender(event, channel)');
    expect(source).toContain('(write ? writes : reads).checkOrThrow()');
  });
});

describe('AI IPC security contract', () => {
  it('guards every handler and keeps configuration exclusively in the validated AI namespace', () => {
    const source = readFileSync(join(__dirname, 'ipc/ai-handlers.ts'), 'utf8');
    const channels = [...source.matchAll(/ipcMain.handle\(\s*'([^']+)'/g)].map((m) => m[1]);
    expect(channels).toHaveLength(15);
    for (const channel of channels) expect(source).toContain(`guard(event, '${channel}'`);
    expect(source).toContain('assertIpcSender(event, channel)');
    expect(source).toContain('(write ? writes : reads).checkOrThrow()');
    expect(INDEX_SOURCE).toContain("row.key !== 'aiProviderConfig'");
  });
});
