/** Helpers for the WADAMESH device card: companion-link wording and saved console URLs. */
import { loadLastConnection } from './lastConnectionStorage';
import type { ConnectionType } from './types';

export type WadameshCompanionKind = 'websocket' | 'bluetooth' | 'usb' | 'tcp';

export interface WadameshCompanionLink {
  kind: WadameshCompanionKind;
  /** Present when the companion address already identifies a Wi-Fi host. */
  consoleUrl: string | null;
}

const STORAGE_PREFIX = 'mesh-client:wadameshConsole:v1:';

function wsConsoleBase(raw: string): string | null {
  const trimmed = raw.trim();
  if (!/^(?:https?|wss?):\/\//i.test(trimmed)) return null;
  try {
    const normalized = trimmed.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:');
    const parsed = new URL(normalized);
    if (!parsed.port) parsed.port = '8765';
    const scheme = parsed.protocol === 'wss:' ? 'https:' : 'http:';
    return `${scheme}//${parsed.host}/`;
  } catch {
    // catch-no-log-ok invalid pasted console URL is rejected as null
    return null;
  }
}

/**
 * Describe the link this app is using. MeshCore stores its TCP/WebSocket companion under
 * ConnectionType 'http'; the pasted address scheme distinguishes WebSocket (WADAMESH 8765)
 * from raw TCP (port 5000).
 */
export function describeWadameshCompanionLink(
  connectionType: ConnectionType | null | undefined,
  address: string | null | undefined,
): WadameshCompanionLink {
  if (connectionType === 'ble') return { kind: 'bluetooth', consoleUrl: null };
  if (connectionType === 'serial') return { kind: 'usb', consoleUrl: null };
  const consoleUrl = address ? wsConsoleBase(address) : null;
  if (consoleUrl) return { kind: 'websocket', consoleUrl };
  return { kind: 'tcp', consoleUrl: null };
}

function wadameshConsoleStorageKey(radioKey: string): string {
  return `${STORAGE_PREFIX}${radioKey}`;
}

export function loadWadameshConsoleUrl(radioKey: string): string {
  try {
    return localStorage.getItem(wadameshConsoleStorageKey(radioKey)) ?? '';
  } catch (e: unknown) {
    console.debug('[wadameshConsole] load failed', e);
    return '';
  }
}

export function saveWadameshConsoleUrl(radioKey: string, url: string): void {
  try {
    if (url.trim()) localStorage.setItem(wadameshConsoleStorageKey(radioKey), url.trim());
    else localStorage.removeItem(wadameshConsoleStorageKey(radioKey));
  } catch (e: unknown) {
    console.debug('[wadameshConsole] save failed', e);
  }
}

/**
 * Convert a WADAMESH console/http address into the root companion WebSocket URL.
 * Console path (/term etc.) and credentials are rejected; stock console defaults to 8765.
 */
export function wadameshConsoleUrlToCompanionWs(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const schemeNormalized = /^(?:https?|wss?):\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(schemeNormalized.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:'));
  } catch {
    // catch-no-log-ok invalid pasted address is rejected with null
    return null;
  }
  if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') return null;
  if (parsed.username || parsed.password) return null;
  if (parsed.pathname && parsed.pathname !== '/' && parsed.pathname !== '') return null;
  if (!parsed.port) parsed.port = '8765';
  parsed.pathname = '/';
  parsed.search = '';
  parsed.hash = '';
  return parsed.toString();
}

/** Resolve the saved WADAMESH console URL for this radio, or derive it from the last link. */
export function resolveWadameshConsoleUrl(radioName?: string | null): string | null {
  const saved = loadWadameshConsoleUrl(radioName?.trim() || 'meshcore').trim();
  if (saved) return saved;
  const last = loadLastConnection('meshcore');
  if (last?.type !== 'http' || !last.httpAddress) return null;
  return wsConsoleBase(last.httpAddress);
}

const WEB_SETTINGS_ID_KEY = 'mesh-client:wadameshWebSettingsId:v1';

/** Stable browser id for WADAMESH's web-console approval list (persists across restarts). */
export function loadOrCreateWadameshWebSettingsId(): string {
  try {
    const existing = localStorage.getItem(WEB_SETTINGS_ID_KEY);
    if (existing && /^[0-9a-f]{32}$/.test(existing)) return existing;
    const bytes = new Uint8Array(16);
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      crypto.getRandomValues(bytes);
    } else {
      for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
    }
    const id = Array.from(bytes, (value) => value.toString(16).padStart(2, '0')).join('');
    localStorage.setItem(WEB_SETTINGS_ID_KEY, id);
    return id;
  } catch (e: unknown) {
    console.debug('[wadameshConsole] web settings id failed', e);
    return '00000000000000000000000000000000';
  }
}
