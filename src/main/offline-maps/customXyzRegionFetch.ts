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

async function resolvePinnedPublicAddress(
  host: string,
  resolveHost: (host: string) => Promise<string[]>,
): Promise<string | null> {
  let addresses: string[];
  try {
    addresses = await resolveHost(host);
  } catch (e: unknown) {
    console.debug(
      '[main/offline-maps/customXyzRegionFetch] catch:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
    return null;
  }
  if (addresses.length === 0 || !addresses.every((a) => isGlobalIpLiteral(a) === true)) {
    return null;
  }
  return addresses[0] ?? null;
}

export interface CustomXyzRegionFetchInit {
  headers?: RequestInit['headers'];
  signal?: AbortSignal | null;
}

type UndiciHeaders = NonNullable<NonNullable<Parameters<typeof undiciFetch>[1]>['headers']>;

function toUndiciHeaders(init: CustomXyzRegionFetchInit): UndiciHeaders | undefined {
  const raw = init.headers;
  if (!raw) return undefined;
  if (raw instanceof Headers) {
    return Object.fromEntries(raw.entries());
  }
  if (Array.isArray(raw)) {
    return raw;
  }
  return raw;
}

/** Sibling esbuild entry — pinned undici fetch for custom XYZ region downloads. */
export async function fetchPinnedCustomXyzTile(
  url: string,
  init: CustomXyzRegionFetchInit,
  resolveHost: (host: string) => Promise<string[]> = defaultResolveHost,
): Promise<Awaited<ReturnType<typeof undiciFetch>> | null> {
  let tileUrl: URL;
  try {
    tileUrl = new URL(url);
  } catch (e: unknown) {
    console.debug(
      '[main/offline-maps/customXyzRegionFetch] catch:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
    return null;
  }
  const pinnedAddress = await resolvePinnedPublicAddress(tileUrl.hostname, resolveHost);
  if (!pinnedAddress) return null;
  const agent = createPinnedPublicAgent(tileUrl, pinnedAddress);
  return undiciFetch(url, {
    dispatcher: agent,
    headers: toUndiciHeaders(init),
    redirect: 'error',
    signal: init.signal,
  });
}

/** Pinned fetch plus bounded body read and raster validation for region downloads. */
export async function fetchValidatedCustomXyzTile(
  url: string,
  init: CustomXyzRegionFetchInit,
  resolveHost: (host: string) => Promise<string[]> = defaultResolveHost,
): Promise<Buffer | null> {
  const res = await fetchPinnedCustomXyzTile(url, init, resolveHost);
  if (!res?.ok) return null;
  const declared = Number(res.headers.get('content-length') ?? '0');
  if (declared > CUSTOM_TILE_MAX_BYTES) return null;
  const bounded = await readBoundedResponseBody(res as unknown as Response, CUSTOM_TILE_MAX_BYTES);
  if (!bounded || !sniffRasterTileMime(bounded)) return null;
  return bounded;
}
