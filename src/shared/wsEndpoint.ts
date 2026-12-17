/** Shared WebSocket / HTTP console endpoint normalization with explicit-port preservation. */

const SCHEME_RE = /^([a-z][a-z0-9+.-]*):\/\//i;
const PORT_RE = /^\d{1,5}$/;

function authorityOf(raw: string): string {
  const scheme = SCHEME_RE.exec(raw);
  if (!scheme) return '';
  const rest = raw.slice(scheme[0].length);
  return rest.split(/[/?#]/, 1)[0] ?? '';
}

type ExplicitPortResult =
  { present: false } | { present: true; port: string } | { present: true; port: null };

/** Extract an explicitly written port, distinguishing absent vs invalid (e.g. :0, :000080). */
function parseExplicitPortFromRawUrl(rawInput: string): ExplicitPortResult {
  const raw = rawInput.trim();
  const authority = authorityOf(raw);
  if (!authority) return { present: false };
  const hostPart = authority.includes('@')
    ? authority.slice(authority.lastIndexOf('@') + 1)
    : authority;
  let portText: string;
  if (hostPart.startsWith('[')) {
    const close = hostPart.indexOf(']');
    if (close < 0) return { present: false };
    const tail = hostPart.slice(close + 1);
    if (!tail.startsWith(':')) return { present: false };
    portText = tail.slice(1);
  } else {
    const colon = hostPart.lastIndexOf(':');
    if (colon < 0) return { present: false };
    portText = hostPart.slice(colon + 1);
  }
  if (!portText) return { present: false };
  if (!PORT_RE.test(portText)) return { present: true, port: null };
  const port = Number(portText);
  return port >= 1 && port <= 65535
    ? { present: true, port: String(port) }
    : { present: true, port: null };
}

function mappedWsScheme(scheme: string): 'ws:' | 'wss:' | null {
  switch (scheme.toLowerCase()) {
    case 'ws:':
    case 'http:':
      return 'ws:';
    case 'wss:':
    case 'https:':
      return 'wss:';
    default:
      return null;
  }
}

export interface NormalizeCompanionWsOptions {
  /** Prefix a bare host:port with ws:// (used by pasted console addresses). */
  allowBareHost?: boolean;
  /** Default port when the address does not specify one. */
  defaultPort?: string;
  /** Reject non-root paths such as /term, /screen, /files, /mirror. */
  requireRootPath?: boolean;
}

/**
 * Normalize a WADAMESH/meshcomod companion WebSocket address.
 * Preserves an explicitly supplied port (including 443) and applies the default only when omitted.
 */
export function normalizeCompanionWsUrl(
  input: string,
  opts: NormalizeCompanionWsOptions = {},
): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const raw = SCHEME_RE.test(trimmed) ? trimmed : opts.allowBareHost ? `ws://${trimmed}` : null;
  if (!raw) return null;
  const schemeMatch = SCHEME_RE.exec(raw);
  if (!schemeMatch) return null;
  const mappedScheme = mappedWsScheme(schemeMatch[1] + ':');
  if (!mappedScheme) return null;
  const wsInput = `${mappedScheme}//${raw.slice(schemeMatch[0].length)}`;
  let parsed: URL;
  try {
    parsed = new URL(wsInput);
  } catch {
    return null;
  }
  if (parsed.username || parsed.password) return null;
  if (
    opts.requireRootPath !== false &&
    parsed.pathname &&
    parsed.pathname !== '/' &&
    parsed.pathname !== ''
  ) {
    return null;
  }
  const explicitPort = parseExplicitPortFromRawUrl(raw);
  if (explicitPort.present && explicitPort.port === null) return null;
  const port = explicitPort.present ? explicitPort.port : (opts.defaultPort ?? '8765');
  if (!PORT_RE.test(port) || Number(port) < 1 || Number(port) > 65535) return null;
  return `${mappedScheme}//${parsed.hostname}:${port}/`;
}

/** Normalize an http(s) WADAMESH console base URL, preserving explicit ports including :443. */
export function normalizeConsoleHttpUrl(input: unknown, defaultPort = '8765'): string | null {
  if (typeof input !== 'string') return null;
  const raw = input.trim();
  if (!raw) return null;
  const schemeMatch = SCHEME_RE.exec(raw);
  if (!schemeMatch) return null;
  const scheme = raw.slice(0, schemeMatch[0].length - 3).toLowerCase();
  if (scheme !== 'http' && scheme !== 'https') return null;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.username || parsed.password) return null;
  const explicitPort = parseExplicitPortFromRawUrl(raw);
  if (explicitPort.present && explicitPort.port === null) return null;
  const port = explicitPort.present ? explicitPort.port : defaultPort;
  if (!PORT_RE.test(port) || Number(port) < 1 || Number(port) > 65535) return null;
  return `${scheme}://${parsed.hostname}:${port}/`;
}

export interface CompanionFormEndpoint {
  /** `ws://host` / `wss://host` without a port (the form owns the port field). */
  host: string;
  port: string;
}

/** Split a saved companion WebSocket URL into the form's host + port fields. */
export function splitCompanionWsForForm(rawInput: string): CompanionFormEndpoint | null {
  const raw = rawInput.trim();
  if (!/^(?:https?|wss?):\/\//i.test(raw)) return null;
  const mapped = mappedWsScheme((SCHEME_RE.exec(raw)?.[1] ?? '') + ':');
  if (!mapped) return null;
  try {
    const parsed = new URL(`${mapped}//${raw.slice(SCHEME_RE.exec(raw)?.[0]?.length ?? 0)}`);
    if (parsed.username || parsed.password) return null;
    const explicitPort = parseExplicitPortFromRawUrl(raw);
    if (explicitPort.present && explicitPort.port === null) return null;
    return {
      host: `${mapped}//${parsed.hostname}`,
      port: explicitPort.present ? explicitPort.port : '8765',
    };
  } catch {
    return null;
  }
}

/**
 * Compose the MeshCore host/port form fields into the connection address.
 * Raw TCP keeps its port; WebSocket URLs keep an explicit URL port, else use a user-edited
 * port, else the WADAMESH 8765 companion default (never the untouched raw-TCP 5000 default).
 */
export function composeCompanionWsHostAddress(
  rawHost: string,
  portStr: string,
  portTouched: boolean,
  tcpPort: number,
): string {
  const raw = rawHost.trim();
  if (!/^(?:https?|wss?):\/\//i.test(raw)) return `${rawHost}:${tcpPort}`;
  const schemeMatch = SCHEME_RE.exec(raw);
  if (!schemeMatch) return raw;
  const mapped = mappedWsScheme(schemeMatch[1] + ':');
  if (!mapped) return raw;
  let parsed: URL;
  try {
    parsed = new URL(`${mapped}//${raw.slice(schemeMatch[0].length)}`);
  } catch {
    return raw;
  }
  if (parsed.username || parsed.password) return raw;
  const explicitPort = parseExplicitPortFromRawUrl(raw);
  if (explicitPort.present && explicitPort.port === null) return raw;
  const editedPort = portStr.trim();
  const port = explicitPort.present
    ? explicitPort.port
    : portTouched
      ? editedPort || '8765'
      : '8765';
  if (!PORT_RE.test(port) || Number(port) < 1 || Number(port) > 65535) return raw;
  const path = parsed.pathname === '/' ? '' : parsed.pathname;
  return `${mapped}//${parsed.hostname}:${port}${path}${parsed.search}${parsed.hash}`;
}
