/** Helpers for the WADAMESH device card: companion-link wording and saved console URLs. */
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
