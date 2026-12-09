import { normalizeValidatedHttpAuthority } from '../shared/connectHost';
import { sanitizeLogMessage } from './sanitize-log-message';

export const HTTP_FETCH_INTERVAL_MS = 3000;
export const HTTP_FETCH_TIMEOUT_MS = 10_000;
/** Meshtastic protobuf frames over HTTP are small (<= a few KB); a well-behaved
 * radio never approaches this. Caps main-process memory against a misbehaving
 * or malicious HTTP peer streaming an unbounded fromradio response body. */
export const HTTP_FROMRADIO_MAX_RESPONSE_BYTES = 1 * 1024 * 1024;

/** Reads a fetch Response body up to `maxBytes`; throws if the stream exceeds
 * the cap instead of silently truncating (a truncated protobuf frame would
 * corrupt downstream parsing). Falls back to `arrayBuffer()` when the
 * environment lacks a streamable body (defense-in-depth, not expected in Electron/Node). */
export class ResponseSizeCapExceededError extends Error {}

export async function readBoundedArrayBuffer(
  response: Response,
  maxBytes: number,
): Promise<ArrayBuffer> {
  const reader = response.body?.getReader();
  if (!reader) {
    const buf = await response.arrayBuffer();
    if (buf.byteLength > maxBytes) {
      throw new ResponseSizeCapExceededError(`response body exceeded ${maxBytes} byte cap`);
    }
    return buf;
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      total += value.length;
      if (total > maxBytes) {
        throw new ResponseSizeCapExceededError(`response body exceeded ${maxBytes} byte cap`);
      }
      chunks.push(value);
    }
  } finally {
    try {
      await reader.cancel();
    } catch (e: unknown) {
      console.debug(
        '[main/http-bridge] catch:',
        sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );
    }
  }
  const merged = new Uint8Array(total);
  let pos = 0;
  for (const chunk of chunks) {
    merged.set(chunk, pos);
    pos += chunk.length;
  }
  return merged.buffer;
}

async function drainOrCancelBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch (e: unknown) {
    console.debug(
      '[main/http-bridge] body cancel catch:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
  }
}

export async function httpPreflight(
  host: string,
  tls: boolean,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const authority = normalizeValidatedHttpAuthority(host);
  if (!authority) {
    throw new Error('Invalid host format');
  }
  const protocol = tls ? 'https' : 'http';
  const url = `${protocol}://${authority}/json/report`;
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(HTTP_FETCH_TIMEOUT_MS) });
  await drainOrCancelBody(res);
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return authority;
}

export async function httpWriteToRadio(
  host: string,
  tls: boolean,
  data: Uint8Array,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const authority = normalizeValidatedHttpAuthority(host);
  if (!authority) {
    throw new Error('Invalid host format');
  }
  const protocol = tls ? 'https' : 'http';
  const res = await fetchImpl(`${protocol}://${authority}/api/v1/toradio`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/x-protobuf',
    },
    body: Buffer.from(data),
    signal: AbortSignal.timeout(HTTP_FETCH_TIMEOUT_MS),
  });
  await drainOrCancelBody(res);
  if (!res.ok) {
    // Include "NetworkError" so @meshtastic/core's Queue.processQueue recognizes
    // transport write loss, fails queued packets with TIMEOUT, and clears the queue.
    throw new Error(`NetworkError: HTTP ${res.status}`);
  }
}

export interface MeshtasticHttpBridgeDeps {
  onData: (data: Uint8Array) => void;
  onOversizedResponse: () => void;
  fetchImpl?: typeof fetch;
  intervalMs?: number;
  timeoutMs?: number;
}

export interface MeshtasticHttpBridge {
  connect: (host: string, tls: boolean) => Promise<string | null>;
  write: (data: Uint8Array) => Promise<void>;
  disconnect: () => boolean;
  isConnected: () => boolean;
}

export function createMeshtasticHttpBridge(deps: MeshtasticHttpBridgeDeps): MeshtasticHttpBridge {
  const fetchImpl = deps.fetchImpl ?? ((...args) => fetch(...args));
  const intervalMs = deps.intervalMs ?? HTTP_FETCH_INTERVAL_MS;
  const timeoutMs = deps.timeoutMs ?? HTTP_FETCH_TIMEOUT_MS;

  let httpConnectGen = 0;
  let httpDevice: {
    host: string;
    tls: boolean;
    intervalId: NodeJS.Timeout;
    fetchInFlight: boolean;
    gen: number;
  } | null = null;

  const disconnect = (): boolean => {
    httpConnectGen++;
    if (!httpDevice) return false;
    clearInterval(httpDevice.intervalId);
    httpDevice = null;
    return true;
  };

  const connect = async (host: string, tls: boolean): Promise<string | null> => {
    const authority = normalizeValidatedHttpAuthority(host);
    if (!authority) {
      throw new Error('Invalid host format');
    }
    disconnect();
    const myGen = httpConnectGen;
    await httpPreflight(authority, tls, fetchImpl);
    if (myGen !== httpConnectGen) {
      return null;
    }

    const intervalId = setInterval(() => {
      if (httpDevice?.gen !== myGen || httpDevice.fetchInFlight) return;
      void (async () => {
        if (httpDevice?.gen !== myGen) return;
        httpDevice.fetchInFlight = true;
        try {
          const protocol = tls ? 'https' : 'http';
          let readBuffer = new ArrayBuffer(1);
          while (
            readBuffer.byteLength > 0 &&
            myGen === httpConnectGen &&
            httpDevice?.gen === myGen
          ) {
            const response = await fetchImpl(
              `${protocol}://${authority}/api/v1/fromradio?all=false`,
              {
                method: 'GET',
                headers: {
                  Accept: 'application/x-protobuf',
                },
                signal: AbortSignal.timeout(timeoutMs),
              },
            );
            if (!response.ok) {
              await drainOrCancelBody(response);
              console.debug(
                `[IPC] http:connect non-2xx fromradio status=${response.status}, waiting for next poll interval`,
              );
              break;
            }
            readBuffer = await readBoundedArrayBuffer(response, HTTP_FROMRADIO_MAX_RESPONSE_BYTES);
            if (myGen !== httpConnectGen || httpDevice?.gen !== myGen) {
              break;
            }
            if (readBuffer.byteLength > 0) {
              deps.onData(new Uint8Array(readBuffer));
            }
          }
        } catch (err) {
          console.debug(
            '[IPC] http:connect read error:',
            sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
          );
          // Fail closed only for an oversized/garbled fromradio body — the peer is
          // misbehaving and a truncated protobuf frame would corrupt downstream
          // parsing. Transient network/timeout errors keep retrying as before.
          if (err instanceof ResponseSizeCapExceededError && myGen === httpConnectGen) {
            deps.onOversizedResponse();
            if (httpDevice) {
              clearInterval(httpDevice.intervalId);
              httpDevice = null;
            }
            httpConnectGen++;
          }
        } finally {
          if (httpDevice?.gen === myGen) {
            httpDevice.fetchInFlight = false;
          }
        }
      })();
    }, intervalMs);
    intervalId.unref?.();

    httpDevice = { host: authority, tls, intervalId, fetchInFlight: false, gen: myGen };
    return authority;
  };

  const write = async (data: Uint8Array): Promise<void> => {
    const active = httpDevice;
    if (!active) {
      throw new Error('http:write: no active connection');
    }
    const myGen = active.gen;
    try {
      await httpWriteToRadio(active.host, active.tls, data, fetchImpl);
    } catch (err) {
      // Rejecting http:write permanently errors the renderer's WritableStream (toDevice).
      // Disconnect the matching HTTP session so /fromradio polling stops and the watchdog
      // reconnects with a fresh TransportHttpIpc instead of staying unable to send forever.
      if (httpDevice?.gen === myGen) {
        console.debug(
          '[IPC] http:write failed; disconnecting HTTP session for clean reconnect:',
          sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
        );
        disconnect();
      }
      throw err;
    }
  };

  return {
    connect,
    write,
    disconnect,
    isConnected: () => httpDevice !== null,
  };
}
