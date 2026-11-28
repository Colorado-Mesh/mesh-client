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
let pendingLookups = 0;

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
  if (pendingLookups >= MAX_PENDING_LOOKUPS) throw new Error(messages.timeout);
  pendingLookups += 1;
  const lookup = dns.lookup(hostname, { order: 'verbatim' });
  const release = (): void => {
    pendingLookups -= 1;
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
