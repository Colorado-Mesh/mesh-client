import dns from 'node:dns/promises';
import type { LookupFunction } from 'node:net';

import { isGlobalIpLiteral } from '../shared/ipLiteral';
import { MS_PER_SECOND } from '../shared/timeConstants';

const DEFAULT_DNS_TIMEOUT_MS = 3 * MS_PER_SECOND;
/**
 * `dns.lookup` runs `getaddrinfo` on libuv's shared thread pool (4 threads by default) and cannot
 * be cancelled, so a lookup keeps its thread after the timeout above gives up on it. At most this
 * many run at once; a request beyond that fails as a timeout without starting another.
 */
const MAX_PENDING_LOOKUPS = 2;

interface LookupCount {
  pending: number;
}

/**
 * One count for the whole main process. The Beacon and reach check handlers are separate esbuild
 * bundles that each inline this module, so a module-level counter would give each its own limit.
 */
function lookupCount(): LookupCount {
  const key = Symbol.for('mesh-client.publicAddress.pendingLookups');
  const shared = globalThis as unknown as Record<symbol, LookupCount | undefined>;
  const existing = shared[key];
  if (existing) return existing;
  const created: LookupCount = { pending: 0 };
  shared[key] = created;
  return created;
}

/** A DNS answer that was checked to be a global (public internet) address. */
export interface PublicAddress {
  address: string;
  family: 4 | 6;
}

/** Caller wording, so each client keeps its own user-facing messages. */
export interface PublicAddressMessages {
  timeout: string;
  notPublic: string;
}

/** Resolves `hostname` once and refuses private, loopback, link-local and other non-global answers. */
export async function resolvePublicAddress(
  hostname: string,
  messages: PublicAddressMessages,
  timeoutMs: number = DEFAULT_DNS_TIMEOUT_MS,
): Promise<PublicAddress> {
  const count = lookupCount();
  if (count.pending >= MAX_PENDING_LOOKUPS) throw new Error(messages.timeout);
  count.pending += 1;
  const lookup = dns.lookup(hostname, { order: 'verbatim' });
  const release = (): void => {
    count.pending -= 1;
  };
  // Released when the OS lookup ends, not when the race below does.
  void lookup.then(release, release);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      lookup,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(messages.timeout));
        }, timeoutMs);
      }),
    ]);
    const global = isGlobalIpLiteral(result.address) === true;
    if (!global || (result.family !== 4 && result.family !== 6)) {
      throw new Error(messages.notPublic);
    }
    return { address: result.address, family: result.family };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Connects to the already-validated address, so a second DNS answer cannot rebind the request. */
export function pinnedLookup(address: PublicAddress): LookupFunction {
  return (_hostname, options, callback) => {
    if (options.all) callback(null, [address]);
    else callback(null, address.address, address.family);
  };
}
