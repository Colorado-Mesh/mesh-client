import { lookup } from 'dns/promises';
import { fetch as undiciFetch } from 'undici';

import { isGlobalIpLiteral } from '@/shared/ipLiteral';
import { CUSTOM_TILE_MAX_BYTES, sniffRasterTileMime } from '@/shared/offlineMaps/customMapSources';

import { sanitizeLogMessage } from '../log-service';
import { createPinnedPublicAgent } from '../pinnedPublicConnect';
import { readBoundedResponseBody } from './boundedResponseBody';

async function defaultResolveHost(host: string): Promise<string[]> {
  const records = await lookup(host, { all: true });
  return records.map((r) => r.address);
}

function abortError(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) return signal.reason;
  return new DOMException('The operation was aborted', 'AbortError');
}

/** DNS lookup that rejects when `signal` aborts, including the tile timeout. */
async function resolveHostObservingAbort(
  host: string,
  signal: AbortSignal,
  resolveHost: (host: string) => Promise<string[]>,
): Promise<string[]> {
  if (signal.aborted) throw abortError(signal);
  return await new Promise((resolve, reject) => {
    const onAbort = () => {
      reject(abortError(signal));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    resolveHost(host).then(
      (addresses) => {
        signal.removeEventListener('abort', onAbort);
        if (signal.aborted) onAbort();
        else resolve(addresses);
      },
      (err: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(err instanceof Error ? err : new Error(String(err)));
      },
    );
  });
}

export interface PinnedCustomXyzFetchDeps {
  /** When set (tests), used instead of undici. Production pins an undici agent. */
  fetchImpl?: (input: string, init?: RequestInit & { dispatcher?: unknown }) => Promise<Response>;
  /** Test seam; production uses `dns.lookup`. */
  resolveHost?: (host: string) => Promise<string[]>;
}

/**
 * Fetch one custom XYZ tile after resolving the host and refusing any non-global address.
 * The connect is pinned to the address that passed the check. Returns null when the host
 * is blocked or the body is not a small raster. DNS failures and aborts throw so the
 * downloader can requeue; a non-public address is the only null from resolution.
 *
 * Lives in the `pmtiles-service.js` sibling so the pin check is not added to measured `index.js`.
 */
export async function fetchPinnedCustomXyzTile(
  tileUrl: string,
  host: string,
  userAgent: string,
  signal: AbortSignal,
  deps: PinnedCustomXyzFetchDeps = {},
): Promise<Buffer | null> {
  const resolveHost = deps.resolveHost ?? defaultResolveHost;
  let addresses: string[];
  try {
    addresses = await resolveHostObservingAbort(host, signal, resolveHost);
  } catch (e: unknown) {
    if (signal.aborted || (e instanceof Error && e.name === 'AbortError')) throw e;
    console.debug(
      '[main/offline-maps/pinned-custom-tile] catch:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
    throw e;
  }
  if (addresses.length === 0 || !addresses.every((a) => isGlobalIpLiteral(a) === true)) {
    console.warn(
      'mcL0272 [mesh-tiles] custom host blocked (non-public address):',
      sanitizeLogMessage(host),
    );
    return null;
  }

  const customFetch =
    deps.fetchImpl ??
    (undiciFetch as unknown as NonNullable<PinnedCustomXyzFetchDeps['fetchImpl']>);
  const tile = new URL(tileUrl);
  let lastError: unknown;
  for (const pinnedAddress of addresses) {
    if (signal.aborted) throw abortError(signal);
    const agent = createPinnedPublicAgent(tile, pinnedAddress);
    try {
      const res = await customFetch(tileUrl, {
        dispatcher: agent,
        headers: { 'User-Agent': userAgent },
        redirect: 'error',
        signal,
      });
      if (!res.ok) return null;
      const declared = Number(res.headers.get('content-length') ?? '0');
      if (declared > CUSTOM_TILE_MAX_BYTES) return null;
      const buf = await readBoundedResponseBody(res, CUSTOM_TILE_MAX_BYTES);
      if (signal.aborted) throw abortError(signal);
      if (!buf || !sniffRasterTileMime(buf)) return null;
      return buf;
    } catch (e: unknown) {
      if (signal.aborted || (e instanceof Error && e.name === 'AbortError')) throw e;
      lastError = e;
    } finally {
      await agent.destroy().catch((e: unknown) => {
        console.debug(
          '[main/offline-maps/pinned-custom-tile] catch:',
          sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
        );
      });
    }
  }
  if (lastError instanceof Error) throw lastError;
  if (lastError != null) throw new Error('custom tile connect failed');
  return null;
}
