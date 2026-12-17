/** Helpers for the WADAMESH device card: companion-link wording and saved console URLs. */
import { normalizeCompanionWsUrl, normalizeConsoleHttpUrl } from '@/shared/wsEndpoint';

import type { ConnectionType } from './types';

export type WadameshCompanionKind = 'websocket' | 'bluetooth' | 'usb' | 'tcp';

export interface WadameshCompanionLink {
  kind: WadameshCompanionKind;
  /** Present when the companion address already identifies a Wi-Fi host. */
  consoleUrl: string | null;
}

const STORAGE_PREFIX = 'mesh-client:wadameshConsole:v1:';

function wsConsoleBase(raw: string): string | null {
  const normalized = normalizeCompanionWsUrl(raw, {
    defaultPort: '8765',
    requireRootPath: true,
  });
  if (!normalized) return null;
  return normalized.replace(/^ws:/, 'http:').replace(/^wss:/, 'https:');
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
  const key = radioKey.trim();
  if (!key) return '';
  try {
    return localStorage.getItem(wadameshConsoleStorageKey(key)) ?? '';
  } catch (e: unknown) {
    console.debug('[wadameshConsole] load failed', e);
    return '';
  }
}

export function saveWadameshConsoleUrl(radioKey: string | null | undefined, url: string): void {
  const key = radioKey?.trim();
  if (!key) return;
  try {
    if (url.trim()) localStorage.setItem(wadameshConsoleStorageKey(key), url.trim());
    else localStorage.removeItem(wadameshConsoleStorageKey(key));
  } catch (e: unknown) {
    console.debug('[wadameshConsole] save failed', e);
  }
}

/**
 * Convert a WADAMESH console/http address into the root companion WebSocket URL.
 * Console path (/term etc.) and credentials are rejected; stock console defaults to 8765.
 */
export function wadameshConsoleUrlToCompanionWs(input: string): string | null {
  return normalizeCompanionWsUrl(input, {
    allowBareHost: true,
    defaultPort: '8765',
    requireRootPath: true,
  });
}

/** Resolve the saved WADAMESH console URL for the connected radio's stable key. */
export function resolveWadameshConsoleUrl(radioKey?: string | null): string | null {
  const key = radioKey?.trim();
  if (!key) return null;
  const saved = loadWadameshConsoleUrl(key).trim();
  if (saved) return normalizeConsoleHttpUrl(saved) ?? saved;
  return null;
}

const WEB_SETTINGS_ID_KEY = 'mesh-client:wadameshWebSettingsId:v1';

let sessionWadameshWebSettingsId: string | null = null;

/** Stable browser id for WADAMESH's web-console approval list (persists across restarts). */
export function loadOrCreateWadameshWebSettingsId(): string | null {
  if (sessionWadameshWebSettingsId) return sessionWadameshWebSettingsId;
  try {
    const existing = localStorage.getItem(WEB_SETTINGS_ID_KEY);
    if (existing && /^[0-9a-f]{32}$/.test(existing)) {
      sessionWadameshWebSettingsId = existing;
      return existing;
    }
  } catch (e: unknown) {
    console.debug('[wadameshConsole] load web settings id failed', e);
  }
  // Never substitute a shared or predictable fallback id; approval is keyed on this value.
  if (typeof crypto === 'undefined' || typeof crypto.getRandomValues !== 'function') {
    console.debug('[wadameshConsole] secure random unavailable for web settings id');
    return null;
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  const id = Array.from(bytes, (value) => value.toString(16).padStart(2, '0')).join('');
  sessionWadameshWebSettingsId = id;
  try {
    localStorage.setItem(WEB_SETTINGS_ID_KEY, id);
  } catch (e: unknown) {
    console.debug('[wadameshConsole] persist web settings id failed; keeping session id', e);
  }
  return id;
}
